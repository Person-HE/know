"""任务状态机 —— 一比一复刻归档设计 task/services/TaskStateMachine.ts + task/models/taskEnums.ts。

唯一真源：ALLOWED_TRANSITIONS 邻接表必须与 6 态矩阵严格一一对应。
本模块是纯逻辑，不 import api 层、不碰 DB、不碰文件系统，可独立单测。
"""
from __future__ import annotations

from dataclasses import dataclass, field

# ── 枚举（taskEnums.ts）──────────────────────────────────────────────────────
TASK_TYPES: tuple[str, ...] = (
    "import",           # kb-doc：递归扫描导入文件
    "parse",            # kb-doc：多格式解析抽取正文
    "distill_file",     # ai-engine：单文档摘要
    "distill_folder",   # ai-engine：文件夹馆长寄语
    "graph",            # graph：文档间语义关系抽取
    "index",            # ai-engine：切片 + Embedding 入向量库
)

TASK_STATUSES: tuple[str, ...] = (
    "pending", "running", "paused", "completed", "failed", "cancelled",
)

TERMINAL_STATUSES: frozenset[str] = frozenset({"completed", "failed", "cancelled"})
UNFINISHED_STATUSES: frozenset[str] = frozenset({"pending", "running", "paused"})

# v1 六种类型全部为写任务；预留 False 分支供未来只读型任务注册。
TASK_WRITE_MATRIX: dict[str, bool] = {t: True for t in TASK_TYPES}

# 优先级合法区间（createTaskSchema：0~9，数值小者先执行）
TASK_PRIORITY_MIN = 0
TASK_PRIORITY_MAX = 9
TASK_PRIORITY_DEFAULT = 5

# ── 错误码元数据（errorCodes.ts，TS 段）────────────────────────────────────
ERROR_CODE_HTTP: dict[str, int] = {
    "TSP001": 400, "TSP002": 400, "TSP003": 400, "TSP004": 400,
    "TSP005": 400, "TSP006": 400, "TSA001": 403,
    "TSB003": 409, "TSB004": 409, "TSB005": 409, "TSB006": 422,
    "TSB007": 422, "TSB008": 409, "TSB009": 422, "TSB010": 422,
    "TSB011": 422, "TSB013": 409, "TSB404": 404,
    "TSF001": 500, "TSF002": 500, "TSF003": 500, "TSF004": 500, "TSF005": 500,
}

USER_MESSAGES: dict[str, str] = {
    "TSP001": "参数格式错误：任务 ID 无效",
    "TSP002": "分页参数超出允许范围",
    "TSP003": "查询条件不合法",
    "TSP004": "不支持的任务类型",
    "TSP005": "任务参数与任务类型不匹配",
    "TSP006": "优先级必须在 0~9 之间",
    "TSA001": "当前知识库为只读模式，无法执行该操作",
    "TSB003": "任务当前状态不满足该操作",
    "TSB004": "任务状态正在变化，请刷新后重试",
    "TSB005": "该知识库正有其他任务在写入，请稍后重试",
    "TSB006": "进度文件版本不兼容（应用已升级），请重新开始该任务",
    "TSB007": "该任务不支持断点续传，请取消后重新发起",
    "TSB008": "任务已处于目标状态，无需重复操作",
    "TSB009": "进度文件已丢失，可选择重新开始该任务",
    "TSB010": "任务队列已满，请等待现有任务完成",
    "TSB011": "关联的知识库已被删除，任务无法恢复",
    "TSB013": "任务正在处理当前单元，暂停请求已排队，请稍候",
    "TSB404": "任务不存在或已被清理",
    "TSF001": "保存任务进度失败，请查看日志",
    "TSF002": "进度文件已损坏，请重新开始该任务",
    "TSF003": "系统内部错误：任务执行器未就绪",
    "TSF004": "任务执行失败，请查看日志",
    "TSF005": "系统内部错误：任务执行器重复注册",
}


@dataclass
class TaskStateError(Exception):
    """任务领域异常。code 与 errorCodes.ts 一一对应，带 HTTP 状态与上下文。"""

    code: str
    message: str
    context: dict = field(default_factory=dict)

    def __post_init__(self) -> None:
        super().__init__(self.message)
        if not self.message:
            self.message = USER_MESSAGES.get(self.code, self.code)

    @property
    def http_status(self) -> int:
        return ERROR_CODE_HTTP.get(self.code, 409)

    def to_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "context": self.context}

    def __str__(self) -> str:  # pragma: no cover - 便于日志
        return f"{self.code}: {self.message} {self.context}"


def domain_error(code: str, *, context: dict | None = None, detail: str = "") -> TaskStateError:
    """构造带固定中文用户提示的领域异常；detail 只进 context，不污染用户文案。"""
    ctx = dict(context or {})
    if detail:
        ctx["detail"] = detail
    return TaskStateError(code, USER_MESSAGES.get(code, code), ctx)


# ── 状态转移邻接表（唯一真源）─────────────────────────────────────────────
ALLOWED_TRANSITIONS: dict[str, tuple[str, ...]] = {
    "pending": ("running", "paused", "failed", "cancelled"),
    "running": ("paused", "completed", "failed", "cancelled"),
    "paused": ("running", "failed", "cancelled"),
    "completed": (),
    "failed": ("pending",),          # 重试例外
    "cancelled": (),
}

STATUS_LABELS: dict[str, str] = {
    "pending": "等待中",
    "running": "运行中",
    "paused": "已暂停",
    "completed": "已完成",
    "failed": "已失败",
    "cancelled": "已取消",
}


def assert_matrix_complete() -> None:
    """契约自检：矩阵必须覆盖全部 6 个状态，且目标态合法、无重复、终态语义一致。

    模块导入时立即执行（fail-fast），并在 /internal/task-health 启动时再验一次。
    """
    if set(ALLOWED_TRANSITIONS) != set(TASK_STATUSES):
        raise RuntimeError(
            "[task] state machine matrix must cover exactly all 6 statuses: "
            f"missing={sorted(set(TASK_STATUSES) - set(ALLOWED_TRANSITIONS))} "
            f"extra={sorted(set(ALLOWED_TRANSITIONS) - set(TASK_STATUSES))}"
        )
    for s, targets in ALLOWED_TRANSITIONS.items():
        if len(set(targets)) != len(targets):
            raise RuntimeError(f"[task] duplicated transition target for {s}")
        bad = [t for t in targets if t not in TASK_STATUSES]
        if bad:
            raise RuntimeError(f"[task] invalid transition target(s) {bad} for {s}")
        if s in targets:
            raise RuntimeError(f"[task] self transition is not allowed for {s}")
        if s in ("completed", "cancelled") and targets:
            raise RuntimeError(f"[task] terminal status {s} must not have outgoing transitions")


def can_transit(from_status: str, to_status: str) -> bool:
    """判定转移是否合法（纯函数，无副作用）。"""
    if from_status not in ALLOWED_TRANSITIONS or to_status not in TASK_STATUSES:
        return False
    return to_status in ALLOWED_TRANSITIONS[from_status]


def is_same_state(from_status: str, to_status: str) -> bool:
    return from_status == to_status


def assert_transit(task_id: str, from_status: str, to_status: str) -> None:
    """转移守卫。非法时抛业务异常：同态 TSB008 / 越界 TSB003。"""
    ctx = {"taskId": task_id, "from": from_status, "to": to_status}
    if is_same_state(from_status, to_status):
        raise TaskStateError(
            "TSB008",
            f"任务已处于「{STATUS_LABELS.get(to_status, to_status)}」状态，无需重复操作",
            ctx,
        )
    if not can_transit(from_status, to_status):
        raise TaskStateError(
            "TSB003",
            f"任务当前状态为 {STATUS_LABELS.get(from_status, from_status)}，不可执行该操作",
            ctx,
        )


def is_terminal(status: str) -> bool:
    return status in TERMINAL_STATUSES


def is_unfinished(status: str) -> bool:
    return status in UNFINISHED_STATUSES


def is_write_task(task_type: str) -> bool:
    """判定任务是否为写任务（调度器据此抢同 kb 写互斥锁）。"""
    if task_type not in TASK_WRITE_MATRIX:
        raise domain_error("TSP004", context={"type": task_type})
    return TASK_WRITE_MATRIX[task_type]


def assert_task_type(task_type: str) -> None:
    if task_type not in TASK_TYPES:
        raise domain_error("TSP004", context={"type": task_type})


def assert_priority(priority: int) -> None:
    if not isinstance(priority, int) or not (TASK_PRIORITY_MIN <= priority <= TASK_PRIORITY_MAX):
        raise domain_error("TSP006", context={"priority": priority})


# fail-fast：矩阵一旦被改坏，import 阶段就炸，而不是等到用户点了暂停才发现。
assert_matrix_complete()

__all__ = [
    "TASK_TYPES", "TASK_STATUSES", "TERMINAL_STATUSES", "UNFINISHED_STATUSES",
    "TASK_WRITE_MATRIX", "TASK_PRIORITY_MIN", "TASK_PRIORITY_MAX", "TASK_PRIORITY_DEFAULT",
    "ALLOWED_TRANSITIONS", "STATUS_LABELS", "ERROR_CODE_HTTP", "USER_MESSAGES",
    "TaskStateError", "domain_error", "assert_matrix_complete", "can_transit",
    "is_same_state", "assert_transit", "is_terminal", "is_unfinished",
    "is_write_task", "assert_task_type", "assert_priority",
]

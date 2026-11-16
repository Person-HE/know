"""Runner 注册表 —— 反向调度（IoC）的技术支点。

一比一复刻归档设计 task/runners/TaskRunnerRegistry.ts + ITaskRunner.ts：
  - 编译期 / 导入期：领域层不 import 任何上层业务代码，只依赖 ITaskRunner 接口；
  - 运行期：调度器 resolve(type) 拿到接口引用后调用 run()，不知道具体实现类；
  - register 重复注册 → TSF005；resolve 未注册 → TSF003；
  - assert_all_registered() 启动自检，缺任一类型立即抛错阻止应用启动。
"""
from __future__ import annotations

import threading
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Callable

from know_rag.task.checkpoint import Checkpoint
from know_rag.task.state_machine import TASK_TYPES, domain_error


@dataclass
class TaskResult:
    """执行结果。failed 为「失败但未中断整体任务」的单元数。"""

    succeeded: int = 0
    skipped: int = 0
    failed: int = 0
    duration_ms: int = 0
    checkpoint_path: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)
    failures: list[dict[str, Any]] = field(default_factory=list)
    # Runner 判定「整体任务应失败」时的真实错误码（嵌入/LLM 不可用等前置依赖缺失）。
    # 有值时调度器落 status=failed，绝不产出「completed 但 0 结果」的假绿。
    error_code: str | None = None
    error_message: str | None = None


@dataclass
class TaskRunContext:
    """Runner 的唯一入参，对应 ITaskRunner.TaskRunContext。

    should_pause / should_cancel 是调度器的真实中断信号（线程 Event），
    Runner 必须在每个可中断点检查，禁止「跑完再说」。
    """

    task_id: str
    kb_id: int | str
    payload: dict[str, Any]
    report_progress: Callable[[int, int, str | None], None]
    should_pause: Callable[[], bool]
    should_cancel: Callable[[], bool]
    get_checkpoint: Callable[[], Checkpoint | None]
    checkpoint: Checkpoint | None = None
    # 真实已完成单元数，由 advance() 维护。中断退出时 finish() 用它上报，
    # 不允许 Runner 自己写 total/total 把「0 个已处理」伪装成 100%。
    completed_units: int = field(default=0, init=False)

    @property
    def done(self) -> set[str]:
        cp = self.get_checkpoint()
        return set(cp.done) if cp else set()

    def mark_done(self, key: str) -> None:
        """把已完成单元记进检查点（内存中累积，由调度器在暂停时落盘）。"""
        cp = self.get_checkpoint()
        if cp is not None:
            cp.add_done(key)

    def advance(self, units: int, total: int, label: str | None = None) -> None:
        """推进到第 units 个已处理单元（含断点跳过项），并上报真实进度。"""
        if units > self.completed_units:
            self.completed_units = units
        self.report_progress(units, total, label)

    def finish(self, total: int) -> None:
        """循环结束统一收口：正常跑完是 100%，中断退出只报实际完成数。"""
        self.report_progress(self.completed_units, total, "")

    def interrupted(self) -> bool:
        return self.should_pause() or self.should_cancel()


class TaskRunner(ABC):
    """所有具体执行体的基类。子类必须声明 type/version/can_resume 并实现 run。"""

    type: str = ""
    version: int = 1
    can_resume: bool = True

    @property
    def runner_version(self) -> str:
        return f"{self.type}@v{self.version}"

    @abstractmethod
    def run(self, ctx: TaskRunContext) -> TaskResult:  # pragma: no cover - 接口
        raise NotImplementedError

    def serialize_checkpoint(self, data: Any) -> Any:
        return data

    def deserialize_checkpoint(self, data: Any) -> Any:
        return data

    def __repr__(self) -> str:  # pragma: no cover
        return f"<{type(self).__name__} type={self.type} version={self.version} canResume={self.can_resume}>"


class TaskRunnerRegistryError(Exception):
    def __init__(self, message: str, *, code: str, context: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.context = context or {}


class TaskRunnerRegistry:
    def __init__(self) -> None:
        self._runners: dict[str, TaskRunner] = {}
        self._lock = threading.RLock()

    def register(self, runner: TaskRunner) -> None:
        if not isinstance(runner, TaskRunner):
            raise TaskRunnerRegistryError(
                "系统内部错误：任务执行器必须实现 TaskRunner 接口",
                code="TSF003", context={"got": type(runner).__name__},
            )
        if runner.type not in TASK_TYPES:
            raise TaskRunnerRegistryError(
                "系统内部错误：注册了未知任务类型的执行器",
                code="TSF003", context={"type": runner.type, "known": list(TASK_TYPES)},
            )
        with self._lock:
            existing = self._runners.get(runner.type)
            if existing is not None:
                raise TaskRunnerRegistryError(
                    "系统内部错误：任务执行器重复注册",
                    code="TSF005",
                    context={
                        "type": runner.type,
                        "existingVersion": existing.version,
                        "incomingVersion": runner.version,
                    },
                )
            self._runners[runner.type] = runner

    def resolve(self, task_type: str) -> TaskRunner:
        """永不返回 None：未注册直接抛 TSF003。"""
        with self._lock:
            runner = self._runners.get(task_type)
        if runner is None:
            raise TaskRunnerRegistryError(
                "系统内部错误：任务执行器未就绪",
                code="TSF003",
                context={"type": task_type, "registered": self.list_registered()},
            )
        return runner

    def has(self, task_type: str) -> bool:
        with self._lock:
            return task_type in self._runners

    def list_registered(self) -> list[str]:
        with self._lock:
            return sorted(self._runners)

    def assert_all_registered(self) -> None:
        """启动自检：6 种类型必须全部注册，缺失立即抛错阻止启动。"""
        missing = [t for t in TASK_TYPES if not self.has(t)]
        if missing:
            raise TaskRunnerRegistryError(
                "系统内部错误：部分任务执行器未注册",
                code="TSF003", context={"missing": missing, "registered": self.list_registered()},
            )

    def describe(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                {"type": r.type, "version": r.version, "canResume": r.can_resume,
                 "class": type(r).__name__}
                for _, r in sorted(self._runners.items())
            ]


def task_error(code: str, message: str, context: dict | None = None) -> TaskRunnerRegistryError:
    """薄封装，方便其他模块按 errorCodes 取码。"""
    return TaskRunnerRegistryError(message, code=code, context=context)


__all__ = [
    "TaskRunContext", "TaskResult", "TaskRunner", "TaskRunnerRegistry",
    "TaskRunnerRegistryError", "task_error", "domain_error",
]

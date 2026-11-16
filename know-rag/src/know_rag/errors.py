"""错误码体系与「失败语义」纪律。

沿用 TS 版格式：`<模块前缀><类别><3 位序号>`，类别 P=参数 A=鉴权 B=业务 F=外部依赖故障。
例：`AIF005` = AI 模块 / 外部故障 / 005（嵌入服务不可用）。

本文件要守的一条纪律（这是原项目最值得保留的工程判断，见 RetrievalService.ts:138-181）：

    同一个底层故障，在不同链路上必须有不同语义。

    - RAG 问答链路：embedding 不可用 → 降级为「无检索直答」，绝不 500。
      理由：用户问一句就报错，产品不可用。
    - 图谱关系抽取 / 索引重建链路：embedding 不可用 → 必须抛 AIF005。
      理由：若同样静默返回空，任务会被标成 completed/100% 却产出 0 条边，
            界面显示「N 节点 / 0 关系」，用户无从区分「AI 服务挂了」和
            「这些文档确实没关系」。这就是缺陷目录里点名的「失败静默」。

所以：禁止在业务码里 `except Exception: return []`。要么显式抛本模块错误码，
要么显式声明 `DegradeResult`（带 degraded=True 且落 trace），二者必须可区分。
"""

from __future__ import annotations

from enum import IntEnum


class HttpStatus(IntEnum):
    BAD_REQUEST = 400
    UNAUTHORIZED = 401
    NOT_FOUND = 404
    CONFLICT = 409
    UNPROCESSABLE = 422
    TOO_MANY_REQUESTS = 429
    SERVER_ERROR = 500
    TIMEOUT = 504


class ErrorCode:
    """AI 模块错误码登记表。新增码必须在此登记，禁止就地字符串。"""

    # ── 参数类 AIP ────────────────────────────────────────────────
    # AIP001 有两种出口，HTTP 状态不同但错误码相同，这是刻意区分：
    #   - 业务代码里主动抛 ParamError(AIP001)（如 kb_id 缺失）→ 400，本表生效
    #   - 框架层的请求体 schema 校验失败 → 422（见 api/main.py 的 validation_error_handler），
    #     保持 422 是为了不破坏前端已按 FastAPI 约定写好的「422=表单/字段错」分支。
    AIP001 = "AIP001"  # 缺少 kb_id / query 为空
    AIP002 = "AIP002"  # top_k 越界
    AIP003 = "AIP003"  # 配置值非法（如 overlap > max_chars 且无法钳制）
    AIP004 = "AIP004"  # 鉴权失败（token 缺失/不符）→ 401（阶段 8.5 gate 6）

    # ── 业务类 AIB ────────────────────────────────────────────────
    AIB001 = "AIB001"  # 知识库不存在
    AIB002 = "AIB002"  # 文档无可用文本（空/纯图无 OCR）
    AIB003 = "AIB003"  # 分块输入为空文本
    AIB004 = "AIB004"  # agent 超出最大步数（显式失败，不返回半成品）
    AIB005 = "AIB005"  # 模型输出不合 schema，修复回路已耗尽
    AIB006 = "AIB006"  # 成本超阈值，需人工确认
    AIB007 = "AIB007"  # checkpoint 格式版本不匹配（续传前需人工处置，不许静默重来）

    # ── 外部故障类 AIF ────────────────────────────────────────────
    AIF001 = "AIF001"  # LLM 调用超时 → 504
    AIF002 = "AIF002"  # LLM 返回非 2xx
    AIF003 = "AIF003"  # 向量库不可用
    AIF004 = "AIF004"  # 文档解析失败
    AIF005 = "AIF005"  # 嵌入服务不可用（图谱/索引链路必须抛这个）
    AIF006 = "AIF006"  # 嵌入维度与向量表 DDL 声明不一致（不可回退项，需重建）
    AIF007 = "AIF007"  # 嵌入响应条数与请求条数不符（错位比失败更危险，当场拒）
    # 口径差异立此存照：旧规格 docs/03 把「零向量」也算 AIF007。本实现**不**为零向量抛——
    # 语料里确实有空串块，抛出去会让一整批 32 条一起失败，把可恢复的降级变成全量重跑；
    # 零向量与任何向量的距离是常数、召不回任何东西，交给上层按分数处理。
    # 判据在 embedding/normalize.py 的 normalize()，理由写在那儿的 docstring。
    AIF008 = "AIF008"  # checkpoint 文件损坏 / 读写失败（checksum 对不上按此处理）


# 扫描件的提示语放这儿：摄取报表按这个常量统计「待 OCR」的篇数。
# 同一句话若在两处各写一遍，统计就会对不上——这是 99 号文档点名的文档漂移在本仓库的预防动作。
AIB002_HINT_SCAN = "图片/扫描件本阶段未接 OCR，已列入未摄取清单（补 tesseract 中文包后重跑）"

# AIB005 的用户可见文案（修复回路耗尽）。与 AIB002 同一条理由收口在一处：
# 这句会同时出现在异常 message 和错误信封里，两处各写一遍迟早分叉。
# 面向排查者的细节（errors/raw/attempts）在异常 detail 里，不进这句人话。
AIB005_HINT = "模型输出不符合 schema，修复回路已耗尽（细节见 trace_id 对应日志）"

_HTTP_MAP: dict[str, HttpStatus] = {
    ErrorCode.AIP001: HttpStatus.BAD_REQUEST,
    ErrorCode.AIP004: HttpStatus.UNAUTHORIZED,
    ErrorCode.AIP002: HttpStatus.BAD_REQUEST,
    ErrorCode.AIP003: HttpStatus.UNPROCESSABLE,
    ErrorCode.AIB001: HttpStatus.NOT_FOUND,
    ErrorCode.AIB002: HttpStatus.UNPROCESSABLE,
    ErrorCode.AIB003: HttpStatus.UNPROCESSABLE,
    ErrorCode.AIB004: HttpStatus.SERVER_ERROR,
    ErrorCode.AIB005: HttpStatus.SERVER_ERROR,
    ErrorCode.AIB006: HttpStatus.CONFLICT,
    ErrorCode.AIF001: HttpStatus.TIMEOUT,
    ErrorCode.AIF002: HttpStatus.SERVER_ERROR,
    ErrorCode.AIF003: HttpStatus.SERVER_ERROR,
    ErrorCode.AIF004: HttpStatus.SERVER_ERROR,
    ErrorCode.AIF005: HttpStatus.SERVER_ERROR,
    ErrorCode.AIF006: HttpStatus.SERVER_ERROR,
    ErrorCode.AIF007: HttpStatus.SERVER_ERROR,
}


class KnowError(Exception):
    """所有可预期失败的基类。message 面向使用者，detail 面向排查者。"""

    def __init__(self, code: str, message: str, detail: dict[str, object] | None = None) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.detail = detail or {}

    @property
    def http_status(self) -> HttpStatus:
        return _HTTP_MAP.get(self.code, HttpStatus.SERVER_ERROR)


class ParamError(KnowError):
    pass


class BusinessError(KnowError):
    pass


class ExternalFailureError(KnowError):
    """外部依赖故障。是否降级由调用方按上面的「失败语义纪律」决定，本类不做静默。"""


def to_payload(err: KnowError, trace_id: str) -> dict[str, object]:
    """统一响应包装：错误码 + 人话 + trace_id。trace_id 让前端能把这条错误和后端日志对上。"""
    return {
        "ok": False,
        "code": err.code,
        "message": err.message,
        "trace_id": trace_id,
        "detail": err.detail,
    }

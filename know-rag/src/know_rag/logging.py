"""结构化日志 + trace_id 贯穿。

为什么 trace_id 必须在中间件注入、而不是在业务函数里传参：
    RAG 的一次失败有三种现象完全相同的模式——没召回到 / 召回到了但被上下文预算截掉 /
    召回和拼装都对但模型无视引用编了答案。要在事后区分，唯一办法是把这四步的关键计数
    都打在同一个 trace_id 上。业务函数手动传 trace_id 必然漏步，所以走上下文变量。

对应原项目的进度：TS 版有 pino 结构化日志、有把 token_usage 存进单条消息
（ChatService.ts:88-110），但没有一个 id 把「检索→拼装→生成→引用」串起来，
也没有聚合查询。这就是 py-refactor/02 卡 22 要补的东西。
"""

from __future__ import annotations

import logging
import sys
import time
import uuid
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

import structlog
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

_trace_id_var: ContextVar[str] = ContextVar("trace_id", default="-")

def ensure_utf8_stdout() -> None:
    """把 stdout 固定成 UTF-8 + 行缓冲。

    两个本机实测原因：
    1. Windows 控制台/子进程默认 GBK(cp936)，中文日志和中文答案会炸码；
    2. 输出重定向到文件时默认块缓冲，`know-rag check` 的逐条 gate 进度会憋到进程
       退出才出现，看着像挂死——自检命令「看不到进度」和 FAIL 一样没用。
    """
    stream = sys.stdout
    if hasattr(stream, "reconfigure"):
        stream.reconfigure(encoding="utf-8", line_buffering=True)  # type: ignore[attr-defined,unused-ignore]


ensure_utf8_stdout()


def configure_logging(level: str = "INFO") -> None:
    structlog.configure(
        processors=[
            # merge_contextvars：把 bind_contextvars 绑上的 trace_id 自动带进每条日志
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="%H:%M:%S.%f", utc=False),
            structlog.processors.StackInfoRenderer(),
            structlog.processors.format_exc_info,
            structlog.dev.ConsoleRenderer(colors=False),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(
            getattr(logging, level.upper(), logging.INFO)
        ),
        logger_factory=structlog.PrintLoggerFactory(),
        cache_logger_on_first_use=True,
    )


def current_trace_id() -> str:
    return _trace_id_var.get()


def new_trace_id() -> str:
    return uuid.uuid4().hex[:12]


class TraceMiddleware(BaseHTTPMiddleware):
    """每个请求一个 trace_id；响应头回带，前端报错时能直接把这串贴回来定位。"""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        tid = request.headers.get("X-Trace-Id") or new_trace_id()
        token = _trace_id_var.set(tid)
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(trace_id=tid)
        t0 = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
            structlog.get_logger("http").info(
                "request.done",
                method=request.method,
                path=request.url.path,
                elapsed_ms=elapsed_ms,
            )
            _trace_id_var.reset(token)
        response.headers["X-Trace-Id"] = tid
        return response


@contextmanager
def span(name: str, **fields: Any) -> Iterator[dict[str, Any]]:
    """轻量计时段：with span("retrieval", kb_id=1) as rec: ... 退出时自动记耗时。

    阶段 8 的 trace 聚合接口就是消费这些记录（落 sqlite），所以现在就把
    「记什么字段」定下来，避免后面为了补指标去改各处业务码。
    """
    rec: dict[str, Any] = {"name": name, **fields}
    t0 = time.perf_counter()
    log = structlog.get_logger("span")
    try:
        yield rec
    finally:
        rec["elapsed_ms"] = round((time.perf_counter() - t0) * 1000, 1)
        log.info("span.end", **rec)


Handler = Callable[[Request], Awaitable[Response]]

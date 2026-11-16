"""唯一后端装配：一个 uvicorn 进程、一个 FastAPI app、一套 Python 实现。

【架构定性】
  · /api/v1/**  桌面端契约（api/v1.py）：Electron preload 指向的 apiBaseUrl，
                 向量 RAG + 真多轮会话 + citations + usage，前端实际消费的入口。
  · /internal/** 桌面端引导与健康检查（同上文件），preload 的 bootstrapUrl。
  · /health      进程健康探针（Electron 主进程探活用）。
  问答只有「向量 RAG」这一条链路，检索档由 config.embed_model / embed_dim 决定，
  嵌入不可达时由 RetrievalService 诚实回退 BM25（不伪造向量）。
  不存在 Express/TS 后端，不存在第二套前端，不存在契约 mock 服务，不存在第二套问答链路。

脱敏与注入扫描作为安全护栏保留在 chat/向量链路里按需接入；历史「原生 /ask + /ask/stream」
的 BM25 评测档已于架构收敛中移除——它只为离线评测/回放服务，前端从不调用，现已抽离到
cli 子命令（eval / trace_stats / replay / stats），不再挂进生产 FastAPI。
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from know_rag.api.security import SecurityMiddleware, rotate_bootstrap_token
from know_rag.config import get_settings
from know_rag.errors import ErrorCode, KnowError, ParamError, to_payload
from know_rag.logging import TraceMiddleware, configure_logging, current_trace_id, new_trace_id
from know_rag.api.v1 import (
    v1 as v1_router,
    internal as internal_router,
    init_db as init_v1_db,
    ensure_seed as ensure_v1_seed,
    wire_task_module,
)

_s = get_settings()
configure_logging(_s.log_level)

app = FastAPI(
    title="know-rag",
    version="1.0.0",
    description="Know 知识库桌面端后端：完整 Python 版，含知识库管理、文档上传、任务系统、RAG 问答",
)

# 桌面端 /api/v1 契约 + /internal 引导（与 Electron preload 的 apiBaseUrl/bootstrapUrl 对齐）
app.include_router(v1_router)
app.include_router(internal_router)

# 启动时初始化适配层的真实 SQLite + 真实示例知识库（幂等）
init_v1_db()
ensure_v1_seed()

# 阶段 3：注册 6 类真实 Runner → 启动自检 → 崩溃自愈 → 拉起调度器 worker。
# 必须在 DB 初始化之后、监听之前；缺任一 Runner 会直接抛错阻止启动。
wire_task_module()


@app.exception_handler(KnowError)
async def know_error_handler(request: Request, exc: KnowError) -> JSONResponse:
    """所有可预期失败统一走这个出口：带错误码 + 人话 + trace_id，不裸抛 500 堆栈。"""
    return JSONResponse(
        status_code=int(exc.http_status), content=to_payload(exc, current_trace_id())
    )


@app.exception_handler(RequestValidationError)
async def validation_error_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """框架级校验失败也纳入统一出口。

    原 FastAPI 默认返回 `{"detail":[...]}`，形态和业务错误不同——前端要写两套错误处理，
    且不带 trace_id，用户报障时无法定位。这里包成同一个 envelope。
    """
    err = ParamError(
        ErrorCode.AIP001,
        "请求参数校验失败",
        {"errors": jsonable_encoder(exc.errors())},
    )
    return JSONResponse(status_code=422, content=to_payload(err, current_trace_id()))


@app.exception_handler(StarletteHTTPException)
async def http_error_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    """包括请求体不是合法 UTF-8 JSON 这类框架 400（本机 curl 传中文实测会撞）。"""
    err = ParamError(
        ErrorCode.AIP001,
        str(exc.detail),
        {"http_status": exc.status_code},
    )
    return JSONResponse(
        status_code=exc.status_code, content=to_payload(err, current_trace_id())
    )


app.add_middleware(TraceMiddleware)

# 安全护栏（阶段 0）：挂在 CORS 之内、路由之外。
# 顺序关键：CORS 必须在最外层先处理带 X-KB-Local-Token 的 OPTIONS 预检，
# 否则预检被 401 拦掉，前端跨域请求全挂。SecurityMiddleware 在 CORS 之后、
# 路由之前执行 originGuard/localToken/rateLimit/kbWritable。
rotate_bootstrap_token()  # 加载/初始化固定本地令牌，与前端 localStorage 稳定对齐
app.add_middleware(SecurityMiddleware)

# 桌面端 file:// 页面的 origin 为 "null"，且会带自定义头 X-KB-Local-Token，
# 触发 CORS 预检。前端未使用 withCredentials，故通配源 + 关闭凭据即可安全放行。
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allow_headers=["*"],
)


def build_app() -> FastAPI:
    """给测试用：返回同一个已装配好的 app 实例（TestClient 直接消费）。"""
    return app


@app.get("/health")
async def health() -> dict[str, Any]:
    s = get_settings()
    return {
        "ok": True,
        "embed_model": s.embed_model,
        "embed_dim": s.embed_dim,
        "chat_model": s.chat_model,
        "retrieval_enabled": True,
        "auth_enabled": bool(s.auth_token),
    }


# 历史说明：原位于此的 /api/dashboard、/api/projects、/api/tasks、/api/notes、
# /api/issues、/api/course、/api/interviews、/api/settings、/api/workspace、
# /api/source/tree、/api/system 等端点为硬编码假数据演示，已于「一套后端」清理中移除。
# 前端渲染层统一走 /api/v1（api/v1.py），系统状态走 /internal，避免假数据污染真实契约。


def run() -> None:
    import uvicorn

    uvicorn.run("know_rag.api.main:app", host=_s.host, port=_s.port, reload=True)

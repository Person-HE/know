"""桌面端请求级安全护栏（阶段 0，对应 TS 设计 originGuard/localToken/rateLimit/kbWritable）。

四个守卫一次性挂在 /api/v1（及 /ask 等非豁免端点）之前，按序执行：

1. originGuard —— 仅放行本机回环地址（127.0.0.1 / ::1 / 127.*）。桌面应用只绑
   127.0.0.1，远端连进来一定是越权，直接 403。这是「本地应用不该被局域网扫到」的底线。
2. localToken  —— 校验 `X-KB-Local-Token`。令牌持久化在 ``kb-data/.local_token``，
   `/internal/bootstrap` 免鉴权发给本机回环，前端启动拉取后逐请求携带。
   常量时间比对，缺失/不符 → 401 SYSA002，前端会自愈重新 bootstrap。
   （可选）若 config.auth_token 已配置，X-Api-Key / Authorization: Bearer 命中同样放行——
   纯增量能力，不会让默认本地流程失效。
3. rateLimit  —— 每客户端 60/min 滑动窗口；任务进度轮询与 SSE 流（`/progress`、`/ask/stream`）
   按 TS 架构 4.3 豁免，避免高频轮询被自己限死。超限 → 429 SYSA003。
4. kbWritable  —— 全局只读模式（config.kb_readonly）下，写方法 fail-closed → 403 SYSA004。
   即便某条路由漏判只读，也有中间件兜底。

豁免：`/internal/*`（引导/探活）、`/health`、`/docs`、`/redoc`、`/openapi.json`、`/favicon`。
`/internal` 豁免是设计隔离（挂载隔离而非 if 跳过），bootstrap 才能发令牌、health 才能探活。
"""

from __future__ import annotations

import hmac
import threading
import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from know_rag.config import get_settings

# ── 本地引导令牌（持久化，与 .master_key 同目录） ─────────────────────────
_BOOTSTRAP_TOKEN: str | None = None
_token_lock = threading.Lock()


def _local_token_path():
    from pathlib import Path

    from know_rag.api.crypto import master_key_path

    return Path(master_key_path()).with_name(".local_token")


def rotate_bootstrap_token() -> str:
    """后端启动时调用：加载固定本地令牌；文件不存在才生成并原子落盘。

    ``/internal/bootstrap`` 本来就免鉴权把当前令牌发给任何回环请求者，
    所以重启轮换不扩大也不缩小安全边界，却会让前端 localStorage 里的值
    短暂失效、产生首波 401。持久化让前后端口径始终一致；前端的 401 自愈
    仍保留，用于令牌文件被清除等异常情况。
    """
    global _BOOTSTRAP_TOKEN
    path = _local_token_path()
    tok = ""
    try:
        candidate = path.read_text(encoding="utf-8").strip()
        if candidate.startswith("local-token-") and len(candidate) >= 32:
            tok = candidate
    except (OSError, ValueError):
        tok = ""
    if not tok:
        tok = "local-token-" + uuid.uuid4().hex[:24]
        try:
            import os
            import tempfile

            path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix=".tok-", suffix=".tmp", dir=str(path.parent))
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(tok)
            os.replace(tmp, str(path))
        except OSError:
            # 落盘失败不阻断启动：本次进程内令牌仍可用，下次启动可能重新生成。
            pass
    with _token_lock:
        _BOOTSTRAP_TOKEN = tok
    return tok


def get_bootstrap_token() -> str:
    """惰性取令牌；未初始化时按同一持久化规则加载，保证口径一致。"""
    if _BOOTSTRAP_TOKEN is None:
        return rotate_bootstrap_token()
    return _BOOTSTRAP_TOKEN


def _constant_time_eq(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def _supplied_api_key(request: Request) -> str:
    """可选的强令牌位：X-Api-Key 或 Authorization: Bearer。"""
    header = request.headers.get("x-api-key", "")
    if header:
        return header
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[len("bearer "):].strip()
    return ""


def _is_loopback(host: str | None) -> bool:
    if not host:
        return False
    h = host.strip().lower()
    if h in ("127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"):
        return True
    return h.startswith("127.")


def _rid() -> str:
    return uuid.uuid4().hex[:12]


# ── 限速（进程内，每客户端滑动窗口） ─────────────────────────────────────
_RATE: dict[str, list[float]] = {}
_rate_lock = threading.Lock()
RATE_LIMIT_PER_MIN = 60
_RATE_WINDOW_S = 60.0
_RATE_EXEMPT_SUBSTR = ("/ask/stream", "/progress")


class SecurityMiddleware(BaseHTTPMiddleware):
    EXEMPT_PREFIX = ("/internal", "/health", "/docs", "/redoc", "/openapi.json", "/favicon")

    def _rate_allow(self, key: str) -> bool:
        now = time.time()
        with _rate_lock:
            hits = _RATE.get(key)
            if hits is None:
                hits = []
            # 清掉 60s 前的
            hits = [t for t in hits if now - t < _RATE_WINDOW_S]
            if len(hits) >= RATE_LIMIT_PER_MIN:
                _RATE[key] = hits
                return False
            hits.append(now)
            _RATE[key] = hits
            return True

    async def dispatch(self, request: Request, call_next):
        path = request.url.path

        # 豁免路径：引导、探活、文档，不走任何守卫（挂载隔离）
        if any(path.startswith(p) for p in self.EXEMPT_PREFIX):
            return await call_next(request)

        # 1) originGuard：仅本机回环
        if not _is_loopback(request.client.host if request.client else None):
            return JSONResponse(
                status_code=403,
                content={"code": "SYSA001", "message": "仅允许本机回环访问", "requestId": _rid()},
            )

        # 2) localToken：X-KB-Local-Token 必须匹配 bootstrap 令牌（常量时间）
        s = get_settings()
        supplied_local = request.headers.get("x-kb-local-token", "")
        token_ok = _constant_time_eq(supplied_local, get_bootstrap_token())
        if not token_ok and s.auth_token:
            token_ok = _constant_time_eq(_supplied_api_key(request), s.auth_token)
        if not token_ok:
            return JSONResponse(
                status_code=401,
                content={"code": "SYSA002", "message": "本地令牌缺失或无效", "requestId": _rid()},
            )

        # 3) rateLimit：60/min（progress/stream 豁免）
        if not any(sub in path for sub in _RATE_EXEMPT_SUBSTR):
            client_key = request.client.host if request.client else "unknown"
            if not self._rate_allow(client_key):
                return JSONResponse(
                    status_code=429,
                    content={"code": "SYSA003", "message": "请求过于频繁，请稍后再试", "requestId": _rid()},
                )

        # 4) kbWritable：全局只读模式下写操作 fail-closed
        if s.kb_readonly and request.method in ("POST", "PUT", "DELETE", "PATCH"):
            return JSONResponse(
                status_code=403,
                content={"code": "SYSA004", "message": "当前为只读模式，禁止写操作", "requestId": _rid()},
            )

        return await call_next(request)

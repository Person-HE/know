"""请求级鉴权开关（阶段 8.5 gate 6）。

默认关：本机单用户场景，鉴权是**可开启的选项**不是默认负担。
开启后无 token / token 不符 → 401（AIP004），错误形态走统一 envelope。
默认只绑 127.0.0.1 由 config.host 承担（改动它属于部署决策，不归本文件）。

为什么是 FastAPI dependency 而不是中间件：依赖显式挂在路由上——
哪些端点受保护一目了然，/health 必须无鉴权可达（探活带鉴权是把运维
工具变成障碍），这个例外写在路由声明里比写在中间件的 if 列表里诚实。
"""

from __future__ import annotations

from fastapi import Request

from know_rag.config import get_settings
from know_rag.errors import ErrorCode, ParamError


def _supplied_token(request: Request) -> str:
    """两个常用的携带位都认：X-Api-Key 头（机器对机器）与 Authorization: Bearer
    （浏览器/客户端生态的默认形态）。都不带就是没带。"""
    header = request.headers.get("x-api-key")
    if header:
        return header
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[len("bearer "):].strip()
    return ""


async def require_token(request: Request) -> None:
    """鉴权依赖。token 未配置 = 功能关闭，直接放行——判断在服务启动配置，
    不在每个请求里重复。"""
    expected = get_settings().auth_token
    if not expected:
        return
    if _supplied_token(request) != expected:
        raise ParamError(
            ErrorCode.AIP004,
            "缺少或错误的访问令牌",
            {"hint": "用 X-Api-Key 头或 Authorization: Bearer 携带"},
        )

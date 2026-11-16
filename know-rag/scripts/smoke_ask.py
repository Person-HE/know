"""端到端冒烟：用 httpx 显式 UTF-8 发一次 /ask。

存在的理由是一次真实失败：命令行 curl 传含中文的 JSON 体，在本机得到
`400 {"detail":"There was an error parsing the body"}`，4.6ms 就返回——
说明请求根本没进业务码，是请求体字节不是合法 UTF-8 被框架拒了
（Windows 控制台/curl 走 GBK 码页，中文被按 GBK 编码送进 JSON 体）。
**服务端没错，是客户端编码不对**，这正是本机已知编码坑的又一种形态。

所以：任何要发中文的验证一律走本脚本（httpx 的 json= 强制 UTF-8），
别拿 curl 的失败当服务不可用的证据。要连 curl 一起留证据，加
`--data-binary @file` 且文件存成 UTF-8 无 BOM。

（这类框架 400 从阶段 0 起也会被包进统一错误 envelope，见 api/main.py 的
`http_error_handler`；返回体不再是 `{"detail": ...}`。）
"""

from __future__ import annotations

import sys

import httpx

from know_rag.config import get_settings
from know_rag.logging import ensure_utf8_stdout

ensure_utf8_stdout()


def main() -> int:
    s = get_settings()
    url = f"http://{s.host}:{s.port}/ask"
    payload = {"kb_id": 1, "question": "用一句话说明断点续传解决什么问题"}
    try:
        r = httpx.post(url, json=payload, timeout=300.0)
    except httpx.HTTPError as exc:
        print(f"FAIL 连不上 {url}：{type(exc).__name__}: {exc}")
        print("处置：先 uv run know-rag up")
        return 1
    print(f"status={r.status_code}  elapsed={r.elapsed.total_seconds():.1f}s")
    print(f"x-trace-id={r.headers.get('x-trace-id')}")
    if r.status_code != 200:
        print(r.text[:400])
        return 1
    body = r.json()
    print(f"degraded={body['degraded']} reason={body['degrade_reason']}")
    print(f"usage={body['usage']}")
    print("answer:", body["answer"][:300])
    return 0


if __name__ == "__main__":
    sys.exit(main())

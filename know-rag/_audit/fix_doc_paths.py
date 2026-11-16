"""把「docs/py-refactor」统一改成「../docs/py-refactor」——设计文档在仓库同级，不在仓库里。

为什么要有这个脚本而不是手改：这条口径横跨 15 个域、几十处引用，手改必漏；
而且**源码里的 docstring 也算一处**（`src/know_rag/__init__.py`、`domain/ports.py`、
`ingest/report.py`、`practice/normalize.py` 的文首注释里原本写的是裸 `docs/py-refactor`），
手记是逐字引这些行的，所以**先改源码、再改手记**，两边才能对上整行。
只改路径前缀，不动任何文字内容。

跑法：
    PYTHONIOENCODING=utf-8 uv run python _audit/fix_doc_paths.py            # 只报告
    PYTHONIOENCODING=utf-8 uv run python _audit/fix_doc_paths.py --write     # 落盘改
判据（与 `_audit/handbook_audit.py` 的 BARE_DOCS 同一条正则）：
    (?<!\\../)(?<![\\w/])docs/py-refactor
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BARE_DOCS = re.compile(r"(?<!\.\./)(?<![\w/])docs/py-refactor")

TARGETS = (
    ROOT / "实战手记",
    ROOT / "src",
    ROOT / "practice",
    ROOT / "_audit",
    ROOT / "scripts",
    ROOT / "tests",
)
SUFFIXES = {".md", ".py", ".toml"}


def main(write: bool) -> int:
    total = 0
    files = 0
    for base in TARGETS:
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file() or p.suffix not in SUFFIXES or "__pycache__" in p.parts:
                continue
            if p == Path(__file__).resolve():
                continue        # 本文件自己的正则与说明里就带着裸前缀，不参与统计
            if p.name == "handbook_audit.py":
                continue        # 审计脚本里的 BARE_DOCS 正则就是这条判据本身，不许被自己改掉
            text = p.read_text(encoding="utf-8", errors="replace")
            n = len(BARE_DOCS.findall(text))
            if not n:
                continue
            total += n
            files += 1
            print(f"{n:>3}  {p.relative_to(ROOT)}")
            for m in BARE_DOCS.finditer(text):
                ln = text[: m.start()].count("\n") + 1
                line = text.splitlines()[ln - 1].strip()
                print(f"      L{ln}| {line[:110]}")
            if write:
                p.write_text(BARE_DOCS.sub("../docs/py-refactor", text), encoding="utf-8")
    print(f"== {'已改写' if write else '待改写'} {total} 处，涉及 {files} 个文件")
    return 0


if __name__ == "__main__":
    sys.exit(main("--write" in sys.argv))

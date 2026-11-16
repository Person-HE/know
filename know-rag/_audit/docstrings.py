"""把每个模块 docstring 的首行抽出来，供 99-代码覆盖核对表 的「作用」栏取证用。

为什么单独成文件：口径表里那句"每个文件都登记过"必须能重跑，内联 `python -c` 留不下证据。
"""

from __future__ import annotations

import ast
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]


def first_doc(path: pathlib.Path) -> str:
    try:
        d = ast.get_docstring(ast.parse(path.read_text(encoding="utf-8")))
    except (SyntaxError, UnicodeDecodeError) as exc:  # 抽取失败就当没 docstring，不硬编
        return f"(解析失败: {type(exc).__name__})"
    lines = (d or "").strip().splitlines()
    return lines[0] if lines else "(无模块 docstring)"


def main() -> int:
    dirs = ["src/know_rag", "scripts", "practice", "tests"]
    for d in dirs:
        base = ROOT / d
        for p in sorted(base.rglob("*.py")):
            print(f"{p.relative_to(ROOT)} :: {first_doc(p)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

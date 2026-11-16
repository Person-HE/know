#!/usr/bin/env python3
"""privacy_fix.py —— 手记隐私线机械修订：把私人绝对路径换成「读者自己填得出」的写法。

判据（来自 00-README 的口径纪律）：手记里不许出现带用户名/带本机目录树的绝对路径。
但「读者要在仓库根目录跑命令」这个信息得留着，所以不是删掉，是换成占位：
  cd D:\\project\\...\\know-rag            ->  cd <仓库根目录>
  D:\\project\\...\\know-rag\\data\\traces\\ ->  data\\traces\\        （改成仓库相对路径）
  C:\\Users\\LENOVO\\...\\个人知识库        ->  C:\\Users\\<用户名>\\...\\<私人库目录>
只替换列出的这几条精确串，不做模糊匹配；替换前后逐条打印，改完由 verbatim 审计复核。
用法：uv run python _audit/privacy_fix.py [--apply]
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HANDBOOK = ROOT / "实战手记"

RULES: list[tuple[str, str]] = [
    # 先做带上下文的精确串，再用通用前缀剥离（顺序反了会把上下文串拆坏）
    ("cd D:\\project\\Tool\\Know\\know-rag", "cd <仓库根目录>"),
    ("仓库根目录 `D:\\project\\Tool\\Know\\know-rag\\` 下执行", "仓库根目录下执行"),
    ("项目根 = `D:\\project\\Tool\\Know\\know-rag\\`", "项目根 = 本仓库根目录"),
    ("（项目根 `D:\\project\\Tool\\Know\\know-rag\\`）", "（在本仓库根目录）"),
    ("（项目根 = `D:\\project\\Tool\\Know\\know-rag`）", "（项目根 = 本仓库根目录）"),
    ("C:\\Users\\LENOVO\\AppData\\Roaming\\KnowledgeBase\\个人知识库",
     "C:\\Users\\<用户名>\\AppData\\Roaming\\<私人库目录>"),
    ("C:\\Users\\LENOVO\\AppData\\Roaming\\KnowledgeBase", "C:\\Users\\<用户名>\\AppData\\Roaming\\<私人库目录>"),
    ("C:\\Users\\LENOVO\\a.txt", "C:\\Users\\<用户名>\\a.txt"),
    ("C:\\Users\\lenovo\\secrets.txt", "C:\\Users\\<用户名>\\secrets.txt"),
    # 最后兜底：剩下的一律剥成仓库相对路径
    ("D:\\project\\Tool\\Know\\know-rag\\", ""),
    ("D:\\project\\Tool\\Know\\know-rag", "<仓库根目录>"),
]


def main() -> int:
    apply = "--apply" in sys.argv
    total = 0
    for p in sorted(HANDBOOK.rglob("*.md")):
        text = p.read_text(encoding="utf-8")
        new = text
        hits: list[str] = []
        for old, rep in RULES:
            c = new.count(old)
            if c:
                hits.append(f"{old[:44]}… x{c}")
                new = new.replace(old, rep)
        if new != text:
            total += len(hits)
            print(f"{p.relative_to(ROOT)}: " + "; ".join(hits))
            if apply:
                p.write_text(new, encoding="utf-8")
    residual = 0
    for p in sorted(HANDBOOK.rglob("*.md")):
        t = p.read_text(encoding="utf-8")
        for pat in ("D:\\project", "C:\\Users\\LENOVO", "C:\\Users\\lenovo"):
            if pat in t:
                print(f"RESIDUAL {pat} -> {p.relative_to(ROOT)}")
                residual += 1
    print(f"\n== rules hit={total} residual={residual} applied={apply}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

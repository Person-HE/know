"""手记进度盘点：从磁盘点数、每篇字节、★/◐/— 标记，可回写 00-README 第 3 节的标记列。

为什么要有这个脚本：`00-README.md` 第 3 节那张「域 × 六篇」的标记表和第 5 节的进度段
都是**会过期的描述**——手记每加一篇它就假一次。凡是「能从磁盘算出来的」，就不该手抄进正文。
这个脚本把两件过期物变回可复跑的一句命令。

跑法：
    PYTHONIOENCODING=utf-8 uv run python _audit/handbook_status.py             # 只盘点并打印
    PYTHONIOENCODING=utf-8 uv run python _audit/handbook_status.py --write-markers
                                                              # 顺带把第 3 节的标记列按磁盘重写

判据（与 `00-README.md` 的厚度纪律一致）：
- **★** 该篇存在且 ≥ `SIZE_MIN`（40,000 字节）。
- **◐** 该篇存在但低于门槛（写薄了，正在加厚）。
- **—** 该篇不存在。
字节是 `Path.stat().st_size`（磁盘真值，不是字数）；篇数按 ①②③④⑤⑥ 六个前缀认。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HANDBOOK = ROOT / "实战手记"
README = HANDBOOK / "00-README.md"
PREFIXES = ("①", "②", "③", "④", "⑤", "⑥")
SIZE_MIN = 40_000


def scan() -> list[tuple[str, list[str], list[int | None]]]:
    """返回 [(域号, 六个标记, 六个字节数)]，按域号升序。"""
    out: list[tuple[str, list[str], list[int | None]]] = []
    for d in sorted(p for p in HANDBOOK.glob("域*") if p.is_dir()):
        marks: list[str] = []
        sizes: list[int | None] = []
        for pre in PREFIXES:
            hits = sorted(d.glob(f"{pre}*.md"))
            if not hits:
                marks.append("—")
                sizes.append(None)
                continue
            b = hits[0].stat().st_size
            sizes.append(b)
            marks.append("★" if b >= SIZE_MIN else "◐")
        out.append((d.name[:3], marks, sizes))
    return out


def render_table(rows: list[tuple[str, list[str], list[int | None]]]) -> str:
    lines = ["域  ①②③④⑤⑥   合计字节        篇数  最薄的一篇", "-" * 62]
    for dom, marks, sizes in rows:
        have = [s for s in sizes if s is not None]
        total = sum(have)
        thin = min(have) if have else 0
        lines.append(
            f"{dom}  {' '.join(marks)}  {total:>10,} B   {len(have)}/6   "
            f"{thin:,} B" + ("   ← 低于 40 KB" if thin < SIZE_MIN else "")
        )
    return "\n".join(lines)


def write_markers(rows: list[tuple[str, list[str], list[int | None]]]) -> str:
    """把 00-README 第 3 节表格每行末尾的六个标记格改成磁盘真值。只动标记格，不动主线句。"""
    if not README.is_file():
        return "00-README.md 不存在，跳过回写"
    text = README.read_text(encoding="utf-8")
    by_dom = {dom: marks for dom, marks, _ in rows}
    changed = 0

    def sub(m: re.Match[str]) -> str:
        nonlocal changed
        dom = "域" + m.group("d")
        marks = by_dom.get(dom)
        if marks is None:
            return m.group(0)
        new = " | " + " | ".join(marks) + " |"
        rebuilt = "| " + m.group("d") + " " + m.group("head").rstrip() + new
        if rebuilt != m.group(0):
            changed += 1
        return rebuilt

    cell = r"[^^\n|]*\|"
    pat = re.compile(
        r"\| (?P<d>\d{2}) (?P<head>[^\n]*?)\|(?P<tail>" + cell * 6 + r")\s*$"
    )
    out = "\n".join(pat.sub(sub, ln) for ln in text.split("\n"))
    README.write_text(out, encoding="utf-8")
    return f"已回写 00-README 第 3 节：改动 {changed} 行"


def main(argv: list[str]) -> int:
    rows = scan()
    print(render_table(rows))
    have = [s for _, _, ss in rows for s in ss if s is not None]
    print("-" * 62)
    print(f"文件数 {len(have)} / {len(rows) * 6}    总字节 {sum(have):,} B")
    thin = [(dom, pre, s) for dom, marks, sizes in rows
            for pre, m, s in zip(PREFIXES, marks, sizes, strict=True)
            if s is not None and s < SIZE_MIN]
    absent = [(dom, pre) for dom, marks, _ in rows
              for pre, m in zip(PREFIXES, marks, strict=True) if m == "—"]
    print(f"低于门槛 {len(thin)} 篇：" + ", ".join(f"{d}{p} {s:,}B" for d, p, s in thin))
    print(f"缺篇 {len(absent)} 个：" + ", ".join(f"{d}{p}" for d, p in absent))
    if "--write-markers" in argv:
        print(write_markers(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

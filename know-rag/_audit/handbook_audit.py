#!/usr/bin/env python3
"""handbook_audit.py —— 实战手记全量的机器审计（一次跑完，落盘报表）。

它回答四个问题，每个文件一段结论：
  A 结构：字节数是否过 40KB 门槛、尾部有没有残留续写占位、有没有「事实清单/自查清单」。
  B 口径：禁用词（企业级/多租户）、私人绝对路径、`文件.py:行号` 式行号引用、
          规范文档路径写成 `docs/` 而不是 `../docs/`（本仓库里没有 know-rag/docs）。
  C 编造：md 围栏代码块里的「有意义行」是否能在仓库源码或日志/设计文档里整行找到
          （判据同 _audit/verbatim_check_fast.sh，但从 O(n·grep) 改成一次建集合）。
  D 危险清单：python 围栏里对不上源码、且该块没有任何「这段不是真码」标注的行——
          这些是必须被人逐条看过的行，报表给 md 里的行号。

用法：uv run python _audit/handbook_audit.py [--sample N] [--only 域07]
输出：stdout 摘要 + _audit/handbook_audit_report.txt（明细，改前改后各存一份可当回归看）
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent          # know-rag/
HANDBOOK = ROOT / "实战手记"
CODE_TOPS = ("src", "tests", "scripts", "practice")
CODE_SUFFIXES = {".py", ".toml"}
DOC_DIRS = (ROOT.parent / "docs", ROOT / "docs")       # ../docs 存在，know-rag/docs 多半不存在

SIZE_MIN = 40_000
SENTINELS = ("<!-- CONTINUE -->", "<!-- MORE -->", "<!-- 续 -->", "TODO 续写")
TAIL_SECTIONS = ("事实清单", "自查清单")
BANNED = ("企业级", "多租户")
PERSONAL = ("C:\\Users", "D:\\project", "C:/Users", "D:/project")
LINE_REF = re.compile(r"\.(py|toml):[1-9]\d{0,4}\b")
# 为什么只禁 .py/.toml 的行号、不禁 .ts：Python 侧代码天天在改，手记写 `chunker.py:88`
# 三天就成假话；旧 TS 实现（`kb-tool/`）已冻结不再动，手记引它只为「这想法来自哪儿」，
# 那类指针写死行号反而是可核对的出处（2026-10-20 逐条打开 `ChunkService.ts` 等文件
# 验过 104-161 / 52-56 / 227-232 / 74-77 / 138-181 都落在真实代码上）。口径见 00-README。
BARE_DOCS = re.compile(r"(?<!\.\./)(?<![\w/])docs/py-refactor")
FENCE = re.compile(r"^\s*```")
# 「无意义行」过滤：注释、分隔、占位、终端提示符行——这些不参与逐字核对
NOISE = re.compile(r"^\s*(#|--|//|\"\"\"|\.\.\.|【|>>>|\$)")

# 「这段不是仓库真码」的合法自证标记：块前 10 行或块内出现即算已标注
TEACHING_MARKS = (
    "非真实代码", "教学示例", "反例", "伪码", "示意", "记忆锚点", "Java 直觉",
    "手写空位", "你要填", "NotImplementedError", "样例", "示范", "不存在的",
    "想象", "假代码", "改编", "简化", "为了讲", "讲原理", "骨架", "伪", "改写",
    "示例", "口述", "类比", "比喻", "错误写法", "错在", "故意", "对策", "该怎么做",
)


def read_lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8", errors="replace").splitlines()


# 「企业级 / 多租户」是被本人裁定排除的对外措辞（阶段 9 不做）。但审计要抓的是**把它们当卖点说**，
# 不是「声明这两样不做」——后者出现在 00-README 的禁词清单与范围纪律里，删了反而丢掉纪律本身。
# 所以按行判：同一行里出现下面任一否定语，就当成免责声明，不计数。
BANNED_DISCLAIM = ("不做", "不在范围", "不许", "禁止", "禁词", "禁用", "不是", "不搞",
                   "移出", "排除", "不出现", "不排期", "出局", "一律不用", "不写")


def count_claimed_banned(text: str, word: str) -> int:
    """带禁词、且该行没有任何否定语的行数（= 真的把它当宣称说了）。"""
    n = 0
    for line in text.splitlines():
        if word in line and not any(d in line for d in BANNED_DISCLAIM):
            n += 1
    return n


def build_corpus() -> tuple[set[str], set[str]]:
    """(代码行集, 文档/日志行集)，都按 strip 后的整行存。

    终端输出、pytest 结果、报表数字在 DEVLOG/CHANGELOG/设计文档里也有落点，
    所以两处都收；只命中文档集的行单独计数，用来看「代码里没有、日志里才有」。
    """
    code: set[str] = set()
    docs: set[str] = set()
    for top in CODE_TOPS:
        base = ROOT / top
        if not base.is_dir():
            continue
        for p in base.rglob("*"):
            if p.is_file() and p.suffix in CODE_SUFFIXES:
                code.update(c.strip() for c in read_lines(p) if c.strip())
    doc_files: list[Path] = []
    for base in DOC_DIRS:
        if base.is_dir():
            doc_files.extend(sorted(base.rglob("*.md")))
    for name in ("DEVLOG.md", "CHANGELOG.md", "README.md"):
        p = ROOT / name
        if p.is_file():
            doc_files.append(p)
    for p in doc_files:
        try:
            docs.update(c.strip() for c in read_lines(p) if c.strip())
        except OSError:
            continue
    return code, docs


def fence_lines(md: Path) -> list[tuple[str, str]]:
    """围栏块内的每一行，附该块的围栏语言（```python / ``` / ```sql …）。"""
    out: list[tuple[str, str]] = []
    inb = False
    lang = ""
    for line in read_lines(md):
        if FENCE.match(line):
            inb = not inb
            lang = line.strip().lstrip("`").strip().lower() if inb else ""
            continue
        if inb:
            out.append((lang, line))
    return out


def interesting(line: str) -> bool:
    return len(line) >= 12 and not NOISE.match(line)


def audit_verbatim(md: Path, code: set[str], docs: set[str]) -> tuple[int, int, list[str], int]:
    """返回 (核对行数, 仅文档/日志命中的行数, 两头都找不到的行, 其中 python 块的对不上行数)。"""
    checked = doc_only = miss_py = 0
    miss: list[str] = []
    for lang, line in fence_lines(md):
        if not interesting(line):
            continue
        checked += 1
        s = line.strip()
        if s in code:
            continue
        if s in docs:
            doc_only += 1
            continue
        miss.append(line)
        if lang.startswith(("python", "py")):
            miss_py += 1
    return checked, doc_only, miss, miss_py


# 「这段不是仓库真码」的合法自证标记：块前 10 行内或块内出现，即算已标注
TEACHING_MARKS = (
    "非真实代码", "教学示例", "反例", "伪码", "示意", "记忆锚点", "Java 直觉",
    "手写空位", "你要填", "NotImplementedError", "样例", "示范", "不存在的",
    "想象", "假代码", "改编", "简化", "为了讲", "讲原理", "骨架", "伪", "改写",
    "示例", "口述", "类比", "比喻", "错误写法", "错在", "故意", "对策", "该怎么做",
)


def interesting(line: str) -> bool:
    return len(line) >= 12 and not NOISE.match(line)


def unmarked_python_misses(md: Path, code: set[str], docs: set[str]) -> list[tuple[int, str]]:
    """危险清单：python 围栏里在源码与日志/设计文档里都找不到、且该块没有「不是真码」标注的行。

    设计文档（`../docs/py-refactor/*.md`）里抄着的断言级规格、错误码表这类，手记写
    「出处三（逐字）」引的是**文档**而不是 .py，所以文档集也算有出处；两头都没有才算危险。
    返回 (md 行号, 行内容)——这一份得被人逐条看过并给结论。
    """
    raw = read_lines(md)
    out: list[tuple[int, str]] = []
    inb = False
    lang = ""
    start = 0
    for i, line in enumerate(raw, start=1):
        if not FENCE.match(line):
            continue
        if not inb:
            inb = True
            lang = line.strip().lstrip("`").strip().lower()
            start = i
            continue
        inb = False
        block = raw[start:i - 1]
        ctx = " ".join(raw[max(0, start - 10):start - 1]) + " ".join(block)
        if any(m in ctx for m in TEACHING_MARKS) or not lang.startswith(("python", "py")):
            continue
        for j, bl in enumerate(block, start=start + 1):
            if interesting(bl) and bl.strip() not in code and bl.strip() not in docs:
                out.append((j, bl))
    return out


def unmarked_python_misses(md: Path, code: set[str]) -> list[tuple[int, str]]:
    """危险清单：python 围栏里对不上源码、且该块没有任何「不是真码」标注的行。

    返回 (md 行号, 行内容)。这是要去逐条核对的部分——可能是编造，也可能只是
    缩进/续行的差异，但无论如何它得被人看过一遍并给出结论。
    """
    raw = read_lines(md)
    out: list[tuple[int, str]] = []
    inb = False
    lang = ""
    start = 0
    for i, line in enumerate(raw, start=1):
        if not FENCE.match(line):
            continue
        if not inb:
            inb = True
            lang = line.strip().lstrip("`").strip().lower()
            start = i
            continue
        inb = False
        block = raw[start:i - 1]
        ctx = " ".join(raw[max(0, start - 10):start - 1]) + " ".join(block)
        if any(m in ctx for m in TEACHING_MARKS) or not lang.startswith(("python", "py")):
            continue
        for j, bl in enumerate(block, start=start + 1):
            if interesting(bl) and bl.strip() not in code:
                out.append((j, bl))
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", type=int, default=6, help="每文件最多打印几条危险行")
    ap.add_argument("--only", default="", help="只审计路径含该串的文件，如 域07")
    args = ap.parse_args()

    code, docs = build_corpus()

    ddir = ROOT / "_audit" / "danger"
    if args.only == "" and ddir.is_dir():
        for old in ddir.glob("*.txt"):
            old.unlink()      # 只有全量跑才清旧清单；带 --only 的局部跑不许删别人的清单

    files = sorted(p for p in HANDBOOK.rglob("*.md") if args.only in str(p.relative_to(ROOT)))
    lines: list[str] = []
    tally: Counter[str] = Counter()
    per_domain: Counter[str] = Counter()

    for md in files:
        rel = md.relative_to(ROOT)
        text = md.read_text(encoding="utf-8", errors="replace")
        size = md.stat().st_size

        flags: list[str] = []
        if size < SIZE_MIN and not rel.name.startswith(("00-", "99-")):
            flags.append(f"SMALL({size})")
        sent = [s for s in SENTINELS if s in text]
        if sent:
            flags.append("SENTINEL(" + ",".join(sent) + ")")
        missing_tail = [t for t in TAIL_SECTIONS if t not in text]
        if missing_tail:
            flags.append("NO_TAIL(" + ",".join(missing_tail) + ")")
        for w in BANNED:
            c = count_claimed_banned(text, w)
            if c:
                flags.append(f"BANNED:{w}x{c}")
        for p in PERSONAL:
            c = text.count(p)
            if c:
                flags.append(f"PATH:{p}x{c}")
        refs = sorted({m.group(0) for m in LINE_REF.finditer(text)})
        if refs:
            flags.append(f"LINEREF({len(refs)})")
        bare = len(BARE_DOCS.findall(text))
        if bare:
            flags.append(f"BARE_DOCS x{bare}")

        checked, doc_only, miss, miss_py = audit_verbatim(md, code, docs)
        danger = unmarked_python_misses(md, code)
        if miss:
            flags.append(f"MISS x{len(miss)}/{checked} (py {miss_py})")
        if danger:
            flags.append(f"DANGER x{len(danger)}")

        tally["files"] += 1
        if flags:
            tally["flagged"] += 1
        dom = rel.parts[1] if len(rel.parts) > 2 else "顶层"
        per_domain[dom] += len(danger)
        head = (f"{rel} | {size} B | 命中 {checked - len(miss) - doc_only}/{checked}"
                f" | 仅文档 {doc_only} | 危险行 {len(danger)} | 待补 {text.count('【待补')}")
        lines.append(f"{head}\n    " + ("; ".join(flags) if flags else "OK"))
        for ln, bl in danger[: args.sample]:
            lines.append(f"      L{ln}| {bl[:150]}")
        if danger:
            ddir = ROOT / "_audit" / "danger"
            ddir.mkdir(exist_ok=True)
            (ddir / (str(rel).replace("\\", "__").replace("/", "__") + ".txt")).write_text(
                "\n".join(f"L{ln}| {bl}" for ln, bl in danger) + "\n", encoding="utf-8")

    six = ("①全部代码完整详细讲解.md", "②七层讲解.md", "③真实开发.md",
           "④存储与SQL.md", "⑤性能与成本.md", "⑥一致性与正确性.md")
    absent = []
    for d in sorted(p for p in HANDBOOK.iterdir() if p.is_dir() and p.name.startswith("域")):
        for name in six:
            if not (d / name).is_file():
                absent.append(f"{d.name}/{name}")
    if absent:
        lines.append("== 缺文件（该有没有）")
        lines.extend("    ABSENT " + a for a in absent)

    lines.append("== 每域危险行总数（0 = 本域贴的 python 要么在源码里整行找得到，要么已标注为教学块）")
    for dom in sorted(per_domain):
        lines.append(f"    {dom}: DANGER={per_domain[dom]}")

    report = ROOT / "_audit" / "handbook_audit_report.txt"
    report.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[-(len(per_domain) + 12):]))
    print(f"\n== files={tally['files']} flagged={tally['flagged']} absent={len(absent)} -> {report}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""语料清点（阶段 1 第一步）。

为什么先清点再动手：分块参数、评测题量、recall@k 的分母全都由「语料长什么样」决定。
不清点就写 chunker，等于拿默认参数赌一批自己都没看过数量的文件。

这条脚本只读不写语料，产出一份带真实数字的报告：
`eval_data/results/corpus_inventory.md`。

口径说明（都写进报告，别让读的人猜）：
- 「自有写作」的判据 = 中文字符占比 + 目录归属，不靠扩展名猜。
- 第三方仓库（hyperframes / remotion / Toonflow / course-miniapp 等）整体排除：
  那些 README 不是他写的，进主集会让「私有文档知识库」这个说法失效。
- `kb-tool/docs`、`docs/` 里是本项目自己的设计文档，允许统计但**不进主集**
  （出题人=答题人，指标虚高，见 03 手册阶段 1 的坑）。
- **真实路径不进源码也不进报告**：根目录从 `data/corpus_plan.json`（gitignore）读，
  报告里只写 `tier/label/相对路径`。第一版把这些绝对路径硬编码在脚本里，
  等于把他机器上的目录结构（含用户名和 APPDATA 下的私人库）提交进仓库。
"""

from __future__ import annotations

import argparse
import re
import statistics
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from know_rag.ingest.plan import load_plan
from know_rag.logging import ensure_utf8_stdout

ensure_utf8_stdout()

# 候选根目录来自语料计划，不写死在本文件里。
# 计划里存的是实测确认存在、且内容「他写的」目录：
# `%APPDATA%\KnowledgeBase\个人知识库` 才是 Know 桌面端真正在索引的库目录
# （`knowledge.db` 的 document 表 31 行，rel_path 为扁平 md 名）；
# 同级 `_backup\` 有 71 篇但是历史副本，`E2E端到端临时库\` 是 0 篇的空壳，都不进候选。
PLAN_PATH = Path("data/corpus_plan.json")

SKIP_DIR_NAMES = {
    "node_modules", ".venv", ".git", "dist", "dist-pack", "build", "__pycache__",
    ".archive-legacy", "nm_probe_dst", "backup", "backups", "trash", "registry",
    "packages", "skills", "releases", ".claude", ".agents",
}
SKIP_PATH_SUBSTR = (
    "hyperframes", "remotion", "toonflow", "course-miniapp", "site-packages",
    "knowledge/course",
)
SUPPORTED_EXT = {".md", ".txt"}
CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
HEADING_RE = re.compile(r"^#{1,6}\s", re.MULTILINE)


@dataclass(frozen=True)
class FileStat:
    rel: str
    root: str
    ext: str
    chars: int
    cjk_ratio: float
    headings: int
    title: str


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        # 本机历史文件里有 GBK 存的 txt，按 utf-8 读会炸；这里退一步按 gbk 再试。
        try:
            return path.read_text(encoding="gbk")
        except UnicodeDecodeError:
            return path.read_text(encoding="utf-8", errors="replace")


def first_title(text: str) -> str:
    for line in text.splitlines():
        s = line.strip().lstrip("#").strip()
        if len(s) >= 4:
            return s[:60]
    return "(无标题行)"


def scan(path: Path, root: Path, root_name: str) -> FileStat | None:
    if path.name.startswith(".") or path.suffix.lower() not in SUPPORTED_EXT:
        return None
    text = read_text(path)
    chars = len(text)
    if chars == 0:
        return None
    cjk = len(CJK_RE.findall(text))
    return FileStat(
        # 报告里只出现 `来源目录名/相对路径`，不出现绝对路径——见模块 docstring 第 4 条
        rel=f"{root_name}/{path.relative_to(root)}".replace("\\", "/"),
        root=root_name,
        ext=path.suffix.lower(),
        chars=chars,
        cjk_ratio=cjk / chars,
        headings=len(HEADING_RE.findall(text)),
        title=first_title(text),
    )


def walk(root_name: str, root_dir: Path) -> list[FileStat]:
    out: list[FileStat] = []
    for path in root_dir.rglob("*"):
        if any(part in SKIP_DIR_NAMES for part in path.parts):
            continue
        if any(s in str(path).lower() for s in SKIP_PATH_SUBSTR):
            continue
        if not path.is_file():
            continue
        stat = scan(path, root_dir, root_name)
        if stat is not None:
            out.append(stat)
    return out


def render(stats: list[FileStat], min_chars: int) -> str:
    lines: list[str] = ["# 语料清点报告（阶段 1）", ""]
    lines.append(f"- 扫到候选文件：{len(stats)}")
    kept = [s for s in stats if s.chars >= min_chars]
    lines.append(f"- 达到门槛（≥{min_chars} 字）：{len(kept)}")
    lines.append("")
    lines.append("## 按来源目录")
    lines.append("")
    lines.append("| 来源 | 篇数 | 达门槛 | 总字数 | 中位字数 | 平均中文占比 | 平均标题数 |")
    lines.append("|---|---|---|---|---|---|---|")
    by_root: dict[str, list[FileStat]] = {}
    for s in stats:
        by_root.setdefault(s.root, []).append(s)
    for root, items in sorted(by_root.items(), key=lambda kv: -sum(x.chars for x in kv[1])):
        ok = [x for x in items if x.chars >= min_chars]
        chars_list = [x.chars for x in ok] or [0]
        lines.append(
            "| {} | {} | {} | {} | {} | {:.2f} | {:.1f} |".format(
                root,
                len(items),
                len(ok),
                sum(x.chars for x in items),
                int(statistics.median(chars_list)),
                sum(x.cjk_ratio for x in items) / len(items),
                sum(x.headings for x in items) / len(items),
            )
        )
    lines.append("")
    lines.append("## 中文占比分布（判「是不是他写的中文材料」的第一道筛）")
    lines.append("")
    buckets: Counter[str] = Counter()
    for s in stats:
        buckets[f"{int(s.cjk_ratio * 10) / 10:.1f}"] += 1
    for key in sorted(buckets, key=float):
        lines.append(f"- cjk_ratio={key}: {buckets[key]} 篇")
    lines.append("")
    lines.append(f"## 达门槛里最大的 20 篇（>3 万字的多为账本，分块参数要按它们校）")
    lines.append("")
    for s in sorted(kept, key=lambda x: -x.chars)[:20]:
        lines.append(f"- {s.chars:>8} 字 cjk={s.cjk_ratio:.2f} 标题{s.headings:>3} 个  {s.title}")
        lines.append(f"         {s.rel}")
    lines.append("")
    exts = Counter(s.ext for s in stats)
    lines.append("## 扩展名分布")
    lines.append("")
    for ext, n in exts.most_common():
        lines.append(f"- {ext}: {n}")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser(description="清点语料计划指向的目录，产出带真实数字的报告")
    ap.add_argument("--plan", type=Path, default=PLAN_PATH,
                    help="语料计划路径（默认 data/corpus_plan.json，本机文件、不入库）")
    ap.add_argument("--min-chars", type=int, default=2000, help="计入主集的最低字数")
    ap.add_argument("--out", type=Path, default=Path("eval_data/results/corpus_inventory.md"))
    args = ap.parse_args()

    plan_path: Path = args.plan
    if not plan_path.exists():
        # 这里不能「找不到就用自己的默认目录」：那是拿别人的机器赌一遍。
        print(f"读不到语料计划：{plan_path}")
        print("处置：把 eval_data/corpus_plan.example.json 复制成 data/corpus_plan.json，")
        print("      把每个 roots[].path 换成自己机器上的真实目录，再重跑这条命令。")
        return 1

    _, _, _, roots = load_plan(plan_path)
    stats: list[FileStat] = []
    for root in roots:
        name = f"{root.tier}/{root.label}"
        if not root.path.exists():
            # 只打印计划里的名字，不打印路径——脚本的标准输出也可能被贴进 issue。
            print(f"跳过（目录不存在）：{name}")
            continue
        found = walk(name, root.path)
        print(f"{name}: {len(found)} 篇")
        stats.extend(found)

    out_path: Path = args.out
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(render(stats, int(args.min_chars)), encoding="utf-8")
    print(f"\n报告已写入 {out_path.resolve()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

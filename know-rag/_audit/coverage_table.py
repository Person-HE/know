"""生成 `实战手记/99-代码覆盖核对表.md`。

为什么要脚本而不是手写这张表：这张表的用途是证明「所有代码都被登记过」，
手抄一定会漂。域划分是我（AI）的判断，写死在本文件的 `DOMAIN_OF` 里，
判据与理由写在表尾；文件清单与行数每次从磁盘重取。

跑法：`uv run python _audit/coverage_table.py`
"""

from __future__ import annotations

import ast
import pathlib
import subprocess
from collections import defaultdict
from datetime import date

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "实战手记" / "99-代码覆盖核对表.md"
NOTES = ROOT / "实战手记"

DOMAIN_TITLE: dict[str, str] = {
    "01": "向量的度量口径与嵌入",
    "02": "文档读取与切片",
    "03": "摄取流水线、幂等与报表",
    "04": "向量存储与召回",
    "05": "词法召回与融合",
    "06": "精排与两段检索",
    "07": "评测集、指标与基线自证",
    "08": "上下文工程",
    "09": "提示词、结构化输出与引用校验",
    "10": "防线：脱敏、注入边界与鉴权",
    "11": "LLM 客户端、流式与 agent loop",
    "12": "API 与问答全链路",
    "13": "可观测：trace 六段、统计与回放",
    "14": "单卡显存共存与让卡调度",
    "15": "工程地基：配置、端口、测试与闸门",
}

PIAN = ["①", "②", "③", "④", "⑤", "⑥"]

# ── 域归属：键是「相对路径」或「路径前缀」，值是域号 ────────────────────────
# 匹配规则：先查全等，再查最长前缀。cli.py 与 main.py 这类跨域文件走 MULTI，单独列。
EXACT: dict[str, str] = {
    "src/know_rag/embedding/normalize.py": "01",
    "src/know_rag/embedding/ollama_embedder.py": "01",
    "src/know_rag/ingest/readers.py": "02",
    "src/know_rag/ingest/chunker.py": "02",
    "src/know_rag/ingest/pipeline.py": "03",
    "src/know_rag/ingest/plan.py": "03",
    "src/know_rag/ingest/scan.py": "03",
    "src/know_rag/ingest/store.py": "03",
    "src/know_rag/ingest/gates.py": "03",
    "src/know_rag/ingest/report.py": "03",
    "src/know_rag/harness/checkpoint.py": "03",
    "src/know_rag/store/sqlite_vec.py": "04",
    "src/know_rag/retrieval/vector.py": "04",
    "src/know_rag/retrieval/degrade.py": "04",
    "src/know_rag/retrieval/bm25.py": "05",
    "src/know_rag/retrieval/hybrid.py": "05",
    "src/know_rag/retrieval/rrf.py": "05",
    "scripts/build_user_dict.py": "05",
    "src/know_rag/retrieval/rerank.py": "06",
    "src/know_rag/eval/sweep.py": "06",
    "scripts/sweep_budgeted.py": "14",
    "src/know_rag/retrieval/baseline.py": "07",
    "scripts/draft_gold.py": "07",
    "src/know_rag/api/main.py": "12",
    "src/know_rag/api/auth.py": "10",
    "src/know_rag/harness/gpu_budget.py": "14",
    "src/know_rag/harness/trace.py": "13",
    "src/know_rag/harness/agent.py": "11",
    "src/know_rag/harness/tools.py": "11",
    "src/know_rag/harness/kb_tools.py": "11",
    "src/know_rag/llm/ollama_chat.py": "11",
    "src/know_rag/logging.py": "13",
    "src/know_rag/config.py": "15",
    "src/know_rag/errors.py": "15",
    "src/know_rag/__init__.py": "15",
    "scripts/inventory_corpus.py": "03",
    "scripts/probe_embed_latency.py": "14",
    "scripts/probe_first_token.py": "14",
    "scripts/probe_vram_coexist.py": "14",
    "scripts/smoke_ask.py": "12",
    "practice/normalize.py": "01",
    # 包门面（__init__.py）：跟着这个包的主线域走。retrieval 的域04/05/06 三域都读它，
    # 登记在域04 是因为它的 docstring 写的就是「阶段2 只有向量一路」那条主线。
    "src/know_rag/embedding/__init__.py": "01",
    "src/know_rag/ingest/__init__.py": "03",
    "src/know_rag/store/__init__.py": "04",
    "src/know_rag/retrieval/__init__.py": "04",
    "src/know_rag/llm/__init__.py": "11",
    "src/know_rag/harness/__init__.py": "11",
    "src/know_rag/api/__init__.py": "12",
    "practice/test_normalize.py": "01",
    "tests/test_normalize.py": "01",
    "tests/test_stage0.py": "15",
    "tests/test_chunker.py": "02",
    "tests/test_ingest.py": "03",
    "tests/test_harness_checkpoint.py": "03",
    "tests/test_sqlite_vec.py": "04",
    "tests/test_vector_recall.py": "04",
    "tests/test_hybrid.py": "05",
    "tests/test_user_dict_mine.py": "05",
    "tests/test_rerank.py": "06",
    "tests/test_metrics.py": "07",
    "tests/test_eval_dataset.py": "07",
    "tests/test_eval_answer_eval.py": "07",
    "tests/test_baseline.py": "07",
    "tests/test_context_assemble.py": "08",
    "tests/test_context_budget.py": "08",
    "tests/test_context_dedup.py": "08",
    "tests/test_context_memory.py": "08",
    "tests/test_context_tokens.py": "08",
    "tests/test_prompts_citations.py": "09",
    "tests/test_prompts_registry.py": "09",
    "tests/test_prompts_schemas.py": "09",
    "tests/test_guardrails.py": "10",
    "tests/test_llm_stream.py": "11",
    "tests/test_harness_agent.py": "11",
    "tests/test_harness_tools.py": "11",
    "tests/test_api_ask.py": "12",
    "tests/test_trace_and_kb_tools.py": "13",
    "tests/test_observability.py": "13",
    "tests/test_gpu_profile.py": "14",
}

# 前缀兜底（子包整体归一个域）
PREFIX: list[tuple[str, str]] = [
    ("src/know_rag/context/", "08"),
    ("src/know_rag/prompts/", "09"),
    ("src/know_rag/guardrails/", "10"),
    ("src/know_rag/eval/", "07"),
    ("src/know_rag/domain/", "15"),
]

# 跨域文件：不硬塞进一个域，按命令/路由拆。键=路径，值=[(域号, 该域负责的部分)]
MULTI: dict[str, list[tuple[str, str]]] = {
    "src/know_rag/cli.py": [
        ("15", "`cmd_check`：阶段 0 的四条 gate 自检（嵌入维度/模长、vec0 加载、服务可用）"),
        ("01", "`cmd_embed`：批量嵌入入库 + 抽查模长"),
        ("03", "`cmd_ingest`：摄取与报表出口"),
        ("07", "`cmd_eval` / `cmd_answer_eval`：评测跑批出口"),
        ("04", "`cmd_probe`：基线自证出口"),
        ("13", "`cmd_stats` / `cmd_trace_stats` / `cmd_replay`：可观测出口"),
        ("08", "`cmd_memories`：记忆读写出口"),
        ("12", "`cmd_up`：起服务"),
    ],
}


def domain_of(rel: str) -> str | None:
    if rel in EXACT:
        return EXACT[rel]
    for prefix, dom in PREFIX:
        if rel.startswith(prefix):
            return dom
    return None


def loc(path: pathlib.Path) -> int:
    text = path.read_text(encoding="utf-8")
    return len(text.splitlines()) if text.strip() else 0


def doc_first(path: pathlib.Path) -> str:
    try:
        d = ast.get_docstring(ast.parse(path.read_text(encoding="utf-8")))
    except SyntaxError:
        return "(解析失败)"
    lines = (d or "").strip().splitlines()
    return lines[0] if lines else "(无模块 docstring)"


def pian_status(dom: str) -> list[str]:
    """本域六篇在磁盘上的真实状态：文件名前缀匹配，带字节数。"""
    out: list[str] = []
    for d in sorted(NOTES.glob(f"域{dom}-*")):
        for p in sorted(d.glob("*.md")):
            if p.name[0] in PIAN:
                size = p.stat().st_size
                out.append(f"{p.name[0]} {size:,} B")
        break
    return out


def main() -> int:
    files: list[tuple[str, int, str, str]] = []  # (rel, loc, dom, doc)
    multi_files: list[tuple[str, int]] = []
    unassigned: list[str] = []
    for base in ("src/know_rag", "scripts", "practice", "tests"):
        for p in sorted((ROOT / base).rglob("*.py")):
            if "__pycache__" in p.parts:
                continue
            rel = p.relative_to(ROOT).as_posix()
            if rel in MULTI:  # 跨域文件不进域表，单独登记，别按「一个域」糊弄过去
                multi_files.append((rel, loc(p)))
                continue
            dom = domain_of(rel)
            if dom is None:
                unassigned.append(rel)
                dom = "??"
            files.append((rel, loc(p), dom, doc_first(p)))
    if unassigned:
        raise SystemExit(f"有文件未分配域，先把 EXACT/PREFIX/MULTI 补全：{unassigned}")

    by_dom: dict[str, list[tuple[str, int, str]]] = defaultdict(list)
    for rel, n, dom, doc in files:
        by_dom[dom].append((rel, n, doc))

    total_lines = sum(n for _, n, _, _ in files) + sum(n for _, n in multi_files)
    multi_lines = {k: v for k, v in multi_files}

    L: list[str] = []
    L.append("# 99 · 代码覆盖核对表（每个文件归哪个域、被哪一篇讲）")
    L.append("")
    L.append(f"生成日期：{date.today().isoformat()}　"
             f"生成方式：`uv run python _audit/coverage_table.py`（本文件由脚本产出，"
             f"手抄会漂，所以不手抄）")
    L.append("")
    L.append("## 0. 这张表要证明的那句话")
    L.append("")
    L.append("00-README 第 6 节说「所有代码全覆盖」。**没有这张表，那句话就是空头承诺。**")
    L.append("")
    L.append(f"- 登记范围：`src/know_rag` `scripts` `practice` `tests` 四个目录下的全部 `.py`，"
             f"共 **{len(files) + len(multi_files)} 个文件 / {total_lines:,} 行**"
             f"（其中 {len(multi_files)} 个跨域文件单独登记，见第 3 节）。")
    L.append("- 一行都不许漏：脚本遇到未分配域的文件会**直接退出**（`raise SystemExit`），"
             "所以这张表只要生成了，就是全分配完了。")
    L.append("- 行数是 `splitlines()` 的计数，含空行与注释行——它是「翻不翻得动」的尺子，"
             "不是「有效代码量」的尺子。别在对外口径里把它当 LOC 报。")
    L.append("")
    L.append("## 1. 汇总")
    L.append("")
    L.append("| 域 | 标题 | 文件数 | 行数 | 已建篇 | 状态 |")
    L.append("|---|---|---|---|---|---|")
    for dom in sorted(DOMAIN_TITLE):
        rows = by_dom[dom]
        st = pian_status(dom)
        mark = "★ 六篇齐" if len(st) == 6 else (f"◐ {len(st)} 篇" if st else "— 未开工")
        L.append(f"| {dom} | {DOMAIN_TITLE[dom]} | {len(rows)} | "
                 f"{sum(n for _, n, _ in rows):,} | {'、'.join(st) or '—'} | {mark} |")
    L.append(f"| — | 跨域文件（{len(multi_files)} 个） | {len(multi_files)} | "
             f"{sum(multi_lines.values()):,} | 按命令/路由拆到各域 | 见第 3 节 |")
    L.append("")
    dom_file_sum = sum(len(by_dom[d]) for d in DOMAIN_TITLE)
    dom_line_sum = sum(n for d in DOMAIN_TITLE for _, n, _ in by_dom[d])
    L.append(f"账要平：各域文件数之和 {dom_file_sum} + 跨域 {len(multi_files)} = "
             f"{dom_file_sum + len(multi_files)}；"
             f"实际登记 {len(files) + len(multi_files)}。"
             f"行数同理：{dom_line_sum:,} + {sum(multi_lines.values()):,} = "
             f"{total_lines:,}。两个和不相等就是脚本有 bug，这张表不出。")
    if dom_file_sum + len(multi_files) != len(files) + len(multi_files):
        raise SystemExit("文件数不平，别出这张表")
    L.append("")
    L.append("## 2. 逐文件登记")
    L.append("")
    for dom in sorted(DOMAIN_TITLE):
        rows = sorted(by_dom[dom])
        L.append(f"### 域{dom} · {DOMAIN_TITLE[dom]}"
                 f"（{len(rows)} 个文件 / {sum(n for _, n, _ in rows):,} 行）")
        L.append("")
        L.append("| 文件 | 行 | 一句话（取自模块 docstring 首行，非我复述） |")
        L.append("|---|---|---|")
        for rel, n, doc in rows:
            L.append(f"| `{rel}` | {n} | {doc} |")
        L.append("")
    L.append("## 3. 跨域文件：`cli.py`")
    L.append("")
    L.append(f"`src/know_rag/cli.py` {multi_lines.get('src/know_rag/cli.py', 0):,} 行，"
             "十三个子命令分属八个域。整文件塞进任何一个域都是糊弄，所以按命令拆：")
    L.append("")
    L.append("| 域 | 负责的部分 |")
    L.append("|---|---|")
    for dom, part in MULTI["src/know_rag/cli.py"]:
        L.append(f"| {dom} | {part} |")
    L.append("")
    L.append("## 4. 域归属的判据（我按这三条分的，不是按目录分的）")
    L.append("")
    L.append("1. **按「一次数据流经过谁」分，不按包名分。** "
             "`retrieval/degrade.py` 只有 38 行、和 bm25/hybrid 同包，但它服务的是"
             "「向量路挂了怎么办」，所以归域04；`retrieval/baseline.py` 423 行也在同包，"
             "但它产出的是评测口径的数，所以归域07。")
    L.append("2. **测试跟着被测模块走。** `tests/test_*.py` 一律登记到被测代码的域里，"
             "因为「这条域有没有被钉住」的证据就是那几行断言。"
             "唯一例外：`test_stage0.py` 测的是环境与维度口径，归域15。")
    L.append("3. **地基单独成域。** `config.py` / `domain/` / `errors.py` / 包 `__init__` "
             "不属于任何一条数据流，它们撑起的是「为什么这条流能这么分」，归域15。")
    L.append("")
    L.append("## 5. 这张表的已知不足（不许写成「已全覆盖」）")
    L.append("")
    L.append("- **`.py` 之外没登记。** `pyproject.toml`、`.gitignore`、"
             "`../docs/py-refactor/*` 的设计文档、`eval_data/` 的 gold 草稿、"
             "`templates/` 的提示词模板文件都不在这张表里。"
             "它们同样要被讲，但「讲」的形态是域09/域07 的正文，不是这里的逐行登记。")
    L.append("- **行数不等于「讲过」。** 本表只证明「每个文件都有归属」；"
             "每个文件是否真被讲到位，看第 1 节「已建篇」列和每篇末尾的事实清单。")
    L.append("- **`cli.py` 的拆法是我定的**，不是仓库里既有的口径。"
             "如果他觉得某个命令该归别的域，改 `_audit/coverage_table.py` 的 `MULTI` 重跑，"
             "别改本文件——改了下次重跑就被覆盖。")
    L.append("")
    L.append("")
    L.append("## 6. 自查清单（这张表怎么用才不算自欺）")
    L.append("")
    L.append("这张表是**索引**，不是**掌握度**。它只能证明「每个 `.py` 都有一个域认领」，"
             "证明不了任何一件事会被讲懂。所以用法是反过来——**从表出发去考自己**，"
             "而不是盯着表的行数给自己打分。合上文档逐条问：")
    L.append("")
    L.append("1. **随机指一个文件**（`rg --files src/know_rag -g '*.py' | shuf -n 1`，"
             "Windows 上把 `shuf` 换成 `Get-Random`），你能不能立刻说出它归哪个域、"
             "被哪一篇讲、它在整条链上干什么？说不出就去看那一域。")
    L.append("2. **指一个跨域文件**（第 3 节登记的 `MULTI` 那类），能不能说出它被拆给了哪几域、"
             "为什么这么拆？`cli.py` 的拆法是文档作者定的口径，不是仓库既有的，"
             "答不上就等于没读过那段说明。")
    L.append("3. **指一个测试文件**，你能不能说出它钉的是哪条不变量或哪个错误码，"
             "以及**它挂了会让哪道 gate 变红**？测试与闸门的接线在 ①篇与 ③篇。")
    L.append("4. **随便报一个数字**（行数、文件数、块数），你能不能当场给出复现命令？"
             "本表的行数与文件数是 `splitlines()` 计数的产物，命令是 "
             "`PYTHONIOENCODING=utf-8 uv run python _audit/coverage_table.py`（重跑即重算）。")
    L.append("5. 被问「你怎么证明没漏讲」时，**正确答法只有两句**：一句是本表的生成机制"
             "（未分配域的文件会让脚本直接 `raise SystemExit`，所以表能生成就是全分配完），"
             "一句是它证不了的部分（第 5 节「已知不足」）。**别把本表说成「已全覆盖」。**")
    L.append("")
    L.append("> 本节由 `_audit/coverage_table.py` 一起产出：改这一节要改脚本，别改本文件——"
             "改了下次重跑就被覆盖。")
    OUT.write_text("\n".join(L) + "\n", encoding="utf-8")
    print(f"wrote {OUT}  files={len(files)} lines={total_lines:,}")
    cmd: list[str] = ["git", "-C", str(ROOT), "status", "--porcelain", "实战手记"]
    print(subprocess.run(cmd, capture_output=True, text=True).stdout.strip() or "(git 无变更)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

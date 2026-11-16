"""从语料挖领域高频词，生成 jieba user dict（阶段 4）。

03 手册的预警被实测验证：不加词典，「向量库」切成「向量」+「库」、「多智能体」
切成三个单字词，BM25 直接哑火。但词典里的词**必须人工过目**——自动挖掘会
挖出普通词组甚至怪串，这份脚本只出「候选」。

挖掘口径（保守，宁少勿滥）：
- 候选 = 文内相邻 2~4 字组合，跨文档出现 ≥ min_docs 次；
- 两端不许是标点/空白（挖词不是挖半句话）；
- 分数 = 出现次数 × 长度权重（长词更可能是真术语）；
- 已被 jieba 默认词表整词收录的不重复加（load_userdict 加了也无害，但文件干净）。

产物：data/user_dict.txt（在 gitignore 的 data/ 下——词典内容来自他的语料，
和 gold 同一条隐私线）。

用法：uv run python scripts/build_user_dict.py --min-docs 8 --top 400
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from know_rag.config import get_settings  # noqa: E402
from know_rag.ingest import store as know_store  # noqa: E402

_NGRAM = re.compile(r"[\u4e00-\u9fff]{2,8}")
_EDGES = re.compile(r"^[\u4e00-\u9fff]+$")
_ASCII = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.\-]{3,}")

# 虚字/口语字：包含它们的串几乎必是碎片（「的数据」「们四个」），不许进词典
_STOP_CHARS = set(
    "的了是在与和或及们个你我不他她它们这那有把被为对从就也都还又再很着过吧吗呢啊呀把"
)


def _clean_gram(g: str) -> bool:
    return not (set(g) & _STOP_CHARS)


def mine(corpus: list[str], *, min_docs: int, top: int) -> list[str]:
    """跨文档挖 2~4 字中文候选。corpus 是逐块文本。

    只留 jieba 默认词表**切不对**的词（lcut 出来不是整词）——user dict 的职责
    是补漏，不是重排已经认得的词。第一版加了「总频次 ≥ 文档频次×2」的过滤，
    结果 0 候选：每篇只出现一两次的真术语全被杀——那个条件错了，删。
    """
    import jieba

    doc_freq: Counter[str] = Counter()
    edge_freq: Counter[str] = Counter()
    for text in corpus:
        seen_in_doc: set[str] = set()
        edge_in_doc: set[str] = set()
        for span in _NGRAM.findall(text):
            for n in (2, 3, 4):
                for i in range(len(span) - n + 1):
                    seen_in_doc.add(span[i : i + n])
                # 句读边缘（span 首尾）的独立出现：真术语常整词出现在子句边界，
                # 跨句碎片（「了一」「们四个今」）几乎不会
                if len(span) >= 2 and len(span) >= n:
                    edge_in_doc.add(span[:n])
                    edge_in_doc.add(span[-n:])
        doc_freq.update(seen_in_doc)
        edge_freq.update(edge_in_doc)

    candidates = [
        g
        for g, d in doc_freq.items()
        if d >= min_docs and _EDGES.match(g) and edge_freq[g] >= 2 and _clean_gram(g)
    ]
    # 排序按 文档频次×长度：越跨文档、越长的串越可能是真术语
    ranked = sorted(candidates, key=lambda g: (-doc_freq[g] * len(g), g))
    picked: list[str] = []
    for g in ranked:
        if len(picked) >= top:
            break
        if any(g in p for p in picked):
            continue  # 短词是已选长词的子串时不重复加
        if jieba.lcut(g) == [g]:
            continue  # jieba 本来就整词识别，不需要进词典
        picked.append(g)
    return sorted(picked)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(get_settings().know_db))
    ap.add_argument("--min-docs", type=int, default=8)
    ap.add_argument("--top", type=int, default=400)
    ap.add_argument("--out", default=str(get_settings().data_dir / "user_dict.txt"))
    args = ap.parse_args()

    know = know_store.connect(Path(args.db))
    try:
        corpus = [str(r[0]) for r in know.execute("SELECT text FROM document_chunks")]
    finally:
        know.close()
    print(f"[dict] 语料 {len(corpus)} 块，跨文档频次门槛 {args.min_docs}")
    words = mine(corpus, min_docs=args.min_docs, top=args.top)
    out = Path(args.out)
    out.write_text("\n".join(words) + "\n", encoding="utf-8")
    print(f"[dict] 写出 {len(words)} 个候选词 → {out}")
    print("[dict] 注意：候选要人工过目再定稿——自动挖掘会混进普通词组")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

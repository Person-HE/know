"""检索与生成侧的指标函数（阶段 3 参考实现，署名：AI 代写）。

**这份文件是「参考答案」**：按 03 手册阶段 3 的分工，`metrics.py` 全部归本人手写
（02 概念卡 24-28 是他的实现路线，tests/test_metrics.py 是先写好的判卷人）。
仓库里这份的作用是：让评测链路先能跑起来出基线数字，并给手写版一个逐位对齐的靶子。

口径总则，三条都不许破：

1. **无 gold 的题显式跳过（返回 nan），不许记 0**——把「没标注」当「零命中」统计，
   是评测里最常见的自欺，会把均值假性拉低。聚合层（runner.mean_or_nan）负责跳过 nan。
2. ** graded 相关性只有 nDCG 用**；recall/MRR 是二元口径。gold 里 relevance 缺省时
   （relevant_chunk_ids 有值而 relevance 没给），nDCG 按 2=直接回答 的缺省档处理。
3. 每个「看起来显然」的分支都要能被手算样例抓住：并列、未命中、空 gold 三个小样例
   在 test_metrics.py 里是逐位断言，不接受「看起来对」。
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass

# chunk_id 形如 `{文档sha256前缀}_{块序号}`（见 ingest/pipeline.py），正文里引用的书写
# 约定是 `[chunk_id]`。这个正则是有意的窄匹配：宁可漏提也不把普通十六进制串当引用。
_CID_RE = re.compile(r"\[([0-9a-f]{8,}_\d+)\]")


def recall_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    """recall@k = 前 k 个里命中的相关块 / 全部相关块。

    空 gold 返回 nan 而不是 0：nan 会在聚合层被跳过，0 会参与均值。
    retrieved 里的重复 id 用集合语义去重——命中的是「块」不是「名次」。
    """
    if not relevant:
        return float("nan")
    if k <= 0:
        return 0.0
    top = set(retrieved[:k])
    return len(top & relevant) / len(relevant)


def mrr(retrieved: list[str], relevant: set[str]) -> float:
    """MRR = mean(1 / 首个相关块的名次)。没命中记 0（这不是「无 gold」，
    是「跑过了但没找到」——两种失败必须分开统计，前者跳过后者计 0）。
    """
    if not relevant:
        return float("nan")
    for rank, cid in enumerate(retrieved, start=1):
        if cid in relevant:
            return 1.0 / rank
    return 0.0


def ndcg_at_k(retrieved: list[str], relevance: dict[str, int], k: int) -> float:
    """nDCG@k = DCG@k / 理想 DCG@k，分级相关性（2=直接回答 1=部分支撑）。

    公式：DCG@k = Σ rel_i / log2(i+1)，i 从 1 起。分母（理想 DCG）是同一批
    相关块按等级降序排好后算出的 DCG——分母用「这题可能的最好结果」，所以
    结果落在 [0,1]，可跨数据集比较。

    边界：relevance 为空（该题无分级标注）返回 nan；理想 DCG 为 0 只会发生在
    relevance 里全是 0 分时，此时按「标注本身无效」返回 nan 而不是除零。
    """
    if not relevance:
        return float("nan")
    if k <= 0:
        return 0.0

    def dcg(order: list[int]) -> float:
        return sum(rel / math.log2(i + 2) for i, rel in enumerate(order))

    got = dcg([relevance.get(cid, 0) for cid in retrieved[:k]])
    ideal = dcg(sorted(relevance.values(), reverse=True)[:k])
    if ideal <= 0.0:
        return float("nan")
    return got / ideal


def false_refusal_rate(refused: list[bool], answerable: list[bool]) -> float:
    """误拒率 = 该答却被拒 / 全部该答的题。

    输入两列等长：refused[i] 是第 i 题会不会被闸门拒，answerable[i] 是它该不该答。
    没有「该答的题」时返回 nan（不可答子集上谈误拒率没有意义，那是「该拒未拒」
    ——幻觉侧的指标，生成链路接入后在阶段 5 量）。
    """
    if len(refused) != len(answerable):
        raise ValueError("refused 与 answerable 必须等长")
    n = sum(1 for a in answerable if a)
    if n == 0:
        return float("nan")
    bad = sum(1 for r, a in zip(refused, answerable, strict=True) if r and a)
    return bad / n


def refusal_rate(refused: list[bool]) -> float:
    """拒答率 = 被拒 / 全部（含不可答题）。空列表返回 nan。"""
    if not refused:
        return float("nan")
    return sum(1 for r in refused if r) / len(refused)


@dataclass
class CitationStats:
    """忠实度的两个分量，必须分开报（卡 27 的纪律）。

    coverage：答案句子里**带了引用**的比例——一句没引用的话没法核对，先报覆盖率
    再谈支持率，否则支持率分母被悄悄偷换。
    support：带引用的句子里，引用块真能撑住该句的比例。
    """

    coverage: float
    support: float


def citation_support(
    answer: str,
    chunks_by_cid: dict[str, str],
    *,
    min_sentence_len: int = 8,
    threshold: float = 0.35,
) -> CitationStats:
    """忠实度的自动部分：答案句子有没有被它引用的块支撑（卡 27）。

    判据是字符 bigram 重合度——**弱代理**，量得出「抄了原文」，量不出
    「用词不同但事实错误」，所以口径永远写成「自动支持率 + 人工抽检」两栏，
    只报自动值等于把弱代理冒充忠实度。

    无引用的句子不混进支持率：它们计入 coverage 的分母，support 只对带引用的句子算。
    """
    sents = [s for s in _split_sentences(answer) if len(s) > min_sentence_len]
    if not sents:
        return CitationStats(coverage=0.0, support=0.0)
    cited = 0
    ok = 0
    for s in sents:
        cids = extract_cids(s)
        if not cids:
            continue
        cited += 1
        # 引用标记是元数据不是内容：算重合前剥掉，否则 cid 的字符会稀释 bigram
        clean = _CID_RE.sub(" ", s)
        if any(
            _bigram_overlap(clean, chunks_by_cid.get(c, "")) > threshold for c in cids
        ):
            ok += 1
    coverage = cited / len(sents)
    support = ok / cited if cited else 0.0
    return CitationStats(coverage=coverage, support=support)


def extract_cids(sentence: str) -> list[str]:
    """从句子里提取 `[chunk_id]` 形式的引用，按出现顺序去重。"""
    seen: list[str] = []
    for m in _CID_RE.finditer(sentence):
        cid = m.group(1)
        if cid not in seen:
            seen.append(cid)
    return seen


def _split_sentences(text: str) -> list[str]:
    """中英混排的朴素切句：。！？；!?; 与换行。不做 NLP——忠实度这层
    要的是「可复现的弱代理」，不是「尽量聪明的分句」。
    """
    parts: list[str] = []
    buf: list[str] = []
    for ch in text:
        buf.append(ch)
        if ch in "。！？；!?;\n":
            parts.append("".join(buf).strip())
            buf = []
    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)
    return [p for p in parts if p]


def _bigram_overlap(sentence: str, chunk_text: str) -> float:
    """字符 bigram 重合度 = |句子的 bigram ∩ 块的 bigram| / |句子的 bigram|。

    用字符对而不是词：中文没空格、jieba 是阶段 4 的依赖，忠实度不该被分词器绑架。
    句子 bigram 不足（单字句）返回 0.0。
    """
    s = sentence.replace("[", " ").replace("]", " ")
    if len(s) < 2:
        return 0.0
    s_grams = {s[i : i + 2] for i in range(len(s) - 1)}
    if len(chunk_text) < 2:
        return 0.0
    c_grams = {chunk_text[i : i + 2] for i in range(len(chunk_text) - 1)}
    return len(s_grams & c_grams) / len(s_grams)

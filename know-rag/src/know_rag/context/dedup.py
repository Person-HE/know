"""卡 15：近重复抑制——同一条信息不该烧三份块的 token。

病因（语料层面的，不是算法层面的）：他的笔记里同一句话常散在多篇一转手的文档里，
加上分块在段落边界产生的 overlap，向量召回会把同一信息的 2~3 个分身一起捞回，
top-8 的名额直接被占掉一半。TS 版没有任何去重，块全量进 prompt。

两条清理，顺序有讲究（先散后合）：
1. `dedup_near_duplicates`：Jaccard(字符 shingle) ≥ 阈值判近重复，输入按分数降序、
   保留先到的（=最高分），后来的丢。
2. `merge_adjacent`：同文档、offset 物理相接或重叠的块用 `Hit.extend` 并成一块——
   overlap 区只留一份。这基础设施阶段 1 就写好了（domain/types.py），TS 版
   写了字段（ChunkService.ts:56-57）却从没用到，Python 版在这张卡把它用掉。

为什么用字符 3-gram 而不是 jieba 词集：词级分词引入第二套分词口径（BM25 那边
已经有 jieba 的用户词典问题），近重复只需要「像不像」不需要「是什么词」，
字符 n-gram 无外部状态、结果可复现。3-gram 对本项目语料（千字级中文块）
区分度实测够用：同主题不同表述的 Jaccard 落在 0.3~0.6，复读/复制落在 0.9+。
"""

from __future__ import annotations

from collections.abc import Sequence

from know_rag.config import get_settings
from know_rag.domain.types import Hit

# 字符 shingle 长度。2 太糙（两字组合在中文里碰撞频繁，误合并风险高），
# 4+ 对「同句不同标点」这类近似复制过于苛刻。3 是两者间的保守点，待扫参。
SHINGLE_CHARS = 3


def shingles(text: str, size: int = SHINGLE_CHARS) -> set[str]:
    """去空白后的字符 n-gram 集合。空白差异不该影响「同一条信息」的判定。

    公开这个名字（原名 `_shingles`）是因为评测侧要用同一把尺子算「字面支撑率」
    （eval/answer_eval.py）——两处若各写一套 n-gram，「忠实度」就和「近重复」
    不再是同一个口径，两张表不能并排讲。
    """
    norm = "".join(text.split())
    if not norm:
        return set()
    if len(norm) < size:
        return {norm}
    return {norm[i : i + size] for i in range(len(norm) - size + 1)}


def containment(a: set[str], b: set[str]) -> float:
    """|a∩b| / |a|：a 的字面片段有多少能在 b 里找到。与 Jaccard 的差别就是方向性——
    「这句答案是否被这块资料覆盖」是不对称的（资料长、答案短），对称相似度会低估。
    a 为空返回 0.0：没内容的句子不算被支撑。"""
    if not a:
        return 0.0
    return len(a & b) / len(a)


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def dedup_near_duplicates(
    hits: Sequence[Hit],
    *,
    threshold: float | None = None,
) -> list[Hit]:
    """近重复只留最高分。输入假定分数降序（检索层契约），先到先得即最高。"""
    if threshold is None:
        threshold = get_settings().dedup_jaccard_threshold
    kept: list[Hit] = []
    kept_shingles: list[set[str]] = []
    for h in hits:
        s = shingles(h.text)
        if any(jaccard(s, k) >= threshold for k in kept_shingles):
            continue
        kept.append(h)
        kept_shingles.append(s)
    return kept


def merge_adjacent(hits: Sequence[Hit]) -> list[Hit]:
    """同文档且 offset 相接/重叠的块并成一块，保持原始名次序输出。

    规则细节，每条都有存在理由：
    - 只在**同 doc_id** 内合并。跨文档物理上不可能相邻，`Hit.extend` 自己也会拦,
      但拦在异常里不如拦在筛选条件里——召回集里跨文档同 chunk_index 是常态。
    - 判定用 `next.start_offset <= cur.end_offset`：相等是「零 gap 相接」，
      小于是有 overlap（分块重叠带）。gap>0 不并——中间缺的那段文本没进上下文，
      并了会造成「引用区间连续但内容跳崖」的假象，宁缺毋滥。
    - 链按 start_offset 推进（extend 要求后块接在前块之后），但**输出位置**取链里
      最早出现（=分数最高）的原始下标；链首若不是最高分位置，链首原位也撤掉，
      合并块只从最高分位置输出一次。
    - 单块文档原样返回，不重算。
    """
    by_doc: dict[str, list[int]] = {}
    for idx, h in enumerate(hits):
        by_doc.setdefault(h.doc_id, []).append(idx)

    replace: dict[int, Hit] = {}  # 输出位置 -> 合并块
    drop: set[int] = set()  # 被并入他块、不再单独输出的原下标
    for idxs in by_doc.values():
        if len(idxs) < 2:
            continue
        ordered = sorted(idxs, key=lambda i: (hits[i].start_offset, hits[i].chunk_id))
        chains: list[list[int]] = []
        chain = [ordered[0]]
        cur_end = hits[ordered[0]].end_offset
        for i in ordered[1:]:
            if hits[i].start_offset <= cur_end:
                chain.append(i)
                cur_end = max(cur_end, hits[i].end_offset)  # 允许后块被前块完全包住
            else:
                chains.append(chain)
                chain = [i]
                cur_end = hits[i].end_offset
        chains.append(chain)

        for chain in chains:
            if len(chain) < 2:
                continue
            acc = hits[chain[0]]
            for i in chain[1:]:
                acc = acc.extend(hits[i])
                drop.add(i)
            pos = min(chain)  # 最早出现 = 最高分位置
            if pos != chain[0]:
                drop.add(chain[0])
            replace[pos] = acc

    out: list[Hit] = []
    for idx, h in enumerate(hits):
        if idx in replace:
            out.append(replace[idx])
        elif idx not in drop:
            out.append(h)
    return out

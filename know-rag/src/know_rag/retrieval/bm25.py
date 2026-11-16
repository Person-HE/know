"""BM25 检索（阶段 4，参考实现，署名：AI 代写——03 手册把它划给本人手写，卡 9）。

解决向量检索自己不会承认的盲区：专有代号、错误码、型号、低频术语——这些词是
精确信号，语义相近救不了它们。BM25 是「翻索引按词条查」，向量是「凭印象找相似」。

公式（卡 9，标准 Okapi BM25）：
    score(q,d) = Σ_t IDF(t) · f(t,d)·(k1+1) / (f(t,d) + k1·(1 − b + b·|d|/avgdl))
    IDF(t) = ln(1 + (N − n_t + 0.5) / (n_t + 0.5))

索引不落盘、每次从 know.db 重建：7,697 块建索引秒级完成，而「索引与文本库
一致」这件事一旦引入持久化就要再养一条对账纪律——为省 1 秒引入一条对账，
不划算。进程内建一次用一路（API 启动时建、eval/sweep 进程各建各的）。

分词口径（两处都要防）：
1. 领域词被切碎（「向量库」→「向量」+「库」）→ jieba user dict，由
   scripts/build_user_dict.py 从语料挖高频词（挖出的词同样要人工过目）。
2. ASCII 串不许动：「AIF005」「bge-m3」「sqlite-vec」必须整体成词，
   这是 BM25 赢向量路的主战场，分词器把它切碎等于自废武功。
"""

from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass, field

from know_rag.domain.types import Hit

# 标准参数（原论文经典值）；要不要为这批语料扫 k1/b 由 sweep 说了算，不拍脑袋
K1 = 1.5
B = 0.75

_ASCII_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.\-]*")
# 单字符停用：标点与空白在 jieba 输出里也是 token，全部滤掉；ASCII 单字符保留
# （错误码「5」没意义，但纯数字型号常见多字符，单字符 ASCII 保守起见仍滤）
_DROP = re.compile(r"^[\s\W_]+$", re.UNICODE)


# load_userdict 是追加式的，但每次调用都重读文件——建 7,697 块的索引时实测
# 16.9s → 73.6s 的差距全在这。进程内同一文件只加载一次。
_LOADED_DICTS: set[str] = set()


def tokenize(text: str, *, user_dict_path: str | None = None) -> list[str]:
    """中文走 jieba（加载 user dict），ASCII 专用词整体抽出。

    ASCII 先抽再拼回：jieba 会把「AIF005」切成字母数字碎片，抽出来才能保形。
    """
    import jieba

    if user_dict_path and user_dict_path not in _LOADED_DICTS:
        jieba.load_userdict(user_dict_path)
        _LOADED_DICTS.add(user_dict_path)
    ascii_tokens = _ASCII_TOKEN.findall(text)
    without_ascii = _ASCII_TOKEN.sub(" ", text)
    # 纯符号/空白 token 全滤；单字中文保留——IDF 会自动压低到处出现的「的/了」
    zh = [t for t in jieba.lcut(without_ascii) if not _DROP.match(t)]
    return zh + [t.lower() for t in ascii_tokens]


@dataclass
class Bm25Index:
    """进程内 BM25 索引。chunks 以 Hit 形态进来（与向量路同一数据形状）。"""

    k1: float = K1
    b: float = B
    _tf: list[Counter[str]] = field(default_factory=list, repr=False)
    _df: Counter[str] = field(default_factory=Counter, repr=False)
    _idf: dict[str, float] = field(default_factory=dict, repr=False)
    _hits: list[Hit] = field(default_factory=list, repr=False)
    _avgdl: float = 0.0
    _by_kb: dict[int, list[int]] = field(default_factory=dict, repr=False)

    def build(self, hits: list[Hit], *, user_dict_path: str | None = None) -> "Bm25Index":
        self._tf = []
        self._df = Counter()
        self._hits = list(hits)
        total_len = 0
        for i, hit in enumerate(self._hits):
            tokens = tokenize(hit.text, user_dict_path=user_dict_path)
            counter = Counter(tokens)
            self._tf.append(counter)
            self._df.update(counter.keys())
            total_len += len(tokens)
            self._by_kb.setdefault(hit.kb_id, []).append(i)
        n = len(self._hits)
        self._avgdl = (total_len / n) if n else 0.0
        self._idf = {
            t: math.log(1 + (n - df_t + 0.5) / (df_t + 0.5))
            for t, df_t in self._df.items()
        }
        return self

    def search(
        self, query: str, kb_id: int, k: int, *, user_dict_path: str | None = None
    ) -> list[Hit]:
        """返回该 kb 下按 BM25 分降序的 top-k。并列分按 chunk_id 定序（确定性纪律）。"""
        if k <= 0 or not self._tf:
            return []
        q_tokens = tokenize(query, user_dict_path=user_dict_path)
        # query 里的重复词只算一次：BM25 的 query 词频处理各实现不一，去重是最稳口径
        seen: set[str] = set()
        terms: list[str] = []
        for t in q_tokens:
            if t not in seen:
                seen.add(t)
                terms.append(t)
        scored: list[tuple[float, str, int]] = []
        for i in self._by_kb.get(kb_id, []):
            tf = self._tf[i]
            dl = sum(tf.values())
            norm = self.k1 * (1 - self.b + self.b * dl / self._avgdl) if self._avgdl else 0.0
            score = 0.0
            for t in terms:
                f = tf.get(t, 0)
                if f == 0:
                    continue
                score += self._idf[t] * (f * (self.k1 + 1)) / (f + norm)
            if score > 0.0:
                scored.append((score, self._hits[i].chunk_id, i))
        scored.sort(key=lambda x: (-x[0], x[1]))
        out: list[Hit] = []
        for score, _cid, i in scored[:k]:
            h = self._hits[i]
            out.append(
                Hit(
                    chunk_id=h.chunk_id,
                    doc_id=h.doc_id,
                    kb_id=h.kb_id,
                    text=h.text,
                    score=score,
                    source="bm25",
                    page_no=h.page_no,
                )
            )
        return out

    def __len__(self) -> int:
        return len(self._hits)

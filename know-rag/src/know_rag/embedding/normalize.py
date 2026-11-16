"""向量正确性层：L2 归一化 + 由 L2 距离还原余弦。

这一层只有三个函数，但它决定整套检索的分数口径能不能对外讲。原因是一条实测差异：

    POST /api/embeddings（旧端点，单条 prompt）→ bge-m3 模长 26.621098，未归一化
    POST /api/embed（新端点，批量 input）      → 同一模型模长 1.0，服务端已归一化

同一台机器、同一个模型、同一个词，换个端点模长差 26 倍。而 sqlite-vec 的 KNN 只给
L2 距离，`cos = 1 - d²/2` 这一步推导的前提是两边都是单位向量：

    d² = |a-b|² = |a|² + |b|² - 2·a·b  →  |a|=|b|=1 时 = 2 - 2·cos  →  cos = 1 - d²/2

模长不是 1 时这个等式右边多出 `|a|²+|b|²-2` 一项，分数就不再是余弦，
于是「相似度 0.62 以上才作答」这类阈值失去意义——阈值本身没错，错在喂给它的数不是余弦。

所以纪律写在接口层（domain/ports.py 的 Embedder 文档）：**归一化收敛在嵌入实现内部**，
写入端和查询端走同一个实现，就不可能出现「一边归一化一边没归一化」的不对称。
本模块的 `normalize` 对已经归一化的向量是幂等的，所以无论端点给什么都能得到单位向量。

执行手册 03 阶段 2 的第一条 gate 原本是 `cosine_from_l2(sqrt(2)) == 0.5`，实测跑不通，
因为那条是文档算错：√2 是垂直单位向量之间的距离，代进 `1 - d²/2` 得 0，0.5 对应的距离是 1。
公式不动、锚点挂回正确距离上，改后的四条是：`d=0 → 1.0`、`d=1 → 0.5`、`d=√2 → 0.0`、`d=2 → -1.0`，
外加「归一化后模长为 1」。
"""

from __future__ import annotations

import math
from collections.abc import Sequence

# 浮点误差容忍：单位向量的 d² 理论上落在 [0, 4]，即 cos 落在 [-1, 1]。
# 但 float32 序列化（sqlite-vec 存的是 float32，Python 里算的是 float64）会让
# d 略大于理论值，cos 算出来可能是 -1.0000001 这种「比不可能还不可能」的数。
_EPS = 1e-9


def l2_norm(vec: Sequence[float]) -> float:
    """欧氏模长。空向量按 0 处理：它没有方向，调用方决定怎么处置。"""
    return math.sqrt(sum(x * x for x in vec))


def normalize(vec: Sequence[float]) -> list[float]:
    """把任意非零向量拉成单位向量；零向量原样返回（不除零、不抛异常）。

    为什么不抛：语料里确实存在「读出来是空串」的块，嵌入模型对空串给零向量。
    在这里抛异常会让一整批 32 条一起失败，把一次可恢复的降级变成全量重跑。
    零向量与任何向量的距离都是常数，它召不回任何东西，交给上层按分数处理。
    """
    n = l2_norm(vec)
    if n <= _EPS:
        return [float(x) for x in vec]
    return [float(x) / n for x in vec]


def normalize_batch(vecs: Sequence[Sequence[float]]) -> list[list[float]]:
    """批量归一化。放在这里而不是让调用方写列表推导：入口只有一处，口径只有一处。"""
    return [normalize(v) for v in vecs]


def cosine_from_l2(distance: float) -> float:
    """单位向量的 L2 距离 → 余弦相似度。

    这是「检索分数」的唯一出口：所有对外报的相似度都必须经过这个函数，
    这样一旦哪天存的不是单位向量，只有这一处需要改，也只有这一处会算错。
    结果钳回 [-1, 1]，钳掉的是 float32 的舍入噪声，不是真实语义差异。
    """
    cos = 1.0 - (distance * distance) / 2.0
    if cos > 1.0:
        return 1.0
    if cos < -1.0:
        return -1.0
    return cos


def l2_distance(a: Sequence[float], b: Sequence[float]) -> float:
    """两个等长向量的欧氏距离。供测试与自查用：拿它验证 cosine_from_l2 的等式。"""
    if len(a) != len(b):
        raise ValueError(f"维度不一致: {len(a)} vs {len(b)}")
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b, strict=True)))


def dot(a: Sequence[float], b: Sequence[float]) -> float:
    """点积。供测试与自查用：单位向量下 dot == cosine，用来交叉验证上一条等式。"""
    if len(a) != len(b):
        raise ValueError(f"维度不一致: {len(a)} vs {len(b)}")
    return sum(x * y for x, y in zip(a, b, strict=True))

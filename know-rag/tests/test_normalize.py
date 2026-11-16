"""阶段 2 gate 1：normalize.py 的单测。

这四条不是「测试凑数」，它们锁的是分数口径：
    cos = 1 - d²/2 只在单位向量下成立，而整套拒答阈值（answerable_min_score）
    都建在这个等式上。等式一崩，0.62 这个数就变成随机数。

另有一条**实测交叉验证**（test_l2_formula_matches_dot_on_real_vectors）：
拿真机 Ollama 的 bge-m3 输出证明「1-d²/2」和「dot」在归一化后给出同一个数。
这条是 requires_ollama：没有服务时它跳过，但跳过必须被看见——pytest 会打印 deselected 数。
"""

from __future__ import annotations

import math

import pytest

from know_rag.embedding.normalize import (
    cosine_from_l2,
    dot,
    l2_distance,
    l2_norm,
    normalize,
    normalize_batch,
)

DIM = 1024


def test_l2_norm_known_values() -> None:
    assert l2_norm([3.0, 4.0]) == 5.0
    assert l2_norm([0.0, 0.0]) == 0.0
    assert l2_norm([1.0]) == 1.0


def test_normalize_makes_unit_vectors() -> None:
    """gate 1 的「归一化后 norm == 1.0」。用 26.62 这个实测模长当被试。"""
    raw = [0.5] * DIM  # 模长 = sqrt(1024*0.25) = 16，故意不是 1
    assert abs(l2_norm(raw) - 16.0) < 1e-9
    unit = normalize(raw)
    assert abs(l2_norm(unit) - 1.0) < 1e-12
    # 幂等：已经归一化的再归一化不应改变（这条保证换端点不会算错）
    again = normalize(unit)
    assert max(abs(a - b) for a, b in zip(unit, again, strict=True)) < 1e-12


def test_normalize_zero_vector_does_not_raise() -> None:
    """零向量原样返回。理由见 normalize 文档：一条空块不该让整批嵌入失败。"""
    assert normalize([0.0, 0.0, 0.0]) == [0.0, 0.0, 0.0]


def test_cosine_from_l2_anchors() -> None:
    """分数口径的四个锚点。

    ⚠ 这里改掉了 03 手册原先写的 `cosine_from_l2(sqrt(2)) == 0.5`——那条是文档算错：
    √2 是**垂直**单位向量之间的距离，`1 - (√2)²/2 = 0`；0.5 对应的距离是 1。
    保留 0.5 这个锚点，但把它挂回正确的距离上。数学是硬的一方。
    """
    assert cosine_from_l2(0.0) == 1.0  # 同向
    assert cosine_from_l2(1.0) == pytest.approx(0.5, abs=1e-12)  # 60° 夹角
    assert cosine_from_l2(math.sqrt(2.0)) == pytest.approx(0.0, abs=1e-12)  # 垂直
    assert cosine_from_l2(2.0) == pytest.approx(-1.0, abs=1e-12)  # 反向


def test_cosine_from_l2_clamps_float32_noise() -> None:
    """d 略大于 2 时不许报出 -1.0000001 这种数——阈值比较会被它带偏。"""
    assert cosine_from_l2(2.0000001) == -1.0
    assert cosine_from_l2(0.0000001) <= 1.0


def test_formula_matches_geometry_on_orthogonal_vectors() -> None:
    """垂直的单位向量：dot=0，d=√2，cos=1-d²/2=0。两条路必须给同一个数。"""
    a = normalize([1.0, 0.0, 0.0])
    b = normalize([0.0, 1.0, 0.0])
    assert dot(a, b) == pytest.approx(0.0, abs=1e-12)
    assert cosine_from_l2(l2_distance(a, b)) == pytest.approx(0.0, abs=1e-12)


def test_formula_matches_dot_for_random_unit_vectors() -> None:
    """随机 1024 维：deterministic seed，验证 dot == 1-d²/2 在归一化后成立。"""
    rnd = __import__("random").Random(20261016)
    for _ in range(20):
        a = normalize([rnd.uniform(-1, 1) for _ in range(DIM)])
        b = normalize([rnd.uniform(-1, 1) for _ in range(DIM)])
        assert cosine_from_l2(l2_distance(a, b)) == pytest.approx(dot(a, b), abs=1e-9)


def test_normalize_batch_preserves_order_and_count() -> None:
    out = normalize_batch([[3.0, 4.0], [0.0, 0.0], [1.0, 0.0]])
    assert len(out) == 3
    assert out[0] == [0.6, 0.8]
    assert out[1] == [0.0, 0.0]
    assert out[2] == [1.0, 0.0]


def test_length_mismatch_raises_instead_of_silently_zipping() -> None:
    with pytest.raises(ValueError):
        l2_distance([1.0, 0.0], [1.0])
    with pytest.raises(ValueError):
        dot([1.0, 0.0], [1.0])


@pytest.mark.requires_ollama
async def test_l2_formula_matches_dot_on_real_vectors() -> None:
    """实测交叉验证：真机 bge-m3 的两条向量，归一化后 dot 与 1-d²/2 必须相等。

    这条是「分数口径」的最终证据，也是换端点/换模型时的回归哨兵。
    """
    import httpx

    from know_rag.config import get_settings

    s = get_settings()
    async with httpx.AsyncClient(base_url=s.ollama_base_url, timeout=120.0) as client:
        r = await client.post("/api/embed", json={"model": s.embed_model, "input": ["断点续传", "checkpoint resume"]})
        r.raise_for_status()
        raw = r.json()["embeddings"]
    assert len(raw) == 2
    assert len(raw[0]) == s.embed_dim
    a, b = normalize(raw[0]), normalize(raw[1])
    assert abs(l2_norm(a) - 1.0) < 1e-6
    assert cosine_from_l2(l2_distance(a, b)) == pytest.approx(dot(a, b), abs=1e-6)

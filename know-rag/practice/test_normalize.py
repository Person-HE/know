"""练习位 #1 的判分脚本 · 我（Qoder）先写好，你不许改这个文件。

跑法：

    cd know-rag
    uv run pytest -q practice/test_normalize.py

它测的是 practice/normalize.py 里你写的那三个函数。
红的时候别跳着看，**从上往下读**：pytest 会把「期望什么、实际什么」打在下面。

这套测试和 tests/test_normalize.py（真实现的测试）是同一批判据。
区别只有一件：那份测生产代码，这份测你的手。判据一样，所以绿了就是真的对。
"""

from __future__ import annotations

import math

import pytest

from normalize import (
    cosine_from_l2,
    dot,
    l2_distance,
    l2_norm,
    normalize,
)

DIM = 1024


# ---------- 第一关：模长 ----------


def test_l2_norm_known_values() -> None:
    assert l2_norm([3.0, 4.0]) == 5.0
    assert l2_norm([0.0, 0.0]) == 0.0
    assert l2_norm([1.0]) == 1.0


def test_l2_norm_empty_is_zero_not_error() -> None:
    assert l2_norm([]) == 0.0


# ---------- 第二关：归一化 ----------


def test_normalize_makes_unit_vectors() -> None:
    """拿实测过的模长当被试：1024 维、每分量 0.5，模长是 16，故意不是 1。"""
    raw = [0.5] * DIM
    assert abs(l2_norm(raw) - 16.0) < 1e-9
    unit = normalize(raw)
    assert abs(l2_norm(unit) - 1.0) < 1e-12


def test_normalize_is_idempotent() -> None:
    """已经单位化的再化一次不许变。这条是「换端点不会算反」的哨兵。"""
    unit = normalize([0.5] * DIM)
    again = normalize(unit)
    assert max(abs(a - b) for a, b in zip(unit, again, strict=True)) < 1e-12


def test_normalize_returns_a_list_of_floats() -> None:
    out = normalize([3.0, 4.0])
    assert isinstance(out, list)
    assert out == [0.6, 0.8]


def test_normalize_zero_vector_does_not_raise() -> None:
    """零向量原样返回。理由写在 docstring 里：一条空块不该让整批嵌入失败。"""
    assert normalize([0.0, 0.0, 0.0]) == [0.0, 0.0, 0.0]


# ---------- 第三关：分数口径 ----------


def test_cosine_from_l2_four_anchors() -> None:
    assert cosine_from_l2(0.0) == 1.0
    assert cosine_from_l2(1.0) == pytest.approx(0.5, abs=1e-12)
    assert cosine_from_l2(math.sqrt(2.0)) == pytest.approx(0.0, abs=1e-12)
    assert cosine_from_l2(2.0) == pytest.approx(-1.0, abs=1e-12)


def test_cosine_from_l2_clamps_float32_noise() -> None:
    """d 略大于 2 时不许报出 -1.0000001——阈值比较会被这种数带偏。"""
    assert cosine_from_l2(2.0000001) == -1.0
    assert cosine_from_l2(-0.0000001) <= 1.0


# ---------- 第四关：两条路必须给同一个数 ----------


def test_formula_matches_dot_on_orthogonal_vectors() -> None:
    a = normalize([1.0, 0.0, 0.0])
    b = normalize([0.0, 1.0, 0.0])
    assert dot(a, b) == pytest.approx(0.0, abs=1e-12)
    assert cosine_from_l2(l2_distance(a, b)) == pytest.approx(0.0, abs=1e-12)


def test_formula_matches_dot_for_random_unit_vectors() -> None:
    """随机 1024 维、固定种子，验证 dot == 1 - d²/2 在归一化后成立。

    这条是你那行公式的总检查：只要 normalize 或 cosine_from_l2 写错一处，
    20 组随机向量里必然有对不上的。
    """
    import random

    rnd = random.Random(20261019)
    for _ in range(20):
        a = normalize([rnd.uniform(-1, 1) for _ in range(DIM)])
        b = normalize([rnd.uniform(-1, 1) for _ in range(DIM)])
        assert cosine_from_l2(l2_distance(a, b)) == pytest.approx(dot(a, b), abs=1e-9)

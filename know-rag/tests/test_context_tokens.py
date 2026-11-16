"""卡 13：token 计数的事前尺、估算腿、事后偏差记账。"""

from __future__ import annotations

import pytest

from know_rag.context import tokens


def test_estimate_cjk_uses_1_5_caliber() -> None:
    # 20 个汉字：ceil(20/1.5)=14
    assert tokens.estimate_tokens("中文" * 10) == 14


def test_estimate_ascii_uses_4_caliber() -> None:
    assert tokens.estimate_tokens("abcdefgh") == 2


def test_estimate_mixed_and_empty() -> None:
    # 2 汉字 + 4 字母：ceil(2/1.5 + 4/4) = ceil(1.33+1) = 3
    assert tokens.estimate_tokens("中文abcd") == 3
    assert tokens.estimate_tokens("") == 0


def test_estimate_rounds_up_always() -> None:
    # 向上取整是纪律：估算只许偏保守，1 个汉字也得记 1
    assert tokens.estimate_tokens("中") == 1


def test_count_tokens_prefers_real_tokenizer() -> None:
    if not tokens.real_tokenizer_available():
        pytest.skip("tiktoken 缓存不可用：降级路径由下一条测试覆盖")
    text = "断点续传与任务状态序列化 checkpoint resume"
    # 本机实测 cl100k 对这句是 13 token（DEVLOG 阶段 6）
    assert tokens.count_tokens(text) == 13
    assert tokens.count_tokens("") == 0


def test_count_tokens_falls_back_to_estimate(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tokens, "_encoding", lambda: None)
    assert tokens.count_tokens("中文" * 10) == tokens.estimate_tokens("中文" * 10)


def test_deviation_direction_semantics() -> None:
    # actual>estimated → 正数 = 估算偏小（危险方向）
    assert tokens.estimate_deviation(100, 120) == pytest.approx(0.2)
    assert tokens.estimate_deviation(100, 90) == pytest.approx(-0.1)
    assert tokens.estimate_deviation(0, 50) == 0.0


def test_record_usage_deviation_reports_section_and_values(monkeypatch: pytest.MonkeyPatch) -> None:
    # 直接换成 spy：structlog 的默认输出走自己的 renderer，caplog 抓不到，
    # 断言「记了什么」比断言「打到哪」更贴这张卡的目的（偏差率是可观测指标本体）。
    seen: list[tuple[str, dict[str, object]]] = []

    class _Spy:
        def info(self, event: str, **kw: object) -> None:
            seen.append((event, kw))

    monkeypatch.setattr(tokens, "log", _Spy())
    dev = tokens.record_usage_deviation(section="chunks", estimated=100, actual=110)
    assert dev == pytest.approx(0.1)
    assert seen == [
        (
            "token_estimate_deviation",
            {"section": "chunks", "estimated": 100, "actual": 110, "deviation": 0.1},
        )
    ]

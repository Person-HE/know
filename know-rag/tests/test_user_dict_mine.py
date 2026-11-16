"""build_user_dict 挖掘口径的判卷测试（脚本内函数，导入跑）。"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import pytest

from build_user_dict import _clean_gram, mine


def _corpus(n_docs: int, term: str, filler: str = "今天讨论系统设计的方法与实现细节") -> list[str]:
    return [f"第{i}篇。{term}是关键。{filler}。{term}再次出现。" for i in range(n_docs)]


class TestMine:
    # 注意：jieba 的词典是进程全局的，本文件与 test_hybrid 必须用**不同的**测试词，
    # 否则 test_hybrid 先 load_userdict 会把这个词变成「已认识」，mine 的补漏口径
    # 就会正确地跳过它——那不是 bug，是全局状态污染了测试隔离。

    def test_real_term_picked(self) -> None:
        # 探针词当场选：jieba 切不对、且不在项目词典里（写死会被全局词典污染撞掉）
        term = _jieba_unknown_term()
        got = mine(_corpus(20, term), min_docs=8, top=50)
        assert term in got

    def test_jieba_known_whole_word_skipped(self) -> None:
        # 「断点续传」jieba 本来就整词识别 → 不进词典（词典只补漏）
        got = mine(_corpus(20, "断点续传"), min_docs=8, top=50)
        assert "断点续传" not in got

    def test_function_char_grams_rejected(self) -> None:
        # 「的数据」类碎片不许进词典——虚字过滤是硬门槛
        assert not _clean_gram("的数据")
        assert not _clean_gram("们四个")
        assert _clean_gram("向量库")

    def test_rare_term_not_picked(self) -> None:
        corpus = _corpus(20, "多智能体") + _corpus(3, "量子纠缠")
        got = mine(corpus, min_docs=8, top=50)
        assert "量子纠缠" not in got

    def test_substring_of_picked_not_duplicated(self) -> None:
        # 「智能体」⊂「多智能体」：只留长词。语料里让两者同频出现
        corpus = [
            f"第{i}篇。多智能体协作需要智能体框架支撑，讨论多智能体与智能体的边界。"
            for i in range(20)
        ]
        got = mine(corpus, min_docs=8, top=50)
        has_long = any("智能体" in w and w != "智能体" for w in got)
        if has_long:
            assert "智能体" not in got

    def test_jieba_known_words_skipped(self) -> None:
        # jieba 默认词表已能整词识别的不进词典（词典只补漏）
        got = mine(_corpus(20, "世界模型"), min_docs=8, top=50)
        import jieba

        for w in got:
            assert jieba.lcut(w) != [w], f"{w} 已被 jieba 整词识别，不该进词典"

    @pytest.mark.parametrize("bad", ["", "a1", "的"])
    def test_degenerate_inputs(self, bad: str) -> None:
        assert mine([bad] * 20, min_docs=8, top=10) == []

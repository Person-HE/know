"""卡 17：提示词版本化 registry。

这个文件的重点不是「能不能读到文件」，而是三条**治理纪律**有没有执法点：
①业务码用到的每个名字都有模板（契约测试）；②默认取最新、显式指定必须取指定版本
（A/B 评测的地基，曾经在这里出过 bug）；③结构非法的模板文件是报错而不是被宽容地猜。
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from know_rag.prompts import registry
from know_rag.prompts.registry import _split_sections

# 业务码里 registry.get(...) 用到的全部名字。加/删模板时这条先红，
# 而不是等某条链路跑到一半抛 KeyError。
USED_BY_CODE = (
    "rag",
    "memory_summary",
    "memory_capture",
    "rerank_llm",
    "schema_repair",
    "stage0_plain",
    "fallback_refusal",
    "gold_question",
    "gold_unanswerable",
)


@pytest.fixture
def tmp_templates(tmp_path: Path) -> Iterator[Path]:
    """把 registry 的模板目录指向临时目录，用完恢复缓存。

    必须前后都 clear：`_load_all` 是 lru_cache，不清的话本用例写的文件
    会留在缓存里，后续用例读到的是临时目录（我见过这种串味——表现为
    「单独跑过、合起来跑不过」）。
    """
    original = registry._TEMPLATES_DIR
    registry._TEMPLATES_DIR = tmp_path  # type: ignore[attr-defined]
    registry.reload_templates()
    try:
        yield tmp_path
    finally:
        registry._TEMPLATES_DIR = original  # type: ignore[attr-defined]
        registry.reload_templates()


def _write(dir_: Path, fname: str, body: str) -> None:
    (dir_ / fname).write_text(body, encoding="utf-8")


# ── 真实模板目录的契约 ────────────────────────────────────────────────


def test_every_prompt_used_by_code_is_registered() -> None:
    missing = [n for n in USED_BY_CODE if not registry.versions(n)]
    assert not missing, f"业务码引用了未登记的提示词：{missing}"


def test_rag_has_two_versions_for_the_ab_experiment() -> None:
    """阶段 7 gate 3 是「rag_v1 vs rag_v2，recall 不变、忠实度变化」。
    没有两个版本文件，这句话就写不出来——所以版本存在性本身是要测的东西。"""
    assert registry.versions("rag") == [1, 2]


def test_get_without_version_takes_latest_but_records_concrete_number() -> None:
    latest = registry.get("rag")
    assert latest.version == 2
    assert latest.as_trace_row() == {"name": "rag", "version": 2}


def test_get_with_explicit_version_returns_that_version() -> None:
    """回归用例：这里曾经写成 `chosen = found[-1]`——显式传 v1 也返回 v2。
    后果不是崩，是**两张对照表变成同一张表的两次复制且不报错**。"""
    v1 = registry.get("rag", 1)
    v2 = registry.get("rag", 2)
    assert (v1.version, v2.version) == (1, 2)
    assert v1.system != v2.system  # 两版内容确有差异，对照才有意义


def test_get_unknown_name_raises_with_available_names() -> None:
    with pytest.raises(KeyError) as exc:
        registry.get("no_such_prompt")
    assert "rag" in str(exc.value)  # 报错要说清现有什么，方便对账


def test_get_unknown_version_raises() -> None:
    with pytest.raises(KeyError, match="没有 v99"):
        registry.get("rag", 99)


# ── 版本选择逻辑（用临时目录，可控地造多版本）─────────────────────────


def test_only_one_version_exists_when_dir_has_single_file(tmp_templates: Path) -> None:
    _write(tmp_templates, "solo_v1.md", "--- system ---\n只有一句")
    assert registry.get("solo").version == 1
    assert registry.get("solo", 1).system == "只有一句"


def test_default_latest_is_highest_number_not_lexicographic(tmp_templates: Path) -> None:
    """v10 vs v9：版本号按整数比。按文件名排会取到 v9，而这种错要等评测数字
    对不上才会被发现——那时已经烧掉一整轮真机调用。"""
    _write(tmp_templates, "num_v9.md", "--- system ---\n九")
    _write(tmp_templates, "num_v10.md", "--- system ---\n十")
    assert registry.get("num").version == 10


def test_empty_template_dir_raises(tmp_templates: Path) -> None:
    with pytest.raises(FileNotFoundError, match="模板目录为空"):
        registry.get("anything")


def test_bad_filename_is_rejected(tmp_templates: Path) -> None:
    _write(tmp_templates, "no_version.md", "--- system ---\n身份不明的模板")
    with pytest.raises(ValueError, match="文件名必须形如"):
        registry.get("no_version")


# ── 分段解析：非法结构报错，不宽容地猜 ────────────────────────────────


def test_split_system_and_user() -> None:
    text = "--- system ---\n规则一二\n--- user ---\n问题：{question}"
    assert _split_sections(text, Path("a_v1.md")) == ("规则一二", "问题：{question}")


def test_split_user_only() -> None:
    s, u = _split_sections("--- user ---\n只有用户段", Path("a_v1.md"))
    assert (s, u) == ("", "只有用户段")


def test_split_without_marker_raises() -> None:
    with pytest.raises(ValueError, match="分段标记"):
        _split_sections("一整段没有标记的提示词", Path("a_v1.md"))


def test_split_content_before_marker_raises() -> None:
    with pytest.raises(ValueError, match="标记之前不许有正文"):
        _split_sections("注释\n--- system ---\n正文", Path("a_v1.md"))


def test_split_user_before_system_raises() -> None:
    text = "--- user ---\n问题\n--- system ---\n规则"
    with pytest.raises(ValueError, match="必须出现在"):
        _split_sections(text, Path("a_v1.md"))


# ── render_user：模板与调用点的契约 ──────────────────────────────────


def test_render_user_fills_placeholders(tmp_templates: Path) -> None:
    _write(tmp_templates, "tpl_v1.md", "--- user ---\n共 {n} 条：{body}")
    p = registry.get("tpl")
    assert p.render_user(n=3, body="abc") == "共 3 条：abc"


def test_render_user_missing_param_raises_keyerror(tmp_templates: Path) -> None:
    """不填默认值：调用点漏传参数是 bug，静默补个空串会把「提示词少了一段」
    变成「模型答得没道理」——错误从输出侧才暴露，排查成本翻几倍。"""
    _write(tmp_templates, "tpl_v1.md", "--- user ---\n{a} 和 {b}")
    with pytest.raises(KeyError):
        registry.get("tpl").render_user(a=1)


def test_render_user_without_user_section_raises(tmp_templates: Path) -> None:
    _write(tmp_templates, "tpl_v1.md", "--- system ---\n只有 system 段")
    with pytest.raises(ValueError, match="没有 user 段"):
        registry.get("tpl").render_user(a=1)


def test_literal_braces_in_template_survive_format(tmp_templates: Path) -> None:
    """给模型的 JSON 示例里必须出现字面 `{}`——模板是 str.format，
    所以写法是 `{{}}`。这条测的是「我们知道了这件事」，写错就会 KeyError。"""
    _write(tmp_templates, "tpl_v1.md", "--- user ---\n输出 {{\"x\": {v}}} 这样")
    assert registry.get("tpl").render_user(v=7) == '输出 {"x": 7} 这样'

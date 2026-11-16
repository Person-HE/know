"""阶段 8.5 可观测出口的离线测试：cmd_stats 与 cmd_replay。

为什么这两条命令必须有测试：它们是「可观测性」的实证出口——报表里每个
格子都要能用 traces.jsonl 手算复核（gate 7），replay 的「一致」两个字要真的
建立在 sha256 对账上。这里用手算得出期望值的记录喂进去，验证命令没有
自己的口径。全离线：不碰 Ollama，不碰 API，直接构造 TraceRecord 落盘。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from know_rag.harness.trace import (
    SIX_SPANS,
    TraceRecord,
    TraceStore,
    messages_hash,
)
from know_rag.cli import cmd_replay, cmd_stats


def _args(**kw: object) -> argparse.Namespace:
    return argparse.Namespace(**kw)


def _rec(trace_id: str, *, refused: bool = False, n_materials: int = 3,
         answer: str = "据 [1] …", error: str | None = None,
         citations_post: list[int] | None = None,
         spans: dict[str, float] | None = None,
         messages: list[dict[str, str]] | None = None) -> TraceRecord:
    sp = {k: 1.0 for k in SIX_SPANS}
    if spans:
        sp.update(spans)
    msgs = messages if messages is not None else [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": "q"},
    ]
    return TraceRecord(
        trace_id=trace_id,
        ts="2026-10-17T00:00:00",
        kb_id=1,
        question="q",
        route="bm25",
        prompt_name="rag",
        prompt_version=1,
        retrieved_ids=["c-1"],
        n_materials=n_materials,
        answer=answer,
        refused=refused,
        citations_post=citations_post if citations_post is not None else [1],
        elapsed_ms=10.0,
        error=error,
        spans=sp,
        messages=msgs,
        messages_hash=messages_hash(msgs),
    )


def _write(tmp_path: Path, recs: list[TraceRecord]) -> Path:
    store = TraceStore(tmp_path / "traces")
    for r in recs:
        store.append(r)
    return tmp_path / "traces"


def test_stats_rows_hand_computable(tmp_path: Path, capsys) -> None:
    """手算：4 条可用 + 1 条失败。空召回 1/4=0.25，拒答 1/4=0.25，
    带引用的 3 条里 1 条越界 → 1/3≈0.333，平均召回块 (0+2+3+4)/4=2.25。"""
    traces = _write(tmp_path, [
        _rec("t1", n_materials=0, refused=True, citations_post=[]),
        _rec("t2", n_materials=2),
        _rec("t3", n_materials=3),
        _rec("t4", n_materials=4, citations_post=[9]),  # 越界 → 非法
        _rec("t5", error="AIF002: 生成失败"),  # 失败行不进分母
    ])
    report = tmp_path / "stats.md"
    rc = cmd_stats(_args(traces=str(traces), report=str(report)))
    assert rc == 0
    text = report.read_text(encoding="utf-8")
    assert "| 记录数（可用） | 4 |" in text
    assert "| 失败数 | 1 |" in text
    assert "| 空召回率（n_materials=0 占比） | 0.250 |" in text
    assert "| 拒答占比（无 gold，不含正确率语义） | 0.250 |" in text
    assert "| 非法引用率（返回文本侧） | 0.333 |" in text
    assert "| 平均召回块数 | 2.250 |" in text
    # 六段 span 表齐全：六个键一个不缺
    for span in SIX_SPANS:
        assert f"| {span} |" in text
    # 误拒率的去向声明：运行时口径里没有它
    assert "误拒率需要 gold" in text


def test_stats_no_records_exits_1(tmp_path: Path, capsys) -> None:
    traces = tmp_path / "empty"
    traces.mkdir()
    rc = cmd_stats(_args(traces=str(traces), report=str(tmp_path / "s.md")))
    assert rc == 1
    assert "没有任何记录" in capsys.readouterr().out


def test_stats_counts_bad_lines(tmp_path: Path) -> None:
    """坏行跳过并计数——静默丢记录就是假绿（TraceStore 同款纪律的 CLI 面）。"""
    traces = _write(tmp_path, [_rec("t1")])
    with traces.joinpath("traces.jsonl").open("a", encoding="utf-8") as f:
        f.write("{not-json\n")
    report = tmp_path / "s.md"
    rc = cmd_stats(_args(traces=str(traces), report=str(report)))
    assert rc == 0
    assert "坏行 1 条" in report.read_text(encoding="utf-8")


def test_replay_hash_verdict_consistent(tmp_path: Path, capsys) -> None:
    traces = _write(tmp_path, [_rec("t-ok")])
    rc = cmd_replay(_args(trace_id="t-ok", traces=str(traces)))
    assert rc == 0
    out = capsys.readouterr().out
    assert "prompt 字节对账：一致" in out
    assert "- config 快照" in out
    assert "- 提示词：rag_v1" in out
    assert "- 召回集合：['c-1']" in out


def test_replay_detects_tampered_messages(tmp_path: Path, capsys) -> None:
    """对账的意义所在：库里的 messages 被改过，重算哈希必须对不上。
    「按现在的模板重新拼一遍」是发现不了这种篡改的——它比对的不是字节。"""
    rec = _rec("t-tamper")
    rec.messages = [dict(rec.messages[0]), {"role": "user", "content": "被改过的问题"}]
    traces = _write(tmp_path, [rec])
    rc = cmd_replay(_args(trace_id="t-tamper", traces=str(traces)))
    assert rc == 0
    assert "不一致（记录被改过？）" in capsys.readouterr().out


def test_replay_missing_trace_id_exits_1(tmp_path: Path, capsys) -> None:
    traces = _write(tmp_path, [_rec("t1")])
    rc = cmd_replay(_args(trace_id="nope", traces=str(traces)))
    assert rc == 1
    assert "不存在" in capsys.readouterr().out


def test_replay_without_stored_messages_reports_honestly(tmp_path: Path, capsys) -> None:
    """早期记录/失败行可能没有 messages——明说没存档，不编一个「一致」。"""
    rec = _rec("t-old")
    rec.messages = []
    rec.messages_hash = ""
    traces = _write(tmp_path, [rec])
    rc = cmd_replay(_args(trace_id="t-old", traces=str(traces)))
    assert rc == 0
    assert "未入库存档" in capsys.readouterr().out


def test_replay_prints_guardrail_hits(tmp_path: Path, capsys) -> None:
    rec = _rec("t-inj")
    rec.injection_hits = {"ignore_instructions": 1}
    rec.redaction_hits = {"openai_style_key": 2}
    traces = _write(tmp_path, [rec])
    rc = cmd_replay(_args(trace_id="t-inj", traces=str(traces)))
    assert rc == 0
    out = capsys.readouterr().out
    assert "ignore_instructions" in out
    assert "openai_style_key" in out


def test_stats_replay_share_one_jsonl(tmp_path: Path) -> None:
    """stats 与 replay 读同一份 traces.jsonl——两阶段共用一个口径，不是两套数据。"""
    rec = _rec("t-share")
    traces = _write(tmp_path, [rec])
    lines = traces.joinpath("traces.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1
    loaded = json.loads(lines[0])
    assert loaded["trace_id"] == "t-share"
    assert loaded["messages_hash"] == messages_hash(rec.messages)

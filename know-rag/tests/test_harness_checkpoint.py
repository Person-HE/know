"""checkpoint 续传的验收标准（阶段 8 gate 5 的机制部分）。

gate 5 的真机部分（200 篇重嵌中途 Ctrl+C 重启续传）需要 Ollama 在跑，
机制正确性全部在桩上钉死：坏文件不许被当成进度、版本不匹配必须喊人、
原子写不能留半截。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from know_rag.errors import BusinessError, ExternalFailureError
from know_rag.harness.checkpoint import (
    CHECKPOINT_FORMAT_VERSION,
    CheckpointService,
)


def _svc(tmp_path: Path) -> CheckpointService:
    return CheckpointService(tmp_path / "checkpoints")


def test_missing_checkpoint_returns_none(tmp_path: Path) -> None:
    assert _svc(tmp_path).load("embed") is None


def test_save_load_roundtrip(tmp_path: Path) -> None:
    svc = _svc(tmp_path)
    svc.save("embed", {"done": 120, "last_chunk_id": "c-0042"})
    assert svc.load("embed") == {"done": 120, "last_chunk_id": "c-0042"}


def test_tampered_data_raises_aif008(tmp_path: Path) -> None:
    # 文件被手改（截断/篡改进度）：checksum 必须抓住，不许把假进度当真
    svc = _svc(tmp_path)
    svc.save("embed", {"done": 100})
    path = tmp_path / "checkpoints" / "embed.json"
    envelope = json.loads(path.read_text(encoding="utf-8"))
    envelope["data"]["done"] = 999  # 有人想把进度改大
    path.write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(ExternalFailureError) as ei:
        svc.load("embed")
    assert ei.value.code == "AIF008"


def test_corrupt_json_raises_aif008(tmp_path: Path) -> None:
    path = tmp_path / "checkpoints"
    path.mkdir(parents=True, exist_ok=True)
    (path / "embed.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(ExternalFailureError) as ei:
        CheckpointService(tmp_path).load("embed")
    assert ei.value.code == "AIF008"


def test_version_mismatch_raises_aib007_for_human(tmp_path: Path) -> None:
    # 版本不匹配 = 格式变了。扔掉重来的代价（几小时嵌入）用户不知情，必须喊人
    path = tmp_path / "checkpoints"
    path.mkdir(parents=True, exist_ok=True)
    (path / "embed.json").write_text(
        json.dumps({"version": 99, "checksum": "", "data": {"done": 1}}), encoding="utf-8"
    )
    with pytest.raises(BusinessError) as ei:
        CheckpointService(tmp_path).load("embed")
    assert ei.value.code == "AIB007"
    assert ei.value.detail["actual"] == 99


def test_discard_missing_is_silent(tmp_path: Path) -> None:
    _svc(tmp_path).discard("embed")  # 不该抛


def test_discard_removes_file(tmp_path: Path) -> None:
    svc = _svc(tmp_path)
    svc.save("embed", {"done": 1})
    svc.discard("embed")
    assert svc.load("embed") is None


def test_gc_removes_only_expired(tmp_path: Path) -> None:
    import os
    import time

    svc = _svc(tmp_path)
    svc.save("old", {"done": 1})
    svc.save("new", {"done": 2})
    old_path = tmp_path / "checkpoints" / "old.json"
    past = time.time() - 10_000
    os.utime(old_path, (past, past))
    assert svc.gc(older_than_ms=5_000) == 1
    assert svc.load("old") is None
    assert svc.load("new") == {"done": 2}


def test_no_tmp_file_left_after_save(tmp_path: Path) -> None:
    # 原子写的证据：save 正常返回后目录里只有正式文件，没有 .tmp 残留
    svc = _svc(tmp_path)
    svc.save("embed", {"done": 1})
    names = [p.name for p in (tmp_path / "checkpoints").iterdir()]
    assert names == ["embed.json"]
    assert CHECKPOINT_FORMAT_VERSION == 1

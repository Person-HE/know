"""长任务的断点续传（照 TS 版 CheckpointService.ts 设计，阶段 8 gate 5）。

TS 版保留至今的四条判断，Python 版原样继承：
1. **信封结构**：`{version, checksum, data}` 三件套。checksum 是对「除 checksum
   外的其余部分序列化结果」算的 sha256——load 时重算比对，文件被截断/篡改
   都会被抓住，而不是把半份数据当成进度继续用。
2. **原子写**：先写 `.tmp` 再 rename。写到一半断电，留下的要么是旧文件要么
   是完整的新文件，永远没有「看起来完整其实缺尾」的进度。
3. **版本检查**：格式版本不匹配抛业务错误（AIB007）让**人**决定怎么办，
   不许静默丢弃重来——静默重来的代价（几小时嵌入白烧）用户不知情。
4. **gc**：过期 checkpoint 按文件 mtime 清理，单个文件清理失败不中断整轮。

与 TS 版的一处刻意差异：`load` 找不到文件返回 None 而不是抛错——
「没有进度」是长任务第一次运行的正常状态，不是故障；用返回值区分
「没存过」（None）与「存了但坏了」（抛 AIF008），调用方才好分流。
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import structlog

from know_rag.errors import BusinessError, ErrorCode, ExternalFailureError

log = structlog.get_logger("checkpoint")

CHECKPOINT_FORMAT_VERSION = 1
"""信封格式版本。改 envelope 字段结构时 +1，旧文件会在 load 时被 AIB007 拦下，
由人决定丢弃还是迁移——这是 TS 版 TSB006 语义的延续。"""


@dataclass(frozen=True)
class CheckpointEnvelope:
    version: int
    checksum: str
    data: dict[str, Any]


def _canonical(data: object) -> str:
    """序列化必须是**确定性的**：键排序 + 固定分隔符。checksum 对不确定的
    字节串算哈希等于没算——同样的数据两次序列化结果不同，校验必炸。"""
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def _checksum(version: int, data: dict[str, Any]) -> str:
    return hashlib.sha256(_canonical({"version": version, "data": data}).encode()).hexdigest()


class CheckpointService:
    """一个任务目录一个实例。task_id 即文件名（不含扩展名），由调用方保证
    可作文件名（嵌入任务用固定 id `embed`，不使用动态 id）。"""

    def __init__(self, checkpoints_dir: Path | str) -> None:
        self._dir = Path(checkpoints_dir)
        self._dir.mkdir(parents=True, exist_ok=True)

    def _path(self, task_id: str) -> Path:
        return self._dir / f"{task_id}.json"

    def save(self, task_id: str, data: dict[str, Any]) -> Path:
        """原子写：tmp → os.replace。写失败清理 tmp 后抛 AIF008——
        静默丢进度比抛错危险：任务继续跑，中断后却回到旧断点。"""
        envelope: dict[str, Any] = {
            "version": CHECKPOINT_FORMAT_VERSION,
            "checksum": "",
            "data": data,
        }
        envelope["checksum"] = _checksum(envelope["version"], data)
        path = self._path(task_id)
        tmp = path.with_suffix(".json.tmp")
        try:
            tmp.write_text(
                json.dumps(envelope, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            os.replace(tmp, path)
        except OSError as exc:
            with contextlib.suppress(OSError):
                tmp.unlink(missing_ok=True)
            raise ExternalFailureError(
                ErrorCode.AIF008, "checkpoint 写入失败", {"task_id": task_id, "cause": str(exc)}
            ) from exc
        return path

    def load(self, task_id: str) -> dict[str, Any] | None:
        """读到（校验通过的）data；没存过返回 None；存了但坏抛 AIF008，
        版本不匹配抛 AIB007。三种状态调用方必须各自处置，不许合并。"""
        path = self._path(task_id)
        try:
            raw = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except OSError as exc:
            raise ExternalFailureError(
                ErrorCode.AIF008, "checkpoint 读取失败", {"task_id": task_id, "cause": str(exc)}
            ) from exc
        try:
            envelope: dict[str, Any] = json.loads(raw)
            version = int(envelope["version"])
            checksum = str(envelope["checksum"])
            data: dict[str, Any] = envelope["data"]
        except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
            raise ExternalFailureError(
                ErrorCode.AIF008, "checkpoint 文件损坏", {"task_id": task_id, "cause": str(exc)}
            ) from exc
        if _checksum(version, data) != checksum:
            raise ExternalFailureError(
                ErrorCode.AIF008, "checkpoint 校验和不匹配", {"task_id": task_id}
            )
        if version != CHECKPOINT_FORMAT_VERSION:
            raise BusinessError(
                ErrorCode.AIB007,
                "checkpoint 格式版本不匹配，需人工处置",
                {"task_id": task_id, "expected": CHECKPOINT_FORMAT_VERSION, "actual": version},
            )
        return data

    def discard(self, task_id: str) -> None:
        """任务成功收尾时调用。文件不存在是正常状态，静默忽略。"""
        with contextlib.suppress(FileNotFoundError):
            self._path(task_id).unlink()

    def gc(self, older_than_ms: int) -> int:
        """清过期 checkpoint。按 mtime 判，单文件失败不中断——清理失败
        只留下垃圾文件，中断却会打断正在跑的任务。"""
        cleaned = 0
        cutoff = time.time() - older_than_ms / 1000.0
        for f in self._dir.glob("*.json"):
            try:
                if f.stat().st_mtime < cutoff:
                    f.unlink()
                    cleaned += 1
            except OSError:
                continue
        return cleaned

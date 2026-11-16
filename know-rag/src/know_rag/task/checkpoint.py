"""检查点持久化 —— 真实原子落盘 + SHA256 完整性 + 版本兼容 + Runner 版本绑定。

对应归档设计 task/services/CheckpointService.ts 的语义（该源文件在归档中残缺，
按 DTO / 错误码 / Task.ts 字段契约补全）：
  - 检查点写到 TASKS_DIR（本项目为 kb-data/.checkpoints/<task_id>.json）；
  - 写盘必须原子（同目录 tmp + flush + fsync + os.replace），断电不留半截 JSON；
  - 读盘必须验 SHA256 摘要，损坏 → TSF002；版本不符 → TSB006；丢失 → TSB009；
  - runnerVersion 变化意味着执行协议变了，旧断点不可复用 → TSB006。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

CHECKPOINT_VERSION = 1
_SAFE_ID = re.compile(r"^[A-Za-z0-9_.-]{1,120}$")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class CheckpointCorruptError(Exception):
    """TSF002：检查点文件已损坏。"""

    code = "TSF002"

    def __init__(self, message: str, *, path: str | None = None, cause: str = ""):
        super().__init__(message)
        self.message = message
        self.path = path
        self.cause = cause
        self.context: dict[str, Any] = {"path": path, "cause": cause}


class CheckpointVersionError(Exception):
    """TSB006：检查点版本 / 任务类型 / Runner 版本不兼容。"""

    code = "TSB006"

    def __init__(self, message: str, *, context: dict | None = None):
        super().__init__(message)
        self.message = message
        self.context = context or {}


class CheckpointMissingError(Exception):
    """TSB009：检查点文件已丢失。"""

    code = "TSB009"

    def __init__(self, message: str, *, path: str | None = None):
        super().__init__(message)
        self.message = message
        self.path = path
        self.context: dict[str, Any] = {"path": path}


@dataclass
class Checkpoint:
    """断点快照。done 为已完成单元键集合（Runner 自定义，通常是 relPath / docId）。"""

    task_id: str
    task_type: str
    runner_version: str
    done: list[str] = field(default_factory=list)
    processed_items: int = 0
    total_items: int = 0
    current_item_label: str = ""
    payload_digest: str = ""
    created_at: str = field(default_factory=_now)
    version: int = CHECKPOINT_VERSION
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def body(self) -> dict[str, Any]:
        """参与摘要计算的部分（排除 digest 本身）。"""
        d = self.to_dict()
        d.pop("payload_digest", None)
        return d

    def add_done(self, key: str) -> None:
        if key not in self._done_set():
            self.done.append(key)

    def _done_set(self) -> set[str]:
        return set(self.done)

    def has_done(self, key: str) -> bool:
        return key in self._done_set()

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Checkpoint":
        known = {f for f in cls.__dataclass_fields__}  # type: ignore[attr-defined]
        clean = {k: v for k, v in data.items() if k in known}
        return cls(**clean)


def digest_body(body: dict[str, Any]) -> str:
    """规范化 JSON（排序键、无多余空白）的 SHA256，保证跨进程一致。"""
    raw = json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class CheckpointStore:
    """真实文件存储。线程安全（同一 task_id 的写操作串行化）。"""

    def __init__(self, root: Path | str):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    def path_for(self, task_id: str) -> Path:
        # 不接受任何路径穿越：不规则 ID 一律映射为稳定的哈希文件名。
        name = task_id if _SAFE_ID.match(task_id) else hashlib.sha1(task_id.encode()).hexdigest()
        return self.root / f"{name}.json"

    def save(self, cp: Checkpoint) -> str:
        """原子写入 + fsync。返回检查点绝对路径。"""
        cp.version = CHECKPOINT_VERSION
        if not cp.created_at:
            cp.created_at = _now()
        body = cp.body()
        digest = digest_body(body)
        payload = dict(body)
        payload["payload_digest"] = digest
        raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2)

        target = self.path_for(cp.task_id)
        with self._lock:
            fd, tmp = tempfile.mkstemp(prefix=".cp-", suffix=".tmp", dir=str(self.root))
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(raw)
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(tmp, target)
                try:  # 目录 fsync：确保 rename 本身落盘（Windows 上可能不支持，忽略）
                    dir_fd = os.open(str(self.root), os.O_RDONLY)
                    try:
                        os.fsync(dir_fd)
                    finally:
                        os.close(dir_fd)
                except OSError:
                    pass
            except Exception:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                raise
        return str(target)

    def load(
        self,
        task_id: str,
        *,
        expected_type: str | None = None,
        expected_runner_version: str | None = None,
    ) -> Checkpoint:
        """读取并校验。任何不一致都抛领域异常，绝不静默返回空断点（会造成重复处理）。"""
        path = self.path_for(task_id)
        with self._lock:
            try:
                raw = path.read_text(encoding="utf-8")
            except FileNotFoundError as exc:
                raise CheckpointMissingError("进度文件已丢失，可选择重新开始该任务", path=str(path)) from exc
            except OSError as exc:
                raise CheckpointCorruptError("进度文件读取失败，请重新开始该任务", path=str(path), cause=str(exc)) from exc
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise CheckpointCorruptError("进度文件已损坏，请重新开始该任务", path=str(path), cause=str(exc)) from exc
        if not isinstance(data, dict):
            raise CheckpointCorruptError("进度文件结构非法，请重新开始该任务", path=str(path), cause="root is not object")

        digest = data.pop("payload_digest", None)
        if not digest or digest_body(data) != digest:
            raise CheckpointCorruptError(
                "进度文件完整性校验失败（SHA256 不匹配），请重新开始该任务",
                path=str(path), cause="digest mismatch",
            )
        if data.get("version") != CHECKPOINT_VERSION:
            raise CheckpointVersionError(
                "进度文件版本不兼容（应用已升级），请重新开始该任务",
                context={"found": data.get("version"), "expected": CHECKPOINT_VERSION, "taskId": task_id},
            )
        if expected_type is not None and data.get("task_type") != expected_type:
            raise CheckpointVersionError(
                "进度文件与当前任务类型不匹配，请重新开始该任务",
                context={"found": data.get("task_type"), "expected": expected_type, "taskId": task_id},
            )
        if expected_runner_version is not None and data.get("runner_version") != expected_runner_version:
            raise CheckpointVersionError(
                "任务执行器版本已升级，旧断点不可复用，请重新开始该任务",
                context={"found": data.get("runner_version"), "expected": expected_runner_version, "taskId": task_id},
            )
        try:
            cp = Checkpoint.from_dict(data)
        except (TypeError, ValueError) as exc:
            raise CheckpointCorruptError("进度文件字段非法，请重新开始该任务", path=str(path), cause=str(exc)) from exc
        return cp

    def exists(self, task_id: str) -> bool:
        return self.path_for(task_id).is_file()

    def delete(self, task_id: str) -> bool:
        path = self.path_for(task_id)
        with self._lock:
            try:
                path.unlink()
                return True
            except FileNotFoundError:
                return False

    def list_all(self) -> list[str]:
        return sorted(p.stem for p in self.root.glob("*.json"))

    def purge_orphans(self, live_task_ids: set[str]) -> list[str]:
        """清理已不存在任务的孤儿断点（级联删除的收尾，真实删文件）。"""
        removed: list[str] = []
        for stem in self.list_all():
            if stem not in live_task_ids:
                if self.delete(stem):
                    removed.append(stem)
        return removed


__all__ = [
    "CHECKPOINT_VERSION", "Checkpoint", "CheckpointStore", "CheckpointCorruptError",
    "CheckpointVersionError", "CheckpointMissingError", "digest_body",
]

"""任务调度器 —— 真实优先级队列 + 并发闸门 + 同 KB 写互斥 + 崩溃自愈 + 中断信号。

对应归档设计 task/services/TaskScheduler.ts（归档中该文件本体残缺，按
taskModule.ts / bootstrap.ts / TaskService.ts / Task.ts / errorCodes.ts 的装配契约补全）：

  * priority 0~9，数值小者先执行（createTaskSchema.ts 明文语义）；
  * MAX_CONCURRENT_TASKS 并发闸门（bootstrap.ts 装配，默认 2）；
  * TASK_WRITE_MATRIX 全为写任务 → 同一 kb 同时只允许一个任务在写（TSB005 排队语义）；
  * claim 用 version 乐观锁，抢不到即跳过（TSB004），杜绝双进程/双线程重复执行；
  * 启动扫描 UNFINISHED_STATUSES：running 残留按 running→failed 诚实落败（可 retry），
    pending 重新入队，paused 保留断点等待用户 resume；
  * should_pause / should_cancel 是真实 threading.Event，Runner 在可中断点检查。
"""
from __future__ import annotations

import heapq
import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Protocol

from know_rag.task.checkpoint import (
    Checkpoint,
    CheckpointStore,
    CheckpointVersionError,
    CheckpointCorruptError,
    CheckpointMissingError,
)
from know_rag.task.registry import TaskRunContext, TaskRunnerRegistry, TaskRunnerRegistryError
from know_rag.task.state_machine import (
    TASK_PRIORITY_DEFAULT,
    TASK_TYPES,
    UNFINISHED_STATUSES,
    domain_error,
    is_write_task,
)

_log = logging.getLogger("know_rag.task.scheduler")

MAX_CONCURRENT_TASKS = 2
MAX_QUEUE_SIZE = 500
_PAUSE_SETTLE_TIMEOUT_S = 2.0   # 红线：暂停落盘 ≤ 2000ms


class TaskStore(Protocol):
    """调度器所需的最小持久化接口。由 api/v1.py 用真实 sqlite 实现。"""

    def get(self, task_id: str) -> dict | None: ...

    def claim(self, task_id: str, expected_version: int, from_status: str, worker_id: str) -> bool: ...

    def update(self, task_id: str, **fields: Any) -> None: ...

    def list_pending(self) -> list[dict]: ...

    def list_unfinished(self) -> list[dict]: ...


@dataclass
class _Signal:
    pause: threading.Event = field(default_factory=threading.Event)
    cancel: threading.Event = field(default_factory=threading.Event)
    requested_at: float = 0.0


class TaskScheduler:
    def __init__(
        self,
        store: TaskStore,
        registry: TaskRunnerRegistry,
        checkpoints: CheckpointStore,
        *,
        max_concurrent: int = MAX_CONCURRENT_TASKS,
        max_queue: int = MAX_QUEUE_SIZE,
        now_fn=None,
    ) -> None:
        self.store = store
        self.registry = registry
        self.checkpoints = checkpoints
        self.max_concurrent = max(1, int(max_concurrent))
        self.max_queue = max(1, int(max_queue))
        self._now = now_fn or time.monotonic

        self._cond = threading.Condition()
        self._queue: list[tuple[int, int, str, str]] = []   # (priority, seq, taskId, fromStatus)
        self._seq = 0
        self._stop = threading.Event()
        self._started = False
        self._workers: list[threading.Thread] = []
        self._running_ids: set[str] = set()
        self._busy_kbs: set[Any] = set()
        self._dequeued: set[str] = set()
        self._signals: dict[str, _Signal] = {}
        self._last_error: dict[str, str] = {}
        self._stats: dict[str, int] = {"claimed": 0, "completed": 0, "paused": 0,
                                       "cancelled": 0, "failed": 0, "recovered": 0}

    # ── 生命周期 ────────────────────────────────────────────────────────────
    def start(self) -> dict:
        """启动自检 + 崩溃自愈 + 拉起 worker。重复调用幂等。"""
        if self._started:
            return self.status()
        self.registry.assert_all_registered()
        recovered = self._recover()
        self._stop.clear()
        for i in range(self.max_concurrent):
            t = threading.Thread(target=self._worker, args=(f"worker-{i}",),
                                 name=f"kb-task-{i}", daemon=True)
            t.start()
            self._workers.append(t)
        self._started = True
        _log.info("scheduler.started workers=%s recovered=%s", self.max_concurrent, recovered)
        return {"started": True, "workers": self.max_concurrent, "recovered": recovered}

    def stop(self, timeout: float = 5.0) -> dict:
        self._stop.set()
        with self._cond:
            self._cond.notify_all()
        for t in self._workers:
            t.join(timeout=max(0.1, timeout / max(1, len(self._workers))))
        alive = [t.name for t in self._workers if t.is_alive()]
        self._started = False
        self._workers = []
        return {"stopped": True, "stillAlive": alive}

    def _recover(self) -> dict:
        """NFR 7.3：扫描未完成任务并做诚实处理，绝不把僵尸任务伪装成完成。"""
        rows = self.store.list_unfinished()
        pending, stale, paused = 0, 0, 0
        for row in rows:
            tid, status = row["id"], row["status"]
            if status not in UNFINISHED_STATUSES:
                continue
            if status == "running":
                # 上一次进程被杀，任务不可能还在跑。running→failed 是矩阵内合法迁移，
                # 用户可用 /retry（failed→pending）重新发起，断点仍然保留。
                self.store.update(
                    tid, status="failed", error_code="TSF004",
                    error_message="进程异常退出，任务未完成；可重试（已有断点将自动续传）",
                    finished=True,
                )
                stale += 1
                self._stats["recovered"] += 1
            elif status == "pending":
                if row.get("type") not in TASK_TYPES:
                    # 旧版本遗留的非法类型（如 distill/scan）不能入队：没有 Runner，
                    # 解析写矩阵时还会抛异常把 worker 打死。诚实标失败并写明原因。
                    self.store.update(
                        tid, status="failed", error_code="TSP004",
                        error_message=f"不支持的任务类型：{row.get('type')}（历史遗留，请重新发起）",
                        finished=True,
                    )
                    stale += 1
                    self._stats["recovered"] += 1
                    continue
                self.enqueue(tid, int(row.get("priority") or TASK_PRIORITY_DEFAULT))
                pending += 1
                self._stats["recovered"] += 1
            elif status == "paused":
                paused += 1  # 保留断点，等用户显式 resume
        return {"pendingRequeued": pending, "staleRunningFailed": stale, "pausedKept": paused}

    # ── 入队 / 中断信号 ─────────────────────────────────────────────────────
    def enqueue(self, task_id: str, priority: int = TASK_PRIORITY_DEFAULT,
                from_status: str = "pending") -> None:
        with self._cond:
            if len(self._queue) >= self.max_queue:
                raise domain_error("TSB010", context={"taskId": task_id, "queueSize": len(self._queue)})
            self._seq += 1
            heapq.heappush(self._queue, (int(priority), self._seq, task_id, from_status))
            self._dequeued.discard(task_id)
            self._cond.notify()

    def dequeue(self, task_id: str) -> bool:
        """把尚未开跑的任务从调度视野中摘掉（暂停 pending / 取消 pending）。"""
        with self._cond:
            self._dequeued.add(task_id)
            self._cond.notify_all()
            return True

    def undequeue(self, task_id: str) -> None:
        """CAS 失败时撤销摘队，避免任务被永久留在 _dequeued 集合里。"""
        with self._cond:
            self._dequeued.discard(task_id)
            self._cond.notify_all()

    def request_pause(self, task_id: str) -> bool:
        """只对真正在跑的任务发信号；未开跑返回 False，由 API 走 pending→paused。"""
        with self._cond:
            sig = self._signals.get(task_id) if task_id in self._running_ids else None
        if sig is None:
            return False
        sig.requested_at = self._now()
        sig.pause.set()
        self.store.update(task_id, pause_requested=1)
        return True

    def request_cancel(self, task_id: str) -> bool:
        with self._cond:
            sig = self._signals.get(task_id) if task_id in self._running_ids else None
        if sig is None:
            return False
        sig.requested_at = self._now()
        sig.cancel.set()
        self.store.update(task_id, cancel_requested=1)
        return True

    def is_running(self, task_id: str) -> bool:
        with self._cond:
            return task_id in self._running_ids

    def wait_settled(self, task_id: str, timeout: float = _PAUSE_SETTLE_TIMEOUT_S) -> bool:
        """等待 worker 真正收尾落库（而不是刚发完信号就向前端撒谎说已暂停）。"""
        deadline = self._now() + timeout
        with self._cond:
            while task_id in self._running_ids and self._now() < deadline:
                self._cond.wait(timeout=0.02)
            return task_id not in self._running_ids

    def paused_in_ms(self, task_id: str) -> int:
        with self._cond:
            sig = self._signals.get(task_id)
        return int((self._now() - sig.requested_at) * 1000) if sig and sig.requested_at else 0

    def status(self) -> dict:
        with self._cond:
            return {
                "started": self._started,
                "workers": len(self._workers),
                "maxConcurrent": self.max_concurrent,
                "queued": len(self._queue),
                "running": sorted(self._running_ids),
                "busyKbIds": sorted(str(k) for k in self._busy_kbs),
                "registeredRunners": self.registry.list_registered(),
                "stats": dict(self._stats),
                "lastErrors": dict(self._last_error),
            }

    # ── worker ──────────────────────────────────────────────────────────────
    def _worker(self, worker_id: str) -> None:
        while not self._stop.is_set():
            item = self._pop()
            if item is None:
                continue
            priority, _seq, task_id, from_status = item
            claimed, writes, kb_id, sig = False, False, None, None
            try:
                task = self.store.get(task_id)
                if task is None:
                    continue
                kb_id = task.get("kb_id")
                try:
                    writes = is_write_task(task.get("type", ""))
                except Exception as exc:
                    # 毒任务（未知 type）必须被隔离：标失败，不能让 worker 线程死掉。
                    self.store.update(task_id, status="failed", error_code="TSP004",
                                      error_message=str(exc), finished=True)
                    self._last_error[task_id] = str(exc)
                    self._stats["failed"] += 1
                    continue
                with self._cond:
                    if task_id in self._running_ids or task_id in self._dequeued:
                        continue
                    if writes and kb_id in self._busy_kbs:
                        # 同 kb 写互斥：不拒绝、不丢任务，退回队列等下一轮（TSB005 排队语义）
                        self._seq += 1
                        heapq.heappush(self._queue, (priority, self._seq, task_id, from_status))
                        self._cond.wait(timeout=0.15)
                        continue
                    if not self.store.claim(task_id, int(task.get("version") or 0),
                                            from_status, worker_id):
                        # 版本已被别的动作改掉（暂停/取消/重复入队），本轮放弃
                        continue
                    claimed = True
                    self._running_ids.add(task_id)
                    self._stats["claimed"] += 1
                    if writes:
                        self._busy_kbs.add(kb_id)
                    sig = _Signal()
                    self._signals[task_id] = sig
                self._execute(task, sig)
            except Exception as exc:
                # 单任务异常绝不能杀死 worker：否则一个坏任务会让整个调度器静默停摆。
                _log.exception("worker.loop_error worker=%s task=%s", worker_id, task_id)
                self._last_error[task_id] = f"{type(exc).__name__}: {exc}"
                try:
                    self.store.update(task_id, status="failed", error_code="TSF004",
                                      error_message=f"调度器异常：{type(exc).__name__}: {exc}",
                                      finished=True)
                except Exception:
                    _log.exception("worker.failed_to_record_error task=%s", task_id)
            finally:
                if claimed:
                    with self._cond:
                        self._running_ids.discard(task_id)
                        if writes:
                            self._busy_kbs.discard(kb_id)
                        self._signals.pop(task_id, None)
                        self._cond.notify_all()

    def _pop(self) -> tuple[int, int, str, str] | None:
        with self._cond:
            while not self._queue and not self._stop.is_set():
                self._cond.wait(timeout=0.4)
            if self._stop.is_set():
                return None
            return heapq.heappop(self._queue) if self._queue else None

    def _reporter(self, task_id: str):
        """进度上报：真实写 DB，带 80ms 节流，避免 5000 文件打 5000 次事务。"""
        last = [0.0]

        def report(processed: int, total: int, current_item: str | None = None) -> None:
            now = self._now()
            if now - last[0] < 0.08 and processed < total:
                return
            last[0] = now
            pct = min(100, int(processed * 100 / total)) if total > 0 else 0
            fields: dict[str, Any] = {
                "processed_items": processed,
                "total_items": total,
                "progress": pct,
            }
            if current_item is not None:
                fields["current_item_label"] = str(current_item)[:200]
            self.store.update(task_id, **fields)

        return report

    def _load_checkpoint(self, task: dict, runner) -> Checkpoint | None:
        if not runner.can_resume:
            return None
        if not task.get("checkpoint_path") and not self.checkpoints.exists(task["id"]):
            return None
        try:
            return self.checkpoints.load(
                task["id"],
                expected_type=task["type"],
                expected_runner_version=runner.runner_version,
            )
        except (CheckpointMissingError, CheckpointVersionError, CheckpointCorruptError) as exc:
            # 不静默吞：写成任务错误码，前端据此明确提示用户「重新开始该任务」
            self._last_error[task["id"]] = f"{exc.code}: {exc.message}"
            raise

    def _execute(self, task: dict, sig: _Signal) -> None:
        task_id, task_type = task["id"], task["type"]
        try:
            runner = self.registry.resolve(task_type)
        except TaskRunnerRegistryError as exc:
            self.store.update(task_id, status="failed", error_code=exc.code,
                              error_message=exc.message, finished=True)
            self._stats["failed"] += 1
            return

        cp: Checkpoint | None = None
        try:
            cp = self._load_checkpoint(task, runner)
        except (CheckpointMissingError, CheckpointVersionError, CheckpointCorruptError) as exc:
            self.store.update(task_id, status="failed", error_code=exc.code,
                              error_message=exc.message, finished=True)
            self._stats["failed"] += 1
            return
        # 首次运行也必须持有 Checkpoint 对象，Runner 才能累积 done；
        # 否则暂停时落盘的断点永远是空的，续传等于从头重跑。
        if cp is None and runner.can_resume:
            cp = Checkpoint(task_id=task_id, task_type=task_type,
                            runner_version=runner.runner_version)

        ctx = TaskRunContext(
            task_id=task_id,
            kb_id=task.get("kb_id"),
            payload=task.get("payload") or {},
            report_progress=self._reporter(task_id),
            should_pause=sig.pause.is_set,
            should_cancel=sig.cancel.is_set,
            get_checkpoint=lambda: cp,
            checkpoint=cp,
        )
        started = self._now()
        try:
            result = runner.run(ctx)
        except Exception as exc:  # Runner 崩溃：诚实标失败，绝不假装 completed
            _log.exception("runner.crashed task=%s type=%s", task_id, task_type)
            self._last_error[task_id] = f"{type(exc).__name__}: {exc}"
            self.store.update(task_id, status="failed", error_code="TSF004",
                              error_message=f"{type(exc).__name__}: {exc}", finished=True)
            self._stats["failed"] += 1
            return

        duration_ms = int((self._now() - started) * 1000)
        result.duration_ms = duration_ms
        row = self.store.get(task_id) or {}
        processed = int(row.get("processed_items") or 0)
        total = int(row.get("total_items") or 0)

        if sig.cancel.is_set():
            self.store.update(task_id, status="cancelled", result=result,
                              pause_requested=0, cancel_requested=0, finished=True,
                              error_message="任务已由用户取消")
            self._stats["cancelled"] += 1
            return

        # 前置依赖缺失（嵌入/LLM 不可用）等整体失败：诚实落 failed，不伪装完成。
        # 但用户显式的取消/暂停优先——动作已经送达，不能反过来把任务判成失败。
        if result.error_code and not (sig.cancel.is_set() or sig.pause.is_set()):
            self.store.update(task_id, status="failed", result=result,
                              error_code=result.error_code,
                              error_message=result.error_message or result.error_code,
                              pause_requested=0, cancel_requested=0, finished=True)
            self._stats["failed"] += 1
            return

        if sig.pause.is_set():
            cp_path: str | None = None
            # 断点与 DB 进度都用 Runner 的真实完成单元数，不用被节流/被伪造的旧进度。
            actual_units = int(getattr(ctx, "completed_units", processed))
            if runner.can_resume:
                snapshot = cp or Checkpoint(task_id=task_id, task_type=task_type,
                                            runner_version=runner.runner_version)
                snapshot.processed_items = actual_units
                snapshot.total_items = total
                snapshot.current_item_label = str(row.get("current_item_label") or "")
                snapshot.extra.setdefault("payloadSha", _payload_sha(task.get("payload") or {}))
                cp_path = self.checkpoints.save(snapshot)
            self.store.update(task_id, status="paused", checkpoint_path=cp_path,
                              checkpoint_data=_checkpoint_digest(cp), result=result,
                              processed_items=actual_units,
                              progress=min(100, int(actual_units * 100 / total)) if total > 0 else 0,
                              pause_requested=0, cancel_requested=0)
            self._stats["paused"] += 1
            return

        # 正常完成：清掉断点，避免下次同 id 复用旧进度
        if runner.can_resume:
            self.checkpoints.delete(task_id)
        self.store.update(task_id, status="completed", progress=100,
                          processed_items=processed if total <= 0 else total,
                          result=result, checkpoint_path=None, checkpoint_data=None,
                          pause_requested=0, cancel_requested=0, finished=True)
        self._stats["completed"] += 1


def _payload_sha(payload: dict) -> str:
    import hashlib
    import json

    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _checkpoint_digest(cp: Checkpoint | None) -> str | None:
    if cp is None:
        return None
    import json

    return json.dumps(
        {"done": len(cp.done), "processedItems": cp.processed_items,
         "totalItems": cp.total_items, "currentItemLabel": cp.current_item_label},
        ensure_ascii=False,
    )


__all__ = ["TaskScheduler", "TaskStore", "MAX_CONCURRENT_TASKS", "MAX_QUEUE_SIZE"]

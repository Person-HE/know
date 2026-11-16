"""任务领域：状态机 / 检查点 / Runner 注册表 / 调度器（纯逻辑，不依赖 api 层）。

分层约束：
  - 本包三块基础件（状态迁移、检查点持久化、反向调度注册表）保持无上层依赖，
    可以被独立测试，也避免 api 层反过来被领域层 import 形成环；
  - 调度器 TaskScheduler 只依赖注入的 TaskStore 协议，不直接碰 sqlite；
  - 具体 Runner（import/parse/index/distill/graph）在 api/v1.py 装配，
    因为它们必须调用真实的文件系统 / 提取器 / 向量库 / LLM 业务函数。
"""
from __future__ import annotations

from know_rag.task.state_machine import (
    ALLOWED_TRANSITIONS,
    ERROR_CODE_HTTP,
    STATUS_LABELS,
    TASK_PRIORITY_DEFAULT,
    TASK_PRIORITY_MAX,
    TASK_PRIORITY_MIN,
    TASK_STATUSES,
    TASK_TYPES,
    TASK_WRITE_MATRIX,
    TERMINAL_STATUSES,
    UNFINISHED_STATUSES,
    USER_MESSAGES,
    TaskStateError,
    assert_matrix_complete,
    assert_priority,
    assert_task_type,
    assert_transit,
    can_transit,
    domain_error,
    is_same_state,
    is_terminal,
    is_unfinished,
    is_write_task,
)
from know_rag.task.checkpoint import (
    CHECKPOINT_VERSION,
    Checkpoint,
    CheckpointCorruptError,
    CheckpointMissingError,
    CheckpointStore,
    CheckpointVersionError,
    digest_body,
)
from know_rag.task.registry import (
    TaskResult,
    TaskRunContext,
    TaskRunner,
    TaskRunnerRegistry,
    TaskRunnerRegistryError,
)
from know_rag.task.scheduler import MAX_CONCURRENT_TASKS, MAX_QUEUE_SIZE, TaskScheduler

__all__ = [
    "ALLOWED_TRANSITIONS", "ERROR_CODE_HTTP", "STATUS_LABELS",
    "TASK_PRIORITY_DEFAULT", "TASK_PRIORITY_MAX", "TASK_PRIORITY_MIN",
    "TASK_STATUSES", "TASK_TYPES", "TASK_WRITE_MATRIX",
    "TERMINAL_STATUSES", "UNFINISHED_STATUSES", "USER_MESSAGES",
    "TaskStateError", "assert_matrix_complete", "assert_priority", "assert_task_type",
    "assert_transit", "can_transit", "domain_error", "is_same_state",
    "is_terminal", "is_unfinished", "is_write_task",
    "CHECKPOINT_VERSION", "Checkpoint", "CheckpointCorruptError", "CheckpointMissingError",
    "CheckpointStore", "CheckpointVersionError", "digest_body",
    "TaskResult", "TaskRunContext", "TaskRunner", "TaskRunnerRegistry", "TaskRunnerRegistryError",
    "MAX_CONCURRENT_TASKS", "MAX_QUEUE_SIZE", "TaskScheduler",
]

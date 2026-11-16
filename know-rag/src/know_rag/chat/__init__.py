"""阶段 6：chatService 领域包（真实本地 LLM 多轮）。

组成：
- ``engine``    : Ollama /api/chat 真多轮引擎（真实 usage / 失败如实 / JSON 修复回路）
- ``prompts``   : 统一反编造提示词库
- ``session``   : 会话历史真实落库与上下文构造
- ``onboarding``: 引导式画像采集（多轮 + transcript 持久化）
- ``cognition`` : capture / refine / follow-up / draft / 真实统计
- ``system_nodes``: 候选生成 / 演化矛盾 / 合并 / 体系图谱

所有执行体由 ``know_rag.api.v1`` 注入 db 工厂，本包不自己建连接、不产生模拟数据。
"""
from know_rag.chat.cognition import CognitionService
from know_rag.chat.engine import (
    ChatCompletion, ChatEngine, ChatEngineError, ChatTurn, parse_json_content, turns,
)
from know_rag.chat.onboarding import OnboardingService
from know_rag.chat.prompts import (
    ANTI_FABRICATION, CAPTURE_SYSTEM, CATEGORIES, CONFLICT_SYSTEM, DOMAINS,
    DRAFT_SYSTEM, GOALS, NODE_GENERATE_SYSTEM, NODE_TYPES, ONBOARDING_SYSTEM,
    RAG_SYSTEM, REFINE_SYSTEM, cognition_material, conflict_material,
    node_material, onboarding_transcript, rag_material, sys,
)
from know_rag.chat.session import ChatSessionStore
from know_rag.chat.system_nodes import SystemNodeService

__all__ = [
    "ChatTurn", "ChatCompletion", "ChatEngine", "ChatEngineError",
    "parse_json_content", "turns",
    "ANTI_FABRICATION", "RAG_SYSTEM", "ONBOARDING_SYSTEM", "CAPTURE_SYSTEM",
    "REFINE_SYSTEM", "DRAFT_SYSTEM", "NODE_GENERATE_SYSTEM", "CONFLICT_SYSTEM",
    "CATEGORIES", "DOMAINS", "GOALS", "NODE_TYPES",
    "rag_material", "onboarding_transcript", "cognition_material",
    "node_material", "conflict_material", "sys",
    "ChatSessionStore", "OnboardingService", "CognitionService", "SystemNodeService",
]

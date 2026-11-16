"""图谱领域包：受控词表、两阶段关系抽取、序列化、持久化服务。

分层与归档 TS 设计一致（models / services / dto / repositories / runners），
但执行底座是本项目唯一活跃的纯 Python 后端 ``know_rag.api.v1``：
向量检索走真实 sqlite-vec KNN，关系判定走真实本地 Ollama LLM，
全部结果落进真实 SQLite ``graph_edges``。
"""
from know_rag.graph.enums import (
    EDGE_ORIGINS,
    RELATION_TYPE_ALIASES,
    RELATION_TYPE_DIRECTED,
    RELATION_TYPE_LABELS,
    RELATION_TYPES,
    directed_for,
    is_no_relation,
    is_valid_relation_type,
    label_for,
    normalize_relation_type,
)
from know_rag.graph.extraction import (
    CandidatePair,
    CandidatePlan,
    GraphExtractionError,
    JudgementOutcome,
    PendingEdge,
    RelationExtractService,
    RelationJudgement,
)
from know_rag.graph.prompt import build_relation_judgment_prompt
from know_rag.graph.serializer import serialize, to_csv, to_dot, to_graphml, to_json
from know_rag.graph.service import (
    GRAPH_NODE_LIMIT,
    GraphEdgeRepository,
    GraphOpError,
    GraphService,
    normalize_operations,
)

__all__ = [
    "RELATION_TYPES", "RELATION_TYPE_LABELS", "RELATION_TYPE_DIRECTED",
    "RELATION_TYPE_ALIASES", "EDGE_ORIGINS", "is_valid_relation_type",
    "normalize_relation_type", "is_no_relation", "directed_for", "label_for",
    "CandidatePair", "CandidatePlan", "GraphExtractionError", "JudgementOutcome",
    "PendingEdge", "RelationExtractService", "RelationJudgement",
    "build_relation_judgment_prompt",
    "serialize", "to_json", "to_dot", "to_csv", "to_graphml",
    "GRAPH_NODE_LIMIT", "GraphEdgeRepository", "GraphService", "GraphOpError",
    "normalize_operations",
]

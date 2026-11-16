"""两阶段文档关系抽取：Phase 1 向量召回候选对 → Phase 2 本地 LLM 判定 8 类关系。

一比一对应归档设计 ``src/server/graph/services/RelationExtractService.ts``：
  * ``buildCandidatePairs``：每篇文档召回 top-M 近邻，字典序归一化去重，
    **全部文档召回失败**时抛 ``GRF005``（AI 服务不可用），绝不让任务
    「completed / 100%」却产出 0 条边，让用户分不清「AI 挂了」和「确实没关系」。
  * ``extractRelation`` / ``parseLlmResponse`` / ``normalizeRelationType``：
    结构化 JSON 判定 + 别名归一化 + 置信度裁剪 + 描述截断。

本模块是纯领域层：向量检索、LLM 调用、文档正文读取全部由构造时注入的真实
回调提供，模块自身不 import 上层 API，也不做任何模拟或占位实现。
"""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any, Callable

from know_rag.graph.enums import (
    directed_for,
    is_no_relation,
    normalize_relation_type,
)
from know_rag.graph.prompt import build_relation_judgment_prompt

_log = logging.getLogger("know_rag.graph.extract")

FindSimilar = Callable[[str, int], list[Any]]
LlmChat = Callable[[str, str], str | None]
GetDoc = Callable[[str], dict | None]
TokenEstimate = Callable[[str], int]

_JSON_BLOCK = re.compile(r"\{[\s\S]*\}")


class GraphExtractionError(Exception):
    """带业务码的抽取失败（GRF005：AI 服务整体不可用）。"""

    def __init__(self, code: str, message: str, *, context: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.context = context or {}


@dataclass(frozen=True)
class CandidatePair:
    doc_id_a: str
    doc_id_b: str
    similarity: float

    @property
    def key(self) -> str:
        return f"{self.doc_id_a}:{self.doc_id_b}"


@dataclass
class CandidatePlan:
    """候选对计划。``pairs`` 是确定性排序后的扁平单元，便于断点按 pair 粒度续传。"""

    pairs: list[CandidatePair] = field(default_factory=list)
    units: list[dict] = field(default_factory=list)  # [{docId, pairs:[...]}]，对齐 TS DTO
    total_pairs: int = 0
    recall_failures: int = 0
    doc_count: int = 0
    degraded: bool = False          # 只表示「AI 服务部分失败」，不含成本截断
    truncated: bool = False         # 只表示「候选对按 maxPairs 截断」，是成本保护不是降级
    note: str = ""


@dataclass
class RelationJudgement:
    relation_type: str | None
    confidence: float
    description: str


@dataclass
class PendingEdge:
    source_doc_id: str
    target_doc_id: str
    relation_type: str
    relation_desc: str
    confidence: float
    origin: str = "ai"
    is_directed: bool = True
    source_task_id: str | None = None
    similarity: float = 0.0
    raw_relation_type: str | None = None  # LLM 原始类型（归一化/兜底时保留，便于审计）

    def as_row(self, kb_id: int, edge_id: str) -> dict:
        return {
            "kb_id": kb_id,
            "edge_id": edge_id,
            "source_id": self.source_doc_id,
            "target_id": self.target_doc_id,
            "relation_type": self.relation_type,
            "relation_desc": self.relation_desc,
            "confidence": self.confidence,
            "origin": self.origin,
            "is_directed": 1 if self.is_directed else 0,
            "source_task_id": self.source_task_id,
        }


@dataclass
class JudgementOutcome:
    edge: PendingEdge | None
    reason: str                    # accepted / no_relation / below_threshold / ...
    raw_type: str | None = None
    fallback: bool = False         # 词表外类型落到 related 兜底


class RelationExtractService:
    def __init__(
        self,
        *,
        find_similar: FindSimilar,
        llm_chat: LlmChat,
        get_doc: GetDoc,
        token_estimate: TokenEstimate | None = None,
        max_chars: int = 2000,
        max_tokens: int = 6000,
    ) -> None:
        self.find_similar = find_similar
        self.llm_chat = llm_chat
        self.get_doc = get_doc
        # 未注入真实 tokenizer 时的保守上界：中文 1 字符 ≈ 1 token，
        # 英文 4 字符 ≈ 1 token，因此字符数一定是 token 数的安全上界。
        # 阶段 5 会替换为 Ollama /api/tokenize 的真实 token 计数。
        self.token_estimate = token_estimate or (lambda text: len(text))
        self.max_chars = max_chars
        self.max_tokens = max_tokens

    # ── Phase 1 ────────────────────────────────────────────────────────────
    def build_candidate_pairs(
        self, docs: list[dict], top_m: int = 8, sim_threshold: float = 0.3,
        max_pairs: int = 200,
    ) -> CandidatePlan:
        if top_m < 1:
            raise ValueError("topM must be >= 1")
        if not 0.0 <= sim_threshold <= 1.0:
            raise ValueError("simThreshold must be within [0, 1]")
        if max_pairs < 1:
            raise ValueError("maxPairs must be >= 1")

        valid_ids = {str(d["id"]) for d in docs}
        seen: set[str] = set()
        pairs: list[CandidatePair] = []
        recall_failures = 0
        last_err: Exception | None = None

        for doc in docs:
            doc_id = str(doc["id"])
            try:
                neighbors = self.find_similar(doc_id, top_m) or []
            except Exception as exc:  # 单篇召回失败不中止，最后按「全失败」判定
                recall_failures += 1
                last_err = exc
                _log.warning("graph.recall_failed doc=%s cause=%s", doc_id, exc)
                continue
            for nb in neighbors:
                nb_id, score = self._unpack_neighbor(nb)
                if nb_id is None or nb_id not in valid_ids or nb_id == doc_id:
                    continue
                if score < sim_threshold:
                    continue
                a, b = (doc_id, nb_id) if doc_id < nb_id else (nb_id, doc_id)
                key = f"{a}:{b}"
                if key in seen:
                    continue
                seen.add(key)
                pairs.append(CandidatePair(a, b, round(score, 4)))

        # 全部召回失败 = AI 服务整体不可用。必须中止，不能伪装成「没有关系」。
        if docs and recall_failures == len(docs):
            raise GraphExtractionError(
                "GRF005",
                "AI 服务不可用，未能生成文档关系。请检查 AI 设置或本地 embedding 模型是否已就绪",
                context={"docCount": len(docs), "recallFailures": recall_failures,
                         "cause": str(last_err) if last_err else "no neighbors"},
            )

        # 确定性排序：相似度降序 → key 升序。断点续传必须能重建同一计划。
        pairs.sort(key=lambda p: (-p.similarity, p.key))
        truncated = len(pairs) > max_pairs
        if truncated:
            pairs = pairs[:max_pairs]

        by_doc: dict[str, list[CandidatePair]] = {}
        for p in pairs:
            by_doc.setdefault(p.doc_id_a, []).append(p)
            by_doc.setdefault(p.doc_id_b, []).append(p)
        units = [{"docId": k, "pairs": v} for k, v in sorted(by_doc.items())]

        note = ""
        if truncated:
            note = f"候选对超出 maxPairs={max_pairs}，已按相似度截断（真实成本保护，非全量）"
        elif not pairs:
            note = "向量召回完成但没有候选对达到相似度阈值，未生成任何关系"
        elif recall_failures:
            note = f"{recall_failures} 篇文档向量召回失败，已跳过"

        return CandidatePlan(
            pairs=pairs, units=units, total_pairs=len(pairs),
            recall_failures=recall_failures, doc_count=len(docs),
            degraded=bool(recall_failures), truncated=truncated, note=note,
        )

    @staticmethod
    def _unpack_neighbor(nb: Any) -> tuple[str | None, float]:
        if isinstance(nb, dict):
            raw_id = nb.get("docId", nb.get("doc_id"))
            raw_score = nb.get("score", 0.0)
        elif isinstance(nb, (list, tuple)) and len(nb) >= 2:
            raw_id, raw_score = nb[0], nb[1]
        else:
            return None, -1.0
        try:
            return str(raw_id), float(raw_score)
        except (TypeError, ValueError):
            return None, -1.0

    # ── Phase 2 ────────────────────────────────────────────────────────────
    def judge_pair(
        self, pair: CandidatePair, min_confidence: float = 0.5,
        task_id: str | None = None,
    ) -> JudgementOutcome:
        doc_a = self.get_doc(pair.doc_id_a)
        doc_b = self.get_doc(pair.doc_id_b)
        if doc_a is None or doc_b is None:
            return JudgementOutcome(None, "missing_doc")

        text_a = self._truncate(str(doc_a.get("text") or ""), self.max_chars)
        text_b = self._truncate(str(doc_b.get("text") or ""), self.max_chars)
        if not text_a.strip() or not text_b.strip():
            return JudgementOutcome(None, "empty_text")

        if self.token_estimate(text_a + text_b) > self.max_tokens:
            return JudgementOutcome(None, "token_limit")

        system, user = build_relation_judgment_prompt(
            str(doc_a.get("name") or pair.doc_id_a), text_a,
            str(doc_b.get("name") or pair.doc_id_b), text_b,
        )
        try:
            raw = self.llm_chat(system, user)
        except Exception as exc:
            _log.warning("graph.llm_failed pair=%s cause=%s", pair.key, exc)
            return JudgementOutcome(None, "llm_unavailable")
        if raw is None or not str(raw).strip():
            return JudgementOutcome(None, "llm_unavailable")

        judgement = self.parse_llm_response(str(raw))
        if judgement is None:
            return JudgementOutcome(None, "unparsable")
        if judgement.relation_type is None or is_no_relation(judgement.relation_type):
            return JudgementOutcome(None, "no_relation", raw_type=judgement.relation_type)

        normalized = normalize_relation_type(judgement.relation_type)
        fallback = normalized is None
        if fallback:
            # 词表外类型落 related 兜底（graphEnums.ts 的注释约定），
            # 同时保留原始值，绝不把模型自由发挥的字符串写进 relation_type。
            normalized = "related"
        confidence = max(0.0, min(1.0, judgement.confidence))
        if confidence < min_confidence:
            return JudgementOutcome(None, "below_threshold",
                                    raw_type=judgement.relation_type, fallback=fallback)

        directed = directed_for(normalized)
        source, target = pair.doc_id_a, pair.doc_id_b
        if not directed and source > target:
            source, target = target, source

        edge = PendingEdge(
            source_doc_id=source,
            target_doc_id=target,
            relation_type=normalized,
            relation_desc=judgement.description[:1024],
            confidence=round(confidence, 4),
            origin="ai",
            is_directed=bool(directed),
            source_task_id=task_id,
            similarity=pair.similarity,
            raw_relation_type=judgement.relation_type if fallback else None,
        )
        return JudgementOutcome(edge, "accepted",
                                raw_type=judgement.relation_type, fallback=fallback)

    def parse_llm_response(self, raw: str) -> RelationJudgement | None:
        """解析 LLM JSON。容忍 Markdown 代码块与前后废话，但绝不放宽字段类型。"""
        text = raw.strip()
        if text.startswith("```"):
            text = re.sub(r"^```[a-zA-Z]*\s*", "", text)
            text = re.sub(r"\s*```$", "", text)
        candidates = [text]
        m = _JSON_BLOCK.search(text)
        if m:
            candidates.append(m.group(0))
        obj: dict | None = None
        for cand in candidates:
            try:
                parsed = json.loads(cand)
            except (ValueError, TypeError):
                continue
            if isinstance(parsed, dict):
                obj = parsed
                break
        if obj is None:
            return None

        rtype = obj.get("relationType", obj.get("relation_type", obj.get("type")))
        if rtype is not None and not isinstance(rtype, str):
            return None
        conf_raw = obj.get("confidence", 0)
        try:
            confidence = float(conf_raw)
        except (TypeError, ValueError):
            confidence = 0.0
        desc = obj.get("description", obj.get("desc", obj.get("relationDesc", "")))
        if not isinstance(desc, str):
            desc = ""
        return RelationJudgement(
            relation_type=rtype,
            confidence=max(0.0, min(1.0, confidence)),
            description=desc[:1024],
        )

    @staticmethod
    def _truncate(text: str, max_chars: int) -> str:
        return text[:max_chars] if len(text) > max_chars else text


__all__ = [
    "GraphExtractionError", "CandidatePair", "CandidatePlan",
    "RelationJudgement", "PendingEdge", "JudgementOutcome",
    "RelationExtractService",
]

// src/server/ai-engine/services/CitationResolver.ts
import type { RetrievalHitDto, CitationDto } from '../dto/AiEngineDto';

/** 从 LLM 输出中提取 [[cid:xxx]] 引用 */
export function extractCitations(
  llmText: string,
  documentHits: RetrievalHitDto[],
): CitationDto[] {
  const regex = /\[\[cid:(\d+)]]/g;
  const seen = new Set<number>();
  const citations: CitationDto[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(llmText)) !== null) {
    const idx = parseInt(match[1], 10);
    if (seen.has(idx)) continue;
    seen.add(idx);

    const hitIndex = idx - 1; // cid_1 = index 0
    if (hitIndex < 0 || hitIndex >= documentHits.length) continue;

    const hit = documentHits[hitIndex];
    citations.push({
      citationId: `cid_${idx}`,
      chunkId: hit.chunkId,
      docId: hit.docId,
      text: hit.text,
      score: hit.score,
      pageNo: hit.pageNo,
      startOffset: hit.startOffset,
      endOffset: hit.endOffset,
    });
  }

  return citations;
}

/** 校验引用是否在 hits 中存在（返回无效引用列表） */
export function validateCitations(
  citations: CitationDto[],
  documentHits: RetrievalHitDto[],
): string[] {
  const hitChunkIds = new Set(documentHits.map((h) => h.chunkId));
  const invalid: string[] = [];

  for (const c of citations) {
    if (!hitChunkIds.has(c.chunkId)) {
      invalid.push(c.citationId);
    }
  }

  return invalid;
}

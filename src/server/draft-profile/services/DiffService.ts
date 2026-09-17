// src/server/draft-profile/services/DiffService.ts
import fs from 'node:fs';
import path from 'node:path';
import {
  BusinessError,
  ERROR_CODES,
  cacheService,
  type CacheService,
} from '../../common/index';
import { AIDraftRepository } from '../repositories/AIDraftRepository';
import type { DiffDto, DiffHunk, DiffLine, DiffStats, InlineDiffDto, InlineSegment } from '../dto/DiffDto';
import { DIFF_MAX_LINE_CHARS, DIFF_MAX_HUNKS, INLINE_MAX_LINE_CHARS, INLINE_MAX_PAIRS } from '../constants/draftLimits';

export class DiffService {
  public constructor(
    private readonly draftRepo: AIDraftRepository,
    private readonly docService: {
      getByIdOrThrow(docId: string): Promise<{ id: string; kbId: number; relPath: string }>;
    },
    private readonly kbService: {
      getByIdOrThrow(kbId: number): Promise<{ id: number; name: string }>;
    },
    private readonly cache: CacheService = cacheService,
  ) {}

  public async buildDiff(draftId: string): Promise<DiffDto> {
    const draft = await this.draftRepo.findByIdOrNull(draftId);
    if (!draft) {
      throw new BusinessError(ERROR_CODES.DPB404, { draftId });
    }

    const cacheKey = `diff:${draftId}`;
    const cached = this.cache.get<DiffDto>(cacheKey);
    if (cached) return cached;

    const kb = await this.kbService.getByIdOrThrow(Number(draft.kbId));
    const kbRoot = path.join(process.env.KB_DATA_DIR ?? 'data', kb.name);

    const originalAbs = path.join(kbRoot, ...draft.originalPath.split('/'));
    const draftAbs = path.join(kbRoot, ...draft.draftPath.split('/'));

    let oldContent = '';
    let newContent = '';
    try {
      oldContent = await fs.promises.readFile(originalAbs, 'utf-8');
    } catch {
      // original may have been deleted
    }
    try {
      newContent = await fs.promises.readFile(draftAbs, 'utf-8');
    } catch {
      throw new BusinessError(ERROR_CODES.DPB005, { draftId });
    }

    const hunks = this.computeLineDiff(oldContent, newContent);
    const stats: DiffStats = {
      added: hunks.reduce((s, h) => s + h.lines.filter((l) => l.type === 'add').length, 0),
      removed: hunks.reduce((s, h) => s + h.lines.filter((l) => l.type === 'remove').length, 0),
      unchanged: hunks.reduce((s, h) => s + h.lines.filter((l) => l.type === 'context').length, 0),
    };

    const result: DiffDto = { draftId, hunks, stats };
    this.cache.set(cacheKey, result, 60_000);
    return result;
  }

  public async buildInlineDiff(draftId: string, hunkIndex: number): Promise<InlineDiffDto> {
    const diff = await this.buildDiff(draftId);
    if (hunkIndex < 0 || hunkIndex >= diff.hunks.length) {
      throw new BusinessError(ERROR_CODES.DPP001, { hunkIndex });
    }

    const hunk = diff.hunks[hunkIndex];
    const segments: InlineSegment[] = [];
    let pairs = 0;

    for (const line of hunk.lines) {
      const truncated = line.content.length > INLINE_MAX_LINE_CHARS
        ? line.content.slice(0, INLINE_MAX_LINE_CHARS) + '…'
        : line.content;

      if (line.type === 'context') {
        segments.push({ type: 'equal', value: truncated });
      } else if (line.type === 'add') {
        segments.push({ type: 'insert', value: truncated });
      } else {
        segments.push({ type: 'delete', value: truncated });
      }

      pairs += 1;
      if (pairs >= INLINE_MAX_PAIRS) break;
    }

    return {
      draftId,
      hunkIndex,
      segments,
      oldLine: hunk.oldStart,
      newLine: hunk.newStart,
    };
  }

  private computeLineDiff(oldText: string, newText: string): DiffHunk[] {
    const oldLines = oldText.split('\n');
    const newLines = newText.split('\n');
    const hunks: DiffHunk[] = [];

    const maxLen = Math.max(oldLines.length, newLines.length);
    let hunkLines: DiffLine[] = [];
    let hunkStart = 0;
    let contextCount = 0;

    for (let i = 0; i < maxLen; i++) {
      const oldLine = i < oldLines.length ? oldLines[i] : undefined;
      const newLine = i < newLines.length ? newLines[i] : undefined;

      if (oldLine === newLine) {
        hunkLines.push({
          type: 'context',
          lineNumber: i + 1,
          content: this.truncateLine(oldLine ?? ''),
        });
        contextCount++;
      } else {
        if (hunkLines.length === 0) hunkStart = i + 1;
        if (oldLine !== undefined) {
          hunkLines.push({
            type: 'remove',
            lineNumber: i + 1,
            content: this.truncateLine(oldLine),
          });
        }
        if (newLine !== undefined) {
          hunkLines.push({
            type: 'add',
            lineNumber: i + 1,
            content: this.truncateLine(newLine),
          });
        }
        contextCount = 0;
      }

      if (hunkLines.length >= 50 || (contextCount >= 3 && hunkLines.length > 0) || i === maxLen - 1) {
        if (hunkLines.length > 0) {
          const removedCount = hunkLines.filter((l) => l.type === 'remove').length;
          const addedCount = hunkLines.filter((l) => l.type === 'add').length;
          hunks.push({
            oldStart: hunkStart,
            oldLines: removedCount,
            newStart: hunkStart,
            newLines: addedCount,
            lines: hunkLines,
          });
          hunkLines = [];
          contextCount = 0;
        }
      }

      if (hunks.length >= DIFF_MAX_HUNKS) break;
    }

    return hunks;
  }

  private truncateLine(line: string): string {
    return line.length > DIFF_MAX_LINE_CHARS ? line.slice(0, DIFF_MAX_LINE_CHARS) + '…' : line;
  }
}

// src/server/draft-profile/dto/DiffDto.ts

export interface DiffLine {
  type: 'add' | 'remove' | 'context';
  lineNumber: number | null;
  content: string;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffStats {
  added: number;
  removed: number;
  unchanged: number;
}

export interface DiffDto {
  draftId: string;
  hunks: DiffHunk[];
  stats: DiffStats;
}

export interface InlineSegment {
  type: 'equal' | 'insert' | 'delete';
  value: string;
}

export interface InlineDiffDto {
  draftId: string;
  hunkIndex: number;
  segments: InlineSegment[];
  oldLine: number | null;
  newLine: number | null;
}

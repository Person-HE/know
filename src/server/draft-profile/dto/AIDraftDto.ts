// src/server/draft-profile/dto/AIDraftDto.ts
import type { AIDraft } from '../models/AIDraft';

export interface AIDraftDto {
  id: string;
  kbId: string;
  targetDocId: string;
  draftPath: string;
  draftFormat: string;
  originalHash: string;
  originalPath: string;
  instruction: string;
  status: string;
  backupPath: string | null;
  manualActionRequired: boolean;
  confirmedAt: string | null;
  rejectedAt: string | null;
  targetDocExists: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConfirmResultDto {
  draftId: string;
  status: 'confirmed' | 'confirmed_sidecar';
  backupPath: string | null;
  manualActionRequired: boolean;
}

export interface RejectResultDto {
  draftId: string;
  status: 'rejected';
}

export interface PendingCountDto {
  count: number;
}

export function toAIDraftDto(model: AIDraft, targetDocExists = true): AIDraftDto {
  return {
    id: model.id,
    kbId: model.kbId,
    targetDocId: model.targetDocId,
    draftPath: model.draftPath,
    draftFormat: model.draftFormat,
    originalHash: model.originalHash,
    originalPath: model.originalPath,
    instruction: model.instruction,
    status: model.status,
    backupPath: model.backupPath,
    manualActionRequired: model.manualActionRequired === 1,
    confirmedAt: model.confirmedAt ? model.confirmedAt.toISOString() : null,
    rejectedAt: model.rejectedAt ? model.rejectedAt.toISOString() : null,
    targetDocExists,
    createdAt: model.createdAt.toISOString(),
    updatedAt: model.updatedAt.toISOString(),
  };
}

// src/server/draft-profile/services/CognitionService.ts
import {
  BusinessError,
  ERROR_CODES,
  eventBus,
  type EventBus,
  type Paginated,
  type PaginationQuery,
  logger,
} from '../../common/index';
import { CognitionLogRepository } from '../repositories/CognitionLogRepository';
import { UserProfileRepository } from '../repositories/UserProfileRepository';
import type { CognitionLogDto, CognitionExtra, FollowUpRound, FollowUpDto } from '../dto/CognitionDto';
import { renderPrompt } from '../constants/promptTemplates';
import { FOLLOW_UP_MAX_ROUNDS } from '../constants/draftLimits';

export class CognitionService {
  public constructor(
    private readonly cognitionRepo: CognitionLogRepository,
    private readonly chatService: {
      chat(prompt: string): Promise<string>;
    },
    private readonly embeddingService: {
      embed(text: string): Promise<string>;
      remove?(vectorId: string): void;
    } | null,
    private readonly profileRepo: UserProfileRepository,
    private readonly bus: EventBus = eventBus,
  ) {}

  public async createLog(input: { content: string }): Promise<{ log: CognitionLogDto; followUp: FollowUpDto | null }> {
    const profile = await this.profileRepo.getSingleton();
    const tags = JSON.parse(profile.tags) as string[];

    const prompt = renderPrompt('cognition_question', {
      content: input.content,
      tags: tags.join(', '),
      transcript: '（暂无，这是第一轮追问）',
    });

    let followUpQuestion: string | null = null;
    try {
      followUpQuestion = await this.chatService.chat(prompt);
    } catch (err) {
      logger.warn({ err }, '生成追问失败（非致命）');
    }

    const transcript: FollowUpRound[] = [];
    if (followUpQuestion) {
      transcript.push({
        role: 'assistant',
        content: followUpQuestion,
        timestamp: new Date().toISOString(),
      });
    }

    let vectorId: string | null = null;
    if (this.embeddingService) {
      try {
        vectorId = await this.embeddingService.embed(input.content);
      } catch (err) {
        logger.warn({ err }, '向量化认知记录失败（非致命）');
      }
    }

    const log = await this.cognitionRepo.createLog({
      content: input.content,
      aiExtra: '{}',
      followUpTranscript: JSON.stringify(transcript),
      vectorId,
    });

    this.bus.publish('cognition.created', {
      cogId: log.id,
      occurredAt: new Date().toISOString(),
    });

    const followUp: FollowUpDto | null = followUpQuestion ? {
      cogId: log.id,
      question: followUpQuestion,
      roundsUsed: 1,
      maxRounds: FOLLOW_UP_MAX_ROUNDS,
    } : null;

    return { log: this.toDto(log), followUp };
  }

  public async answerFollowUp(input: {
    cogId: string;
    answer: string;
  }): Promise<{ log: CognitionLogDto; followUp: FollowUpDto | null }> {
    const log = await this.cognitionRepo.findByIdOrNull(input.cogId);
    if (!log) {
      throw new BusinessError(ERROR_CODES.DPB404, { cogId: input.cogId });
    }

    const transcript: FollowUpRound[] = JSON.parse(log.followUpTranscript) as FollowUpRound[];
    transcript.push({
      role: 'user',
      content: input.answer,
      timestamp: new Date().toISOString(),
    });

    const currentRounds = transcript.filter((r) => r.role === 'user').length;

    // 同步内存模型，避免返回的 log 仍是更新前的快照
    const syncLocalModel = () => {
      log.followUpTranscript = JSON.stringify(transcript);
      log.followUpRounds = currentRounds;
    };

    if (currentRounds >= FOLLOW_UP_MAX_ROUNDS) {
      await this.cognitionRepo.updateFollowUp(
        input.cogId,
        JSON.stringify(transcript),
        currentRounds,
      );

      this.bus.publish('cognition.followup.completed', {
        cogId: input.cogId,
        rounds: currentRounds,
        occurredAt: new Date().toISOString(),
      });

      syncLocalModel();
      return { log: this.toDto(log), followUp: null };
    }

    const profile = await this.profileRepo.getSingleton();
    const tags = JSON.parse(profile.tags) as string[];
    const historyStr = transcript.map((r) => `${r.role}: ${r.content}`).join('\n');
    // 传入已有对话，否则模型每轮看到同样的 prompt，会重复问同一个问题
    const prompt = renderPrompt('cognition_question', {
      content: log.content,
      tags: tags.join(', '),
      transcript: historyStr,
    });

    let nextQuestion: string | null = null;
    try {
      nextQuestion = await this.chatService.chat(prompt);
    } catch (err) {
      logger.warn({ err }, '生成追问失败');
    }

    if (nextQuestion) {
      transcript.push({
        role: 'assistant',
        content: nextQuestion,
        timestamp: new Date().toISOString(),
      });
    }

    await this.cognitionRepo.updateFollowUp(
      input.cogId,
      JSON.stringify(transcript),
      currentRounds,
    );

    const followUp: FollowUpDto | null = nextQuestion ? {
      cogId: input.cogId,
      question: nextQuestion,
      roundsUsed: currentRounds + 1,
      maxRounds: FOLLOW_UP_MAX_ROUNDS,
    } : null;

    syncLocalModel();
    return { log: this.toDto(log), followUp };
  }

  public async listLogs(query: PaginationQuery): Promise<Paginated<CognitionLogDto>> {
    const result = await this.cognitionRepo.findPaginated(query);
    return {
      ...result,
      items: result.items.map((m) => this.toDto(m)),
    };
  }

  public async deleteLog(id: string): Promise<{ deleted: boolean }> {
    const log = await this.cognitionRepo.findByIdOrNull(id);
    if (!log) {
      throw new BusinessError(ERROR_CODES.DPB404, { cogId: id });
    }

    await this.cognitionRepo.delete({ where: { id } });

    // 同步清理向量，避免孤儿向量残留（缺陷 P3-1）
    if (this.embeddingService?.remove && log.vectorId) {
      this.embeddingService.remove(log.vectorId);
    }

    this.bus.publish('cognition.deleted', {
      cogId: id,
      occurredAt: new Date().toISOString(),
    });

    return { deleted: true };
  }

  private toDto(model: import('../models/CognitionLog').CognitionLog): CognitionLogDto {
    const aiExtra = JSON.parse(model.aiExtra) as CognitionExtra;
    // 追问记录以裸数组落库；兼容历史行的 { rounds: [...] } 形态
    const parsedTranscript = JSON.parse(model.followUpTranscript) as
      | FollowUpRound[]
      | { rounds: FollowUpRound[] }
      | null;
    const followUpTranscript: FollowUpRound[] = Array.isArray(parsedTranscript)
      ? parsedTranscript
      : (parsedTranscript?.rounds ?? []);

    const asCategory = (v: string): CognitionLogDto['category'] =>
      (['experience', 'method', 'viewpoint', 'reasoning', 'summary'] as const).includes(v as CognitionLogDto['category'])
        ? (v as CognitionLogDto['category'])
        : 'viewpoint';
    const asDomain = (v: string): CognitionLogDto['domain'] =>
      (['tech', 'work', 'study', 'creation', 'life', 'social', 'health', 'finance', 'self', 'ai'] as const).includes(
        v as CognitionLogDto['domain'],
      )
        ? (v as CognitionLogDto['domain'])
        : 'self';
    const asSource = (v: string): CognitionLogDto['source'] =>
      (['manual', 'conversation', 'document', 'feedback', 'cross_app', 'capture'] as const).includes(
        v as CognitionLogDto['source'],
      )
        ? (v as CognitionLogDto['source'])
        : 'manual';

    return {
      id: model.id,
      content: model.content,
      aiExtra,
      followUpRounds: model.followUpRounds,
      followUpTranscript,
      vectorId: model.vectorId,
      source: asSource(model.source),
      category: asCategory(model.category),
      domain: asDomain(model.domain),
      topicId: model.topicId,
      confirmedAt: model.confirmedAt ? model.confirmedAt.toISOString() : null,
      createdAt: model.createdAt.toISOString(),
      updatedAt: model.updatedAt.toISOString(),
    };
  }
}

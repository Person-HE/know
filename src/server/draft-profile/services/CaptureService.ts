// src/server/draft-profile/services/CaptureService.ts
import {
  BusinessError,
  ERROR_CODES,
  eventBus,
  type EventBus,
  type Paginated,
  type PaginationQuery,
  logger,
} from '../../common/index';
import type { CognitionLogRepository } from '../repositories/CognitionLogRepository';
import type { ProfileCoverageRepository } from '../repositories/ProfileCoverageRepository';
import type { CognitionTopicRepository } from '../repositories/CognitionTopicRepository';
import type { UserProfileRepository } from '../repositories/UserProfileRepository';
import type { CognitionLog } from '../models/CognitionLog';
import type { CognitionTopic } from '../models/CognitionTopic';
import {
  COGNITION_CATEGORIES,
  COGNITION_DOMAINS,
  COGNITION_SOURCES,
  type CognitionCategory,
  type CognitionDomain,
  type CognitionSource,
  type TopicStatus,
} from '../models/enums';
import type {
  CaptureResultDto,
  CognitionDraftDto,
  CognitionLogDto,
  CognitionExtra,
  CoverageDto,
  CoverageViewDto,
  FollowUpRound,
  RefineResultDto,
} from '../dto/CognitionDto';
import type { CognitionTopicDto } from '../dto/CognitionDto';
import { renderPrompt } from '../constants/promptTemplates';
import { FOLLOW_UP_MAX_ROUNDS } from '../constants/draftLimits';

/** 主题册收拢阈值：碎片数达到后自动置 consolidated */
const TOPIC_CONSOLIDATE_THRESHOLD = 3;
/** thinness 阈值：>= 视为单薄待补 */
const THINNESS_THRESHOLD = 0.5;

interface WakeJson {
  question?: string;
  category?: string;
  domain?: string;
}

interface CondenseJson {
  process?: string[] | string;
  experience_narrative?: string | null;
  reusable_method?: string[] | string;
  claim?: string | null;
  evidence?: string[] | string;
  boundary?: string | null;
  persona_phrasing?: string | null;
  summary?: string | null;
  themes?: string[] | string;
  insights?: string[] | string;
}

/** 从 LLM 输出中安全地截取第一个 JSON 块并解析，失败返回 null */
function extractJson<T>(raw: string): T | null {
  if (!raw) return null;
  try {
    const cleaned =
      raw.indexOf('{') >= 0 || raw.indexOf('[') >= 0 ? raw.trim() : '';
    const text = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const start = text.search(/[[{]/);
    if (start < 0) return null;
    // 粗略匹配成对括号，尽量截到可信的 JSON 结尾
    const stack: string[] = [];
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (ch === '[' || ch === '{') stack.push(ch);
      else if (ch === ']' || ch === '}') {
        const top = stack.pop();
        if (!top) return null;
        if ((ch === ']' && top !== '[') || (ch === '}' && top !== '{')) return null;
        if (stack.length === 0) {
          const candidate = text.slice(start, i + 1);
          return JSON.parse(candidate) as T;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

function toArray(v: string[] | string | undefined): string[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) return v.split('\n').map((s) => s.trim()).filter(Boolean);
  return [];
}

function asCategory(v: unknown): CognitionCategory {
  return typeof v === 'string' && (COGNITION_CATEGORIES as readonly string[]).includes(v)
    ? (v as CognitionCategory)
    : 'viewpoint';
}

function asDomain(v: unknown): CognitionDomain {
  return typeof v === 'string' && (COGNITION_DOMAINS as readonly string[]).includes(v)
    ? (v as CognitionDomain)
    : 'self';
}

function asSource(v: unknown): CognitionSource {
  return typeof v === 'string' && (COGNITION_SOURCES as readonly string[]).includes(v)
    ? (v as CognitionSource)
    : 'manual';
}

export class CaptureService {
  public constructor(
    private readonly cognitionRepo: CognitionLogRepository,
    private readonly coverageRepo: ProfileCoverageRepository,
    private readonly topicRepo: CognitionTopicRepository,
    private readonly profileRepo: UserProfileRepository,
    private readonly chatService: {
      chat(prompt: string): Promise<string>;
    },
    private readonly embeddingService: {
      embed(text: string): Promise<string>;
      remove?(vectorId: string): void;
    } | null,
    private readonly bus: EventBus = eventBus,
  ) {}

  // ── 线索唤醒（提问器） ───────────────────────────────────────────────
  public async capture(input: { clue: string; source?: string }): Promise<CaptureResultDto> {
    const profile = await this.profileRepo.getSingleton();
    const tags = JSON.parse(profile.tags) as string[];
    const prompt = renderPrompt('cognition_wake', {
      clue: input.clue,
      tags: tags.join(', '),
    });

    let raw: string;
    try {
      raw = await this.chatService.chat(prompt);
    } catch (err) {
      throw new BusinessError(ERROR_CODES.DPF003, {
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    const parsed = extractJson<WakeJson>(raw);
    const question = (parsed?.question ?? raw).trim();
    if (!question) {
      throw new BusinessError(ERROR_CODES.DPP003, { reason: '唤醒器未产出引导问题' });
    }
    const category = asCategory(parsed?.category);
    const domain = asDomain(parsed?.domain);
    const source = asSource(input.source ?? 'capture');

    const transcript: FollowUpRound[] = [{ role: 'assistant', content: question, timestamp: new Date().toISOString() }];
    const aiExtra: CognitionExtra = {
      meta: { source, category, domain },
      summary: input.clue,
    };

    const log = await this.cognitionRepo.createLog({
      content: input.clue,
      aiExtra: JSON.stringify(aiExtra),
      followUpTranscript: JSON.stringify(transcript),
      source,
      category,
      domain,
      confirmedAt: null,
    });

    this.bus.publish('cognition.draft_created', {
      cogId: log.id,
      category,
      domain,
      occurredAt: new Date().toISOString(),
    });

    return { traceId: log.id, question, category, domain };
  }

  // ── 追问器：逐轮逼 boundary/evidence/phrasing，done 时产出草稿 ─────────
  public async refine(input: { cogId: string; answer: string; goal?: 'boundary' | 'evidence' | 'phrasing' | 'done' }): Promise<RefineResultDto> {
    const log = await this.cognitionRepo.findByIdOrNull(input.cogId);
    if (!log) throw new BusinessError(ERROR_CODES.DPB404, { cogId: input.cogId });
    if (log.confirmedAt) throw new BusinessError(ERROR_CODES.DPB409, { cogId: input.cogId });

    const transcript: FollowUpRound[] = JSON.parse(log.followUpTranscript) as FollowUpRound[];
    transcript.push({ role: 'user', content: input.answer, timestamp: new Date().toISOString() });
    const userRounds = transcript.filter((r) => r.role === 'user').length;

    const historyStr = transcript.map((r) => `${r.role}: ${r.content}`).join('\n');
    const goal = input.goal ?? 'boundary';

    // 达到轮数上限或目标为 done：直接精炼成一则候选认知（待确认）
    if (goal === 'done' || userRounds >= FOLLOW_UP_MAX_ROUNDS) {
      const draft = await this.createDraft(log, historyStr);
      return { nextQuestion: null, goal: 'done', draft };
    }

    const profile = await this.profileRepo.getSingleton();
    const tags = JSON.parse(profile.tags) as string[];
    const followPrompt = renderPrompt('cognition_question', {
      content: log.content,
      tags: tags.join(', '),
      transcript: historyStr,
    });

    let nextQuestion: string | null = null;
    try {
      nextQuestion = await this.chatService.chat(followPrompt);
    } catch (err) {
      logger.warn({ err }, '生成追问失败（非致命）');
    }
    if (nextQuestion) {
      transcript.push({ role: 'assistant', content: nextQuestion, timestamp: new Date().toISOString() });
    }

    await this.cognitionRepo.updateFollowUp(input.cogId, JSON.stringify(transcript), userRounds);

    if (userRounds >= FOLLOW_UP_MAX_ROUNDS) {
      this.bus.publish('cognition.followup.completed', {
        cogId: input.cogId,
        rounds: userRounds,
        occurredAt: new Date().toISOString(),
      });
    }

    return { nextQuestion, goal, draft: null };
  }

  /** 提炼器：把某条认知的多轮对话浓缩成"人格向量"候选草稿（confirmed_at=null） */
  public async createDraft(
    cogIdOrLog: string | CognitionLog,
    historyOverride?: string,
  ): Promise<CognitionDraftDto> {
    const log =
      typeof cogIdOrLog === 'string'
        ? await this.cognitionRepo.findByIdOrNull(cogIdOrLog)
        : cogIdOrLog;
    if (!log)
      throw new BusinessError(ERROR_CODES.DPB404, {
        cogId: typeof cogIdOrLog === 'string' ? cogIdOrLog : cogIdOrLog.id,
      });

    const transcript: FollowUpRound[] = JSON.parse(log.followUpTranscript) as FollowUpRound[];
    const historyStr = historyOverride ?? transcript.map((r) => `${r.role}: ${r.content}`).join('\n');

    const prompt = renderPrompt('cognition_condense', {
      content: log.content,
      transcript: historyStr,
    });

    let parsed: CondenseJson;
    try {
      const raw = await this.chatService.chat(prompt);
      parsed = extractJson<CondenseJson>(raw) ?? {};
    } catch (err) {
      throw new BusinessError(ERROR_CODES.DPF003, {
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    const existing = JSON.parse(log.aiExtra) as CognitionExtra;
    const claim = parsed.claim?.trim() || undefined;
    const boundary = parsed.boundary?.trim() || undefined;
    const persona = parsed.persona_phrasing?.trim() || undefined;
    const summary = parsed.summary?.trim() || existing.summary || log.content;
    const themes = toArray(parsed.themes);
    const insights = toArray(parsed.insights);
    const evidence = toArray(parsed.evidence);
    // 四层并列：过程 / 经历 / 经验 / 认知；缺省时保留原文线索，避免过程被挤掉
    const process = toArray(parsed.process);
    const experienceNarrative = parsed.experience_narrative?.trim() || undefined;
    const reusableMethod = toArray(parsed.reusable_method);

    const aiExtra: CognitionExtra = {
      ...existing,
      process: process.length ? process : existing.process ?? [log.content],
      experience_narrative: experienceNarrative || existing.experience_narrative || log.content,
      reusable_method: reusableMethod.length ? reusableMethod : existing.reusable_method,
      claim,
      boundary,
      persona_phrasing: persona,
      summary,
      themes: themes.length ? themes : existing.themes,
      insights: insights.length ? insights : existing.insights,
      evidence,
    };

    await this.cognitionRepo.update(
      { aiExtra: JSON.stringify(aiExtra), followUpRounds: log.followUpRounds },
      { where: { id: log.id } },
    );

    this.bus.publish('cognition.draft_created', {
      cogId: log.id,
      category: log.category,
      domain: log.domain,
      occurredAt: new Date().toISOString(),
    });

    return {
      cogId: log.id,
      process: aiExtra.process ?? [],
      experience_narrative: aiExtra.experience_narrative ?? null,
      reusable_method: aiExtra.reusable_method ?? [],
      claim: claim ?? null,
      evidence,
      boundary: boundary ?? null,
      persona_phrasing: persona ?? null,
      summary: summary ?? null,
    };
  }

  /** 确认入库：向量化 + 置确认态 + 刷新覆盖矩阵 + 事件 */
  public async confirmDraft(cogId: string): Promise<CognitionLogDto> {
    const log = await this.cognitionRepo.findByIdOrNull(cogId);
    if (!log) throw new BusinessError(ERROR_CODES.DPB404, { cogId });
    if (log.confirmedAt) throw new BusinessError(ERROR_CODES.DPB409, { cogId });

    let vectorId: string | null = log.vectorId;
    if (this.embeddingService) {
      try {
        vectorId = await this.embeddingService.embed(log.content);
      } catch (err) {
        logger.warn({ err }, '向量化认知失败（非致命）');
      }
    }

    await this.cognitionRepo.confirmLog(cogId, vectorId);
    const itemCount = await this.countConfirmed(log.category, log.domain);

    this.bus.publish('cognition.confirmed', {
      cogId,
      category: log.category,
      domain: log.domain,
      occurredAt: new Date().toISOString(),
    });
    this.bus.publish('coverage.updated', {
      category: log.category,
      domain: log.domain,
      itemCount,
      occurredAt: new Date().toISOString(),
    });

    const updated = (await this.cognitionRepo.findByIdOrNull(cogId))!;
    return this.toCognitionDto(updated);
  }

  /** 拒绝：永久移除该候选认知 */
  public async rejectDraft(cogId: string, reason?: string): Promise<{ deleted: boolean }> {
    const log = await this.cognitionRepo.findByIdOrNull(cogId);
    if (!log) throw new BusinessError(ERROR_CODES.DPB404, { cogId });
    await this.cognitionRepo.delete({ where: { id: cogId } });
    // 同步清理向量，避免孤儿向量残留（缺陷 P3-1）
    if (this.embeddingService?.remove && log.vectorId) {
      this.embeddingService.remove(log.vectorId);
    }
    if (reason) logger.info({ cogId, reason }, '拒绝认知并记录回炉理由');
    this.bus.publish('cognition.deleted', { cogId, occurredAt: new Date().toISOString() });
    return { deleted: true };
  }

  // ── 覆盖矩阵 ──────────────────────────────────────────────────────────
  public async getCoverageView(): Promise<CoverageViewDto> {
    const { entries, toFill, thin } = await this.buildCoverageView();
    return { entries, toFill, thin };
  }

  /** 缺口分析：重聚类（实质为按确认统计重建），返回待补建议 */
  public async cluster(): Promise<{ toFill: { category: CognitionCategory; domain: CognitionDomain }[]; thin: { category: CognitionCategory; domain: CognitionDomain }[] }> {
    try {
      const { toFill, thin } = await this.buildCoverageView();
      return { toFill, thin };
    } catch (err) {
      throw new BusinessError(ERROR_CODES.DPF005, {
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async countConfirmed(category: string, domain: string): Promise<number> {
    const rows = await this.cognitionRepo.countConfirmedByCoverage();
    return rows.find((r) => r.category === category && r.domain === domain)?.count ?? 1;
  }

  private async buildCoverageView(): Promise<CoverageViewDto> {
    const counts = new Map<string, number>();
    const rows = await this.cognitionRepo.countConfirmedByCoverage();
    for (const r of rows) counts.set(`${r.category}|${r.domain}`, r.count);

    const map = await this.coverageRepo.allAsMap();
    const entries: CoverageDto[] = [];
    const toFill: { category: CognitionCategory; domain: CognitionDomain }[] = [];
    const thin: { category: CognitionCategory; domain: CognitionDomain }[] = [];

    for (const category of COGNITION_CATEGORIES) {
      for (const domain of COGNITION_DOMAINS) {
        const itemCount = counts.get(`${category}|${domain}`) ?? 0;
        const stored = map.get(`${category}|${domain}`);
        const thinness = itemCount === 0 ? 1 : stored && stored.thinness > 0 ? stored.thinness : Math.round(Math.min(1, (3 - itemCount) / 3) * 100) / 100;
        entries.push({ category, domain, itemCount, thinness });
        if (itemCount === 0) toFill.push({ category, domain });
        else if (thinness >= THINNESS_THRESHOLD) thin.push({ category, domain });
      }
    }

    return { entries, toFill, thin };
  }

  // ── 主题册 ─────────────────────────────────────────────────────────────
  public async listTopics(query: PaginationQuery, status?: TopicStatus): Promise<Paginated<CognitionTopicDto>> {
    const result = await this.topicRepo.findPaginated(query, status);
    return { ...result, items: result.items.map((t) => this.toTopicDto(t)) };
  }

  public async createTopic(title: string): Promise<CognitionTopicDto> {
    const topic = await this.topicRepo.createTopic(title);
    return this.toTopicDto(topic);
  }

  /** 归并碎片进主题册：LLM 生成有序结构 + 碎片 topic_id 归属 */
  public async mergeTopic(topicId: string, cogIds: string[]): Promise<CognitionTopicDto> {
    const topic = await this.topicRepo.findByIdOrNull(topicId);
    if (!topic) throw new BusinessError(ERROR_CODES.DPB404, { topicId });

    const cogs = await this.cognitionRepo.findAllByIds(cogIds);
    // 喂给 LLM 的碎片带上四层信息，避免主题结构只看到 content 一句
    const pieces = cogs
      .map((c) => {
        const extra = JSON.parse(c.aiExtra) as CognitionExtra;
        const layers: string[] = [`【原文】${c.content}`];
        if (extra.process?.length) layers.push(`【过程】${extra.process.join('；')}`);
        if (extra.experience_narrative) layers.push(`【经历】${extra.experience_narrative}`);
        if (extra.reusable_method?.length) layers.push(`【经验】${extra.reusable_method.join('；')}`);
        if (extra.claim) layers.push(`【观点】${extra.claim}`);
        if (extra.boundary) layers.push(`【边界】${extra.boundary}`);
        if (extra.persona_phrasing) layers.push(`【表达】${extra.persona_phrasing}`);
        return layers.join('\n');
      })
      .join('\n---\n');
    let sortOrder = JSON.parse(topic.sortOrder) as string[];
    if (pieces) {
      try {
        const raw = await this.chatService.chat(renderPrompt('cognition_merge', { pieces }));
        const parsed = extractJson<string[]>(raw);
        if (parsed && parsed.length) sortOrder = parsed;
      } catch (err) {
        logger.warn({ err }, '主题收拢 LLM 生成失败，沿用既有结构');
      }
    }

    for (const cog of cogs) {
      await this.cognitionRepo.setTopic(cog.id, topicId);
    }

    const pieceCount = cogs.length;
    const status: TopicStatus =
      pieceCount >= TOPIC_CONSOLIDATE_THRESHOLD ? 'consolidated' : topic.status;

    const persisted = await this.persistMerge(topic, JSON.stringify(sortOrder), pieceCount, status);

    if (persisted.status === 'consolidated' && topic.status !== 'consolidated') {
      this.bus.publish('cognition.topic_completed', { topicId, occurredAt: new Date().toISOString() });
    }
    return this.toTopicDto(persisted);
  }

  private async persistMerge(
    topic: CognitionTopic,
    sortOrder: string,
    pieceCount: number,
    status: TopicStatus,
  ): Promise<CognitionTopic> {
    const instance = await this.topicRepo.findByIdOrNull(topic.id);
    if (!instance) return topic;
    instance.sortOrder = sortOrder;
    instance.pieceCount = Math.max(pieceCount, instance.pieceCount);
    if (status !== instance.status) instance.status = status;
    instance.updatedAt = new Date();
    try {
      await instance.save();
    } catch (err) {
      logger.warn({ err }, '持久化主题册顺序失败');
    }
    return instance;
  }

  // ── DTO ────────────────────────────────────────────────────────────────
  private toCognitionDto(model: CognitionLog): CognitionLogDto {
    const aiExtra = JSON.parse(model.aiExtra) as CognitionExtra;
    return {
      id: model.id,
      content: model.content,
      aiExtra,
      followUpRounds: model.followUpRounds,
      followUpTranscript: JSON.parse(model.followUpTranscript) as FollowUpRound[],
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

  private toTopicDto(model: CognitionTopic): CognitionTopicDto {
    let sortOrder: string[] = [];
    try {
      const parsed = JSON.parse(model.sortOrder);
      sortOrder = Array.isArray(parsed) ? parsed : [];
    } catch {
      sortOrder = [];
    }
    return {
      id: model.id,
      title: model.title,
      sortOrder,
      pieceCount: model.pieceCount,
      status: model.status as TopicStatus,
      createdAt: model.createdAt.toISOString(),
      updatedAt: model.updatedAt.toISOString(),
    };
  }
}

export type { RefineResultDto };
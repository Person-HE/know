// src/server/draft-profile/services/UserProfileService.ts
import {
  BusinessError,
  ERROR_CODES,
  eventBus,
  type EventBus,
  logger,
} from '../../common/index';
import { UserProfileRepository } from '../repositories/UserProfileRepository';
import { UserProfile } from '../models/UserProfile';
import {
  type UserProfileDto,
  type OnboardingStateDto,
  type ProfilePreferences,
  type OnboardingRound,
} from '../dto/UserProfileDto';
import type { OnboardingState } from '../models/enums';
import { renderPrompt } from '../constants/promptTemplates';
import { FOLLOW_UP_MAX_ROUNDS } from '../constants/draftLimits';

export class UserProfileService {
  public constructor(
    private readonly profileRepo: UserProfileRepository,
    private readonly chatService: {
      chat(prompt: string): Promise<string>;
    },
    private readonly embeddingService: {
      embed(text: string): Promise<string>;
    } | null,
    private readonly bus: EventBus = eventBus,
  ) {}

  public async getProfile(): Promise<UserProfileDto> {
    const profile = await this.profileRepo.getSingleton();
    return this.toDto(profile);
  }

  public async startOnboarding(input?: { maxRounds?: number }): Promise<{ profile: UserProfileDto; question: string }> {
    const profile = await this.profileRepo.getSingleton();

    if (profile.onboardingDone === 1) {
      throw new BusinessError(ERROR_CODES.DPB001, { reason: 'onboarding 已完成' });
    }

    const maxRounds = input?.maxRounds ?? profile.onboardingMaxRounds;
    const tags = JSON.parse(profile.tags) as string[];

    const prompt = renderPrompt('profile_question', {
      history: '',
      tags: tags.join(', '),
    });

    let question: string;
    try {
      question = await this.chatService.chat(prompt);
    } catch (err) {
      logger.warn({ err }, '生成 onboarding 问题失败');
      throw new BusinessError(ERROR_CODES.DPF003, { reason: 'AI 生成失败' });
    }

    const transcript: OnboardingRound[] = [
      {
        role: 'assistant',
        content: question,
        timestamp: new Date().toISOString(),
      },
    ];

    await this.profileRepo.updateSingleton({
      onboardingDone: 0,
      onboardingMaxRounds: maxRounds,
      onboardingTranscript: JSON.stringify(transcript),
    });

    this.bus.publish('profile.onboarding.started', {
      occurredAt: new Date().toISOString(),
    });

    const updated = await this.profileRepo.getSingleton();
    return { profile: this.toDto(updated), question };
  }

  public async submitRound(input: { answer: string }): Promise<{ profile: UserProfileDto; question: string | null; done: boolean }> {
    const profile = await this.profileRepo.getSingleton();

    if (profile.onboardingDone === 1) {
      throw new BusinessError(ERROR_CODES.DPB001, { reason: 'onboarding 已完成' });
    }

    const transcript: OnboardingRound[] = JSON.parse(profile.onboardingTranscript) as OnboardingRound[];
    transcript.push({
      role: 'user',
      content: input.answer,
      timestamp: new Date().toISOString(),
    });

    const currentRounds = transcript.filter((r) => r.role === 'user').length;
    const maxRounds = profile.onboardingMaxRounds;

    if (currentRounds >= maxRounds) {
      await this.profileRepo.updateSingleton({
        onboardingDone: 1,
        onboardingTranscript: JSON.stringify(transcript),
      });

      this.bus.publish('profile.onboarding.completed', {
        occurredAt: new Date().toISOString(),
      });

      const updated = await this.profileRepo.getSingleton();
      return { profile: this.toDto(updated), question: null, done: true };
    }

    const tags = JSON.parse(profile.tags) as string[];
    const historyStr = transcript.map((r) => `${r.role}: ${r.content}`).join('\n');
    const prompt = renderPrompt('profile_question', {
      history: historyStr,
      tags: tags.join(', '),
    });

    let question: string;
    try {
      question = await this.chatService.chat(prompt);
    } catch (err) {
      logger.warn({ err }, '生成 onboarding 问题失败');
      throw new BusinessError(ERROR_CODES.DPF003, { reason: 'AI 生成失败' });
    }

    transcript.push({
      role: 'assistant',
      content: question,
      timestamp: new Date().toISOString(),
    });

    await this.profileRepo.updateSingleton({
      onboardingTranscript: JSON.stringify(transcript),
    });

    const updated = await this.profileRepo.getSingleton();
    return { profile: this.toDto(updated), question, done: false };
  }

  public async finalizeProfile(): Promise<UserProfileDto> {
    const profile = await this.profileRepo.getSingleton();
    const transcript: OnboardingRound[] = JSON.parse(profile.onboardingTranscript) as OnboardingRound[];

    if (transcript.length === 0) {
      throw new BusinessError(ERROR_CODES.DPP001, { reason: '无对话记录可总结' });
    }

    const transcriptStr = transcript.map((r) => `${r.role}: ${r.content}`).join('\n');
    const prompt = renderPrompt('profile_tags', { transcript: transcriptStr });

    let tagsJson: string;
    try {
      tagsJson = await this.chatService.chat(prompt);
    } catch (err) {
      logger.warn({ err }, '生成用户标签失败');
      throw new BusinessError(ERROR_CODES.DPF003, { reason: 'AI 生成标签失败' });
    }

    let tags: string[];
    try {
      const parsed = JSON.parse(tagsJson) as unknown;
      if (Array.isArray(parsed) && parsed.every((t) => typeof t === 'string')) {
        tags = parsed as string[];
      } else {
        tags = [];
      }
    } catch {
      tags = [];
    }

    let vectorId: string | null = null;
    if (this.embeddingService) {
      try {
        vectorId = await this.embeddingService.embed(transcriptStr);
      } catch (err) {
        logger.warn({ err }, '向量化用户画像失败（非致命）');
      }
    }

    await this.profileRepo.updateSingleton({
      tags: JSON.stringify(tags),
      onboardingDone: 1,
      vectorId,
    });

    this.bus.publish('profile.updated', {
      tags,
      occurredAt: new Date().toISOString(),
    });

    const updated = await this.profileRepo.getSingleton();
    return this.toDto(updated);
  }

  public async updateTags(tags: string[]): Promise<UserProfileDto> {
    await this.profileRepo.updateSingleton({
      tags: JSON.stringify(tags),
    });

    this.bus.publish('profile.tags.updated', {
      tags,
      occurredAt: new Date().toISOString(),
    });

    const updated = await this.profileRepo.getSingleton();
    return this.toDto(updated);
  }

  public async resetOnboarding(): Promise<UserProfileDto> {
    const profile = await this.profileRepo.resetSingleton();

    this.bus.publish('profile.onboarding.reset', {
      occurredAt: new Date().toISOString(),
    });

    return this.toDto(profile);
  }

  private toDto(profile: UserProfile): UserProfileDto {
    const tags = JSON.parse(profile.tags) as string[];
    const preferences = JSON.parse(profile.preferences) as ProfilePreferences;
    const transcript: OnboardingRound[] = JSON.parse(profile.onboardingTranscript) as OnboardingRound[];
    const userRounds = transcript.filter((r) => r.role === 'user').length;

    const state: OnboardingState = profile.onboardingDone === 1 ? 'completed' : userRounds > 0 ? 'in_progress' : 'not_started';

    const onboarding: OnboardingStateDto = {
      state,
      done: profile.onboardingDone === 1,
      maxRounds: profile.onboardingMaxRounds,
      currentRound: userRounds,
    };

    return {
      tags,
      preferences,
      onboarding,
      vectorId: profile.vectorId,
      updatedAt: profile.updatedAt.toISOString(),
    };
  }
}

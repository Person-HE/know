// src/server/draft-profile/dto/UserProfileDto.ts
import type { OnboardingState } from '../models/enums';

export interface ProfileTags {
  tags: string[];
}

export interface ProfilePreferences {
  language?: string;
  style?: string;
  [key: string]: unknown;
}

export interface OnboardingStateDto {
  state: OnboardingState;
  done: boolean;
  maxRounds: number;
  currentRound: number;
}

export interface OnboardingRound {
  role: 'assistant' | 'user';
  content: string;
  timestamp: string;
}

export interface OnboardingTranscript {
  rounds: OnboardingRound[];
}

export interface UserProfileDto {
  tags: string[];
  preferences: ProfilePreferences;
  onboarding: OnboardingStateDto;
  vectorId: string | null;
  updatedAt: string;
}

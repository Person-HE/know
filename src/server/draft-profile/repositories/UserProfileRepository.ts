// src/server/draft-profile/repositories/UserProfileRepository.ts
import { BaseRepository, toSequelizeFailure } from '../../common/index';
import { UserProfile } from '../models/UserProfile';

export class UserProfileRepository extends BaseRepository<UserProfile> {
  public constructor() {
    super(UserProfile);
  }

  public async getSingleton(): Promise<UserProfile> {
    return UserProfile.getSingleton();
  }

  public async updateSingleton(patch: {
    tags?: string;
    preferences?: string;
    onboardingDone?: number;
    onboardingMaxRounds?: number;
    onboardingTranscript?: string;
    vectorId?: string | null;
  }): Promise<UserProfile> {
    const instance = await this.getSingleton();
    try {
      await instance.update({ ...patch, updatedAt: new Date() });
    } catch (err) {
      throw toSequelizeFailure(err, 'updateSingleton', 'UserProfile');
    }
    return instance;
  }

  public async resetSingleton(): Promise<UserProfile> {
    const instance = await this.getSingleton();
    try {
      await instance.update({
        tags: '[]',
        preferences: '{}',
        onboardingDone: 0,
        onboardingMaxRounds: 5,
        onboardingTranscript: '[]',
        vectorId: null,
        updatedAt: new Date(),
      });
    } catch (err) {
      throw toSequelizeFailure(err, 'resetSingleton', 'UserProfile');
    }
    return instance;
  }
}

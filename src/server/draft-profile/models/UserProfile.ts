// src/server/draft-profile/models/UserProfile.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';
import { ONBOARDING_STATES, type OnboardingState } from './enums';

export class UserProfile extends Model<
  InferAttributes<UserProfile>,
  InferCreationAttributes<UserProfile>
> {
  declare id: CreationOptional<number>;
  declare tags: CreationOptional<string>;
  declare preferences: CreationOptional<string>;
  declare onboardingDone: CreationOptional<number>;
  declare onboardingMaxRounds: CreationOptional<number>;
  declare onboardingTranscript: CreationOptional<string>;
  declare vectorId: CreationOptional<string | null>;
  declare updatedAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof UserProfile {
    UserProfile.init(
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          allowNull: false,
          field: 'id',
          validate: { isInt: true },
        },
        tags: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '[]',
          field: 'tags',
        },
        preferences: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '{}',
          field: 'preferences',
        },
        onboardingDone: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'onboarding_done',
          validate: { isIn: [[0, 1]] },
        },
        onboardingMaxRounds: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 5,
          field: 'onboarding_max_rounds',
          validate: { min: 1, max: 20 },
        },
        onboardingTranscript: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '[]',
          field: 'onboarding_transcript',
        },
        vectorId: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'vector_id',
        },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'UserProfile',
        tableName: 'user_profiles',
        timestamps: false,
        underscored: true,
        hooks: {
          beforeValidate: (instance: UserProfile) => {
            instance.id = 1;
          },
        },
      },
    );
    return UserProfile;
  }

  public static async getSingleton(): Promise<UserProfile> {
    const sequelize = UserProfile.sequelize!;
    const [instance] = await UserProfile.findOrCreate({
      where: { id: 1 },
      defaults: {
        id: 1,
        tags: '[]',
        preferences: '{}',
        onboardingDone: 0,
        onboardingMaxRounds: 5,
        onboardingTranscript: '[]',
        vectorId: null,
        updatedAt: new Date(),
      },
    });
    return instance;
  }
}

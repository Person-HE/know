// src/server/draft-profile/repositories/ProfileCoverageRepository.ts
import { BaseRepository } from '../../common/index';
import { ProfileCoverage } from '../models/ProfileCoverage';

/** category | domain → 已确认认知条数，供覆盖矩阵重建 */
export type CoverageCountMap = Map<string, number>;

const KEY = (category: string, domain: string) => `${category}|${domain}`;

export class ProfileCoverageRepository extends BaseRepository<ProfileCoverage> {
  public constructor() {
    super(ProfileCoverage);
  }

  /** 全部覆盖行（Key = `${category}|${domain}`） */
  public async allAsMap(): Promise<Map<string, ProfileCoverage>> {
    const rows = await this.findAll();
    const map = new Map<string, ProfileCoverage>();
    for (const row of rows) map.set(KEY(row.category, row.domain), row);
    return map;
  }

  public async findOneRow(category: string, domain: string): Promise<ProfileCoverage | null> {
    const rows = await this.findAll({ where: { category, domain } });
    return rows[0] ?? null;
  }

  /** 重建覆盖矩阵：以 confirm 统计为准，全量覆盖（新增行 / 更新计数与时间） */
  public async rebuild(counts: CoverageCountMap): Promise<void> {
    const existing = await this.allAsMap();
    for (const [category, domain] of this.allCoordinates()) {
      const itemCount = counts.get(KEY(category, domain)) ?? 0;
      const key = KEY(category, domain);
      const row = existing.get(key);
      if (row) {
        await this.model.update({ itemCount, updatedAt: new Date() }, { where: { category, domain } });
      } else {
        await this.model.create({
          category,
          domain,
          itemCount,
          thinness: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never);
      }
    }
  }

  private allCoordinates(): ReadonlyArray<[string, string]> {
    const categories = ['experience', 'method', 'viewpoint', 'reasoning', 'summary'] as const;
    const domains = ['tech', 'work', 'study', 'creation', 'life', 'social', 'health', 'finance', 'self', 'ai'] as const;
    const out: Array<[string, string]> = [];
    for (const category of categories) {
      for (const domain of domains) out.push([category, domain]);
    }
    return out;
  }
}
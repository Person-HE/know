// src/server/common/db/BaseRepository.ts
import {
  Model,
  type FindOptions,
  type ModelStatic,
  type WhereOptions,
  type Attributes,
  type Transaction,
} from 'sequelize';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';

/**
 * 把 Sequelize 各类异常统一转译为 ExternalFailureError(SYSF001)。
 * 杜绝各 Repository 散落具体的 Sequelize 错误码判断。
 */
export function toSequelizeFailure(
  err: unknown,
  operation: string,
  entity: string,
): ExternalFailureError {
  return new ExternalFailureError(ERROR_CODES.SYSF001, {
    operation,
    entity,
    originalName: err instanceof Error ? err.name : 'unknown',
  });
}

/** 通用 Repository 基类：所有落库经由语义化方法，Service 层禁写 SQL。 */
export class BaseRepository<M extends Model> {
  protected constructor(protected readonly model: ModelStatic<M>) {}

  public async findById(id: string): Promise<M | null> {
    try {
      return await this.model.findByPk(id);
    } catch (err) {
      throw toSequelizeFailure(err, 'findById', this.model.name);
    }
  }

  public async findAll(options?: FindOptions<Attributes<M>>): Promise<M[]> {
    try {
      return await this.model.findAll(options);
    } catch (err) {
      throw toSequelizeFailure(err, 'findAll', this.model.name);
    }
  }

  public async create(values: Partial<M>): Promise<M> {
    try {
      return await this.model.create(values as never);
    } catch (err) {
      throw toSequelizeFailure(err, 'create', this.model.name);
    }
  }

  /** 事务内创建 */
  public async createInTx(values: Partial<M>, transaction: Transaction): Promise<M> {
    try {
      return await this.model.create(values as never, { transaction });
    } catch (err) {
      throw toSequelizeFailure(err, 'createInTx', this.model.name);
    }
  }

  public async update(
    values: Partial<M>,
    options: { where: WhereOptions<Attributes<M>>; transaction?: Transaction },
  ): Promise<[number]> {
    try {
      return await this.model.update(values, options);
    } catch (err) {
      throw toSequelizeFailure(err, 'update', this.model.name);
    }
  }

  public async delete(
    options: { where: WhereOptions<Attributes<M>>; transaction?: Transaction },
  ): Promise<number> {
    try {
      return await this.model.destroy(options);
    } catch (err) {
      throw toSequelizeFailure(err, 'delete', this.model.name);
    }
  }

  public async count(options?: FindOptions<Attributes<M>>): Promise<number> {
    try {
      return await this.model.count(options);
    } catch (err) {
      throw toSequelizeFailure(err, 'count', this.model.name);
    }
  }
}

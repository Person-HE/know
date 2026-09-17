// src/server/common/types/Paginated.ts

/** 分页查询入参（已由 Zod 归一化，进入 Service 时必为合法值） */
export interface PaginationQuery {
  /** 页码，从 1 开始。默认 1，最小 1 */
  page: number;
  /** 每页条数。默认 20，最小 1，最大 200 */
  pageSize: number;
}

/**
 * 分页结果包络。
 * @template T 列表元素类型
 */
export interface Paginated<T> {
  /** 当前页数据 */
  items: T[];
  /** 满足条件的总条数 */
  total: number;
  /** 当前页码，回显入参 */
  page: number;
  /** 每页条数，回显入参 */
  pageSize: number;
  /** 总页数 = Math.ceil(total / pageSize)；total 为 0 时恒为 0 */
  totalPages: number;
}

/** 分页包络构造器。禁止各模块自行计算 totalPages */
export function buildPaginated<T>(
  items: T[],
  total: number,
  query: PaginationQuery,
): Paginated<T> {
  return {
    items,
    total,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: total === 0 ? 0 : Math.ceil(total / query.pageSize),
  };
}

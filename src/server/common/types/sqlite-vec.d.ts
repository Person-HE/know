// src/server/common/types/sqlite-vec.d.ts
// sqlite-vec 向量扩展类型声明（better-sqlite3 加载器，无官方 @types）。
// 仅用于向量库探测，fail-closed 由 SYSF010 兜住。

declare module 'sqlite-vec' {
  /** 将 sqlite-vec 扩展加载进 better-sqlite3 实例 */
  export function load(db: unknown): void;
  /** 返回已加载扩展版本，未加载时抛错 */
  export function vec_version(): string;
}

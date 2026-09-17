// src/server/common/providers/IKbReadonlyResolver.ts

/** 知识库只读态查询结果 */
export interface KbReadonlyState {
  /** 知识库是否存在 */
  exists: boolean;
  /** 是否只读；exists 为 false 时无意义，固定 false */
  isReadonly: boolean;
}

/**
 * 由 kb-doc 模块在 bootstrap.ts 中反向注册。
 * 实现体：KnowledgeBaseService.getReadonlyState(kbId)。
 * common 只持有本接口，不 import 任何 kb-doc 符号（依赖倒置，消除 DAG 反向边）。
 */
export interface IKbReadonlyResolver {
  getReadonlyState(kbId: string): Promise<KbReadonlyState>;
}

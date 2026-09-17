// 声明 transformers.js 动态导入模块（该包未自带 TypeScript 类型）。
// LocalEmbeddingProvider 通过 `await import('transformers')` 懒加载，运行时由 transformers.js 提供。
declare module 'transformers';

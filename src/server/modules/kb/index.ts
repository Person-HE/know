// src/server/modules/kb/index.ts
/**
 * kb module façade — KnowledgeBase domain half of the kb-doc package.
 * Same installer as modules/documents (dual-domain; see ../README.md).
 */
export {
  installKbDocModule,
  type KbDocModuleResult,
  type KbDocSharedDeps,
} from '../../kb-doc/kbDocModule';

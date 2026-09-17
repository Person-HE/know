// src/server/modules/documents/index.ts
/**
 * documents module façade — Document/parse/preview/import half of kb-doc.
 * Same installer as modules/kb (dual-domain; see ../README.md).
 */
export {
  installKbDocModule,
  type KbDocModuleResult,
  type KbDocSharedDeps,
} from '../../kb-doc/kbDocModule';

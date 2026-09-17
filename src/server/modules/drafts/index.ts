// src/server/modules/drafts/index.ts
/**
 * drafts module façade — AI draft rewrite/commit/diff half of draft-profile.
 * Same installer as modules/profile (dual-domain; see ../README.md).
 */
export {
  installDraftProfileModule,
  type DraftProfileSharedDeps,
} from '../../draft-profile/draftProfileModule';

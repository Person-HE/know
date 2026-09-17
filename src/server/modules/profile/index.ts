// src/server/modules/profile/index.ts
/**
 * profile module façade — user profile / cognition / capture half of draft-profile.
 * Same installer as modules/drafts (dual-domain; see ../README.md).
 */
export {
  installDraftProfileModule,
  type DraftProfileSharedDeps,
} from '../../draft-profile/draftProfileModule';

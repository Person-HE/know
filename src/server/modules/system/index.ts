// src/server/modules/system/index.ts
/**
 * system module façade — health/disk/settings routes from common.
 * These live in common (not a separate domain package) because every other
 * module depends on them and they have no business-module peers.
 */
export {
  SystemController,
  SystemService,
  buildSystemRouter,
  buildInternalRouter,
} from '../../common/index';

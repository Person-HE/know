// src/server/core/index.ts
/**
 * core — clean-architecture facade over the existing common/ infrastructure.
 *
 * During the transition, `common/` stays in place (zero import churn) and
 * `core/` re-exports its public surface. New code should import from
 * `'../core'` / `'./core'` rather than deep paths into `common/`.
 *
 * Dependency rules are documented in ./README.md.
 */

// Re-export the full common public API (errors, types, constants, logger,
// db, models, middleware, providers, cache, crypto, events, fs, services,
// dto, controllers, routes).
export * from '../common';

// Container is core-native (not part of common).
export { Container, container, Tokens, type Token } from './container';

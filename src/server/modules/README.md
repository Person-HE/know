# modules/ — thin installer façades

Each subdirectory is a **module boundary name**, not a new package. The real
implementation still lives in the domain packages (`kb-doc/`, `task/`,
`ai-engine/`, `graph/`, `draft-profile/`) or in `common/` (system).

`modules/*` exists so:

1. Bootstrap imports stay short and stable (`from './modules/tasks'`).
2. Dual-domain packages have an explicit, documented split.
3. Future physical moves of a domain package only touch one re-export file.

## Standard form

```
modules/<name>/index.ts
```

```ts
// modules/<name>/index.ts
/** <Name> module installer. See ../../<domain>/<file>Module.ts */
export { installXxxModule, type XxxModuleDeps } from '../../<domain>/xxxModule';
```

Rules:

- **Re-export only** — no logic, no side effects, no `new`.
- Export the installer **and** its public dep/return types.
- One installer per file. If a domain package owns two concerns (see below),
  both façades point at the same installer until a real split happens.
- Do not re-export private helpers, models, or repositories here.

## Dual-domain notes

| façade | installer | notes |
|--------|-----------|-------|
| `modules/kb` | `installKbDocModule` | KnowledgeBase CRUD + readonly state |
| `modules/documents` | `installKbDocModule` | Document CRUD, parse, preview, import — **same installer**; kb-doc is one package with two HTTP areas |
| `modules/drafts` | `installDraftProfileModule` | AI draft rewrite/commit/diff |
| `modules/profile` | `installDraftProfileModule` | user profile + cognition + capture — **same installer**; draft-profile is one package |

Until those packages are physically split, both façades re-export the same
function. Callers should import the façade that matches the *reason* they
need the installer (kb vs documents, drafts vs profile).

## Current façades

| Path | Re-exports |
|------|------------|
| `modules/system` | `buildSystemRouter`, `buildInternalRouter`, `SystemController`, `SystemService` from common |
| `modules/kb` | `installKbDocModule` |
| `modules/documents` | `installKbDocModule` |
| `modules/tasks` | `installTaskModule` |
| `modules/ai` | `installAiEngineModule` |
| `modules/graph` | `installGraphModule` |
| `modules/drafts` | `installDraftProfileModule` |
| `modules/profile` | `installDraftProfileModule` |

## Adding a new module

1. Implement the domain package (`src/server/<domain>/…`) with an
   `installXxxModule(app, deps?)` entry that registers migrations, model
   initializers, and routes.
2. Add `modules/<name>/index.ts` re-exporting that installer.
3. Wire it in `bootstrap.ts` (and bind any shared deps via `core/container`).
4. Do **not** change existing HTTP paths or response shapes.

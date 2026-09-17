# core/ — clean architecture facade

`core/` is the intended import surface for shared infrastructure. It currently
re-exports everything from `common/` so existing deep imports keep working
while new code migrates.

## Dependency rules

```
                    ┌─────────────────────┐
                    │   bootstrap.ts      │  composition root
                    │   bootstrap/adapters│
                    └──────────┬──────────┘
                               │ wires
          ┌────────────────────┼────────────────────┐
          ▼                    ▼                    ▼
   ┌─────────────┐     ┌─────────────┐      ┌─────────────┐
   │ modules/*   │────▶│ domain      │      │ modules/*   │
   │ (installers)│     │ packages    │      │ (installers)│
   └──────┬──────┘     │ kb-doc      │      └──────┬──────┘
          │            │ task        │             │
          │            │ ai-engine   │             │
          │            │ graph       │             │
          │            │ draft-profile│            │
          │            └──────┬──────┘             │
          │                   │                    │
          └───────────────────┼────────────────────┘
                              ▼
                    ┌─────────────────────┐
                    │   core/ (facade)    │
                    │   + container.ts    │
                    │   (= common/)       │
                    └─────────────────────┘
```

### Allowed

| From | To | How |
|------|----|-----|
| bootstrap / bootstrap/* | core, modules/*, domain packages | direct import + container |
| modules/* | domain package installers | re-export / thin wrapper |
| domain packages | core | `from '../core'` preferred; `from '../common'` still OK |
| domain packages | sibling domains | **only** via narrow interfaces injected at install time (see graph `ITaskService`, draft-profile `chatService`) |

### Forbidden

- core/ (or common/) importing any domain package — common is a leaf.
- domain packages importing another domain's internals (`../task/services/...`) except through installer-injected ports.
- Creating a second `SecretStore` / `DiskGuard` / `BackupService` / `HashService` inside a domain package when bootstrap already bound one in `container` — use `container.get(Tokens.X)` or accept them as installer deps.
- HTTP path or response-shape changes as a side effect of structural moves.

## container.ts

Simple typed Map-based DI. Bootstrap binds process-lifetime shared services:

```ts
container.bind(Tokens.SettingRepo, settingRepo);
container.bind(Tokens.SecretStore, secretStore);
container.bind(Tokens.DiskGuard, diskGuard);
container.bind(Tokens.HashService, hashService);
container.bind(Tokens.BackupService, backupService);
```

Modules may either accept these as explicit installer deps (preferred) or
`container.get(Tokens.X)` when wiring is genuinely ambient.

## Migration status

| Item | Status |
|------|--------|
| core re-exports common | done (facade, common/ retained) |
| container + Tokens | done |
| modules/* thin indexes | done |
| bootstrap uses container + modules/* | done |
| domain packages import via core | optional next step |
| physical move common → core | deferred (high churn, low value now) |

// src/server/core/container.ts
/**
 * Minimal typed DI container for process-lifetime shared services.
 *
 * Bootstrap binds single instances (SecretStore, DiskGuard, HashService,
 * BackupService, …) once; modules resolve via Tokens instead of ad-hoc `new`.
 * This keeps identity stable across kb-doc / draft-profile / system wiring
 * without introducing a heavy DI framework.
 */

export class Container {
  private readonly map = new Map<string, unknown>();

  /** Bind a key. Throws if already bound — prefer rebind for tests/bootstrap re-entry. */
  bind<T>(key: string, value: T): void {
    if (this.map.has(key)) {
      throw new Error(`Container: key already bound: ${key}`);
    }
    this.map.set(key, value);
  }

  /** Overwrite an existing binding (bootstrap re-entry, tests). */
  rebind<T>(key: string, value: T): void {
    this.map.set(key, value);
  }

  /** Resolve a binding. Throws if missing — fail fast at wiring time. */
  get<T>(key: string): T {
    if (!this.map.has(key)) {
      throw new Error(`Container: key not bound: ${key}`);
    }
    return this.map.get(key) as T;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  /** Clear all bindings (tests). */
  clear(): void {
    this.map.clear();
  }
}

/** Process-wide container instance used by bootstrap and (optionally) modules. */
export const container = new Container();

/**
 * Well-known binding keys. Use these constants — never raw string literals —
 * so refactors stay mechanical.
 */
export const Tokens = {
  // common infrastructure (single instances)
  SettingRepo: 'SettingRepo',
  SecretStore: 'SecretStore',
  DiskGuard: 'DiskGuard',
  HashService: 'HashService',
  BackupService: 'BackupService',
  SystemService: 'SystemService',
  SystemController: 'SystemController',
  // module services exposed for cross-module wiring
  DocService: 'DocService',
  KbService: 'KbService',
  TaskService: 'TaskService',
  TaskScheduler: 'TaskScheduler',
  AiEngine: 'AiEngine',
} as const;

export type Token = (typeof Tokens)[keyof typeof Tokens];

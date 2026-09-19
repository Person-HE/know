// src/cli/exit.ts
// CLI 退出码与错误类型。独立成文件，避免 commands 与 index 循环依赖。

export const EXIT = {
  SUCCESS: 0,
  GENERIC: 1,
  PARAM: 2,
  SERVICE_UNAVAILABLE: 3,
  VERSION_MISMATCH: 4,
  PERMISSION: 5,
  TIMEOUT: 6,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  public readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

export function failParam(message: string): Promise<never> {
  return Promise.reject(new CliError(EXIT.PARAM, message));
}

export function failGeneric(message: string): Promise<never> {
  return Promise.reject(new CliError(EXIT.GENERIC, message));
}

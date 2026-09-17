// src/server/common/logger/logger.ts
import path from 'node:path';
import fs from 'node:fs';
import pino, { type Logger, type LoggerOptions } from 'pino';

/** 生成 pino redact.paths 配置，覆盖架构 9.5 密钥/令牌字段 */
function buildRedactConfig(): string[] {
  return [
    '*.apiKey', '*.api_key', '*.token', '*.localToken', '*.authorization',
    '*.secret', '*.password', '*.dek', '*.masterKey',
    '*.valueEnc', '*.iv', '*.authTag',
    'req.headers.x-kb-local-token', '*.x-kb-local-token',
    '*.plain', '*.dek',
  ];
}

function resolveLogDir(): string {
  const dataDir =
    process.env.KB_DATA_DIR ??
    path.join(process.env.APPDATA ?? process.env.LOCALAPPDATA ?? os.homedir(), 'KnowledgeBase');
  return path.join(dataDir, 'logs');
}

import os from 'node:os';

const logDir = resolveLogDir();
try {
  fs.mkdirSync(logDir, { recursive: true });
} catch {
  // 日志目录创建失败不阻断启动，pino-roll 会自行尝试
}

const options: LoggerOptions = {
  level: process.env.KB_LOG_LEVEL ?? 'info',
  redact: { paths: buildRedactConfig(), censor: '[REDACTED]' },
  base: { pid: process.pid },
};

// 测试环境不挂文件 transport，避免污染与悬挂 worker
if (process.env.NODE_ENV !== 'test') {
  options.transport = {
    target: 'pino-roll',
    options: {
      file: path.join(logDir, 'kb.log'),
      frequency: 'daily',
      maxFiles: 14,
      mkdir: true,
    },
  };
}

/** 全局唯一日志出口。禁止在业务代码中使用 console */
export const logger: Logger = pino(options);

/** 创建带模块维度的子 logger */
export function childLogger(module: string, requestId?: string): Logger {
  return requestId ? logger.child({ module, requestId }) : logger.child({ module });
}

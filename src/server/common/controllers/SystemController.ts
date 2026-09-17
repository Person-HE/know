// src/server/common/controllers/SystemController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok } from '../types/ApiResponse';
import type { SystemService } from '../services/SystemService';
import type { SecretStore } from '../crypto/secretStore';
import type { DiskGuard } from '../fs/diskGuard';
import type { UpdateSettingsRequest } from '../dto/requests';

/**
 * system 路由的 4 个 handler。严格铁律：不含任何业务 if 判断、不访问 Repository、
 * 不 try/catch 吞异常（一律 next(err)）。所有 handler 签名统一 (req, res, next)。
 */
export class SystemController {
  public constructor(
    private readonly systemService: SystemService,
    private readonly secretStore: SecretStore,
    private readonly diskGuard: DiskGuard,
    private readonly dataDir: string,
  ) {}

  public healthHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await this.systemService.getHealth();
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public diskHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await this.diskGuard.checkFreeSpace(this.dataDir);
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public getSettingsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const list = await this.secretStore.getMaskedSettings();
      res.status(200).json(ok(list, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public updateSettingsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as UpdateSettingsRequest;
      await this.secretStore.applySettings(body.items);
      const list = await this.secretStore.getMaskedSettings();
      res.status(200).json(ok(list, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /**
   * Ollama 嵌入服务状态探测（供前端启动动画与设置页展示）：
   * - running: Ollama 进程在监听，且 nomic-embed-text 模型已就绪
   * - notRunning: Ollama 未启动或不可达
   * - noModel: Ollama 运行中但模型未拉取
   */
  public ollamaStatusHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ollamaUrl = process.env.KB_OLLAMA_URL ?? 'http://127.0.0.1:11434';
      let status: 'running' | 'notRunning' | 'noModel' = 'notRunning';
      let modelReady = false;

      try {
        const res2 = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3_000) });
        if (res2.ok) {
          const data = (await res2.json()) as { models?: Array<{ name: string }> };
          modelReady = (data.models ?? []).some((m) => m.name.startsWith('nomic-embed-text'));
          status = modelReady ? 'running' : 'noModel';
        }
      } catch {
        status = 'notRunning';
      }

      res.status(200).json(ok({ status, modelReady, ollamaUrl }, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}

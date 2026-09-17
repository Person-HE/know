// src/server/graph/controllers/GraphController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok, ValidationError, ERROR_CODES } from '../../common/index';
import type { GraphService } from '../services/GraphService';
import type {
  GenerateGraphRequest,
  UpdateEdgesRequest,
  ExportGraphRequest,
  GetGraphDataRequest,
} from '../dto/requests';

function toKbId(raw: string | undefined): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    throw new ValidationError(ERROR_CODES.SYSP004, { target: 'params', path: ['kbId'] });
  }
  return v;
}

/** 图谱控制器。无业务 if；错误一律 next(err)。 */
export class GraphController {
  public constructor(private readonly graphService: GraphService) {}

  /** POST /:kbId/graph —— 触发图谱生成 */
  public generateHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const body = req.body as GenerateGraphRequest;
      const result = await this.graphService.generateGraph(kbId, body);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** GET /:kbId/graph */
  public getGraphDataHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const query = req.query as unknown as GetGraphDataRequest;
      const result = await this.graphService.getGraphData(kbId, query);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** PATCH /:kbId/graph/edges */
  public updateEdgesHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const body = req.body as UpdateEdgesRequest;
      const result = await this.graphService.updateEdges(kbId, body);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** DELETE /:kbId/graph/edges/:edgeId */
  public deleteEdgeHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const edgeId = req.params.edgeId;
      const result = await this.graphService.deleteEdge(kbId, edgeId);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** GET /:kbId/graph/export */
  public exportGraphHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const query = req.query as unknown as ExportGraphRequest;
      const result = await this.graphService.exportGraph(kbId, query);

      if (result.format === 'dot') {
        res.setHeader('Content-Type', 'text/vnd.graphviz');
      } else if (result.format === 'csv') {
        // CSV 必须用 text/csv，否则前端 axios 会当成 JSON 解析失败（缺陷 #7）
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      } else {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.status(200).send(result.content);
    } catch (err) {
      next(err);
    }
  };
}

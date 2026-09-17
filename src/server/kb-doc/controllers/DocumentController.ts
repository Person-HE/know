// src/server/kb-doc/controllers/DocumentController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok, ValidationError, ERROR_CODES } from '../../common/index';
import type { DocumentService } from '../services/DocumentService';
import type { PreviewService } from '../services/PreviewService';
import type { ScanRequest } from '../dto/requests';
import type { PreviewDto, ReadTextResultDto, WriteContentResultDto } from '../dto/DocumentDto';
import type { UpdateDocumentContentRequest } from '../dto/requests';
import type { CreateDocumentRequest } from '../dto/requests';
import { normalizeListParams, type ListDocumentsRequest } from '../dto/requests';
import type { DocumentListOptions } from '../types';

function toKbId(raw: string | undefined): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    throw new ValidationError(ERROR_CODES.SYSP004, { target: 'params', path: ['kbId'] });
  }
  return v;
}

/** 文档列表/树/详情/删除/扫描/预览 handler。无业务 if；错误一律 next(err)。 */
export class DocumentController {
  public constructor(
    private readonly docService: DocumentService,
    private readonly previewService: PreviewService,
  ) {}

  public listDocumentsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const q = req.query as unknown as ListDocumentsRequest;
      const { ext, status } = normalizeListParams(q);
      const opts: DocumentListOptions = {
        query: {
          dir: q.dir,
          ext,
          title: q.title,
          status,
          changedFrom: q.changedFrom,
          changedUntil: q.changedUntil,
          createdFrom: q.createdFrom,
          createdUntil: q.createdUntil,
          tag: q.tag,
        },
        sort: q.sort,
        page: q.page,
        pageSize: q.pageSize,
        resolved: q.resolved,
      };
      const result = await this.docService.listByKb(kbId, opts);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public getFileTreeHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tree = await this.docService.getFileTree(toKbId(req.params.kbId));
      res.status(200).json(ok(tree, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public getDetailHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const detail = await this.docService.getDetail(req.params.docId);
      res.status(200).json(ok(detail, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public deleteDocumentHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.docService.deleteDocument(req.params.docId);
      res.status(200).json(ok({ deleted: true }, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public scanHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as ScanRequest;
      const result = await this.docService.scan(toKbId(req.params.kbId), body.dir);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/knowledge-bases/:kbId/documents —— 新建 Markdown 文档 */
  public createDocumentHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as CreateDocumentRequest;
      const dto = await this.docService.createMarkdownDocument(toKbId(req.params.kbId), {
        dir: body.dir,
        name: body.name,
      });
      res.status(201).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** GET /api/v1/documents/:docId/content —— 编辑器读取原文（未提取变换） */
  public readContentHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result: ReadTextResultDto = await this.docService.readDocumentText(req.params.docId);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** PUT /api/v1/documents/:docId/content —— 编辑器全量写回 */
  public updateContentHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as UpdateDocumentContentRequest;
      const result: WriteContentResultDto = await this.docService.writeDocumentContent(
        req.params.docId,
        { content: body.content, expectedSha256: body.expectedSha256 ?? null },
      );
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public previewHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto: PreviewDto = await this.previewService.getPreviewDto(req.params.docId);
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}
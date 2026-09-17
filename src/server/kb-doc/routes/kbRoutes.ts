// src/server/kb-doc/routes/kbRoutes.ts
import { Router } from 'express';
import {
  kbWritableMiddleware,
  validateMiddleware,
} from '../../common/index';
import {
  createDocumentSchema,
  createKbSchema,
  listDocumentsSchema,
  scanSchema,
  setReadonlySchema,
  startImportSchema,
  updateKbSchema,
  updateDocumentContentSchema,
} from '../dto/requests';
import type { KnowledgeBaseController } from '../controllers/KnowledgeBaseController';
import type { DocumentController } from '../controllers/DocumentController';
import type { ImportController } from '../controllers/ImportController';

/**
 * /api/v1/knowledge-bases* 路由装配。
 * 写路由一律先过 kbWritableMiddleware（只读库 KBA001 隔离），再过 zod 校验。
 * 文档级路由（docId 无 kbId 上下文）由 Service 层 assertWritable 兜底。
 */
export function buildKbRouter(
  kbController: KnowledgeBaseController,
  docController: DocumentController,
  importController: ImportController,
): Router {
  const router = Router();
  const kbWritable = kbWritableMiddleware({ source: 'params', field: 'kbId' });

  // 知识库 CRUD
  router.post('/knowledge-bases', validateMiddleware(createKbSchema, 'body'), kbController.createKbHandler);
  router.get('/knowledge-bases', kbController.listKbsHandler);
  router.get('/knowledge-bases/:kbId', kbController.getKbHandler);
  router.put('/knowledge-bases/:kbId', kbWritable, validateMiddleware(updateKbSchema, 'body'), kbController.updateKbHandler);
  router.delete('/knowledge-bases/:kbId', kbWritable, kbController.deleteKbHandler);
  // 只读开关必须豁免 kbWritable：否则一旦置为只读，关闭只读 / 删除 / 改名
  // 本身也是写操作，会被 403 拦截，导致知识库被永久锁死（不可逆死锁）。
  router.put(
    '/knowledge-bases/:kbId/readonly',
    validateMiddleware(setReadonlySchema, 'body'),
    kbController.setReadonlyHandler,
  );

  // 文档
  router.get('/knowledge-bases/:kbId/documents', validateMiddleware(listDocumentsSchema, 'query'), docController.listDocumentsHandler);
  router.get('/knowledge-bases/:kbId/tree', docController.getFileTreeHandler);
  router.post('/knowledge-bases/:kbId/scan', kbWritable, validateMiddleware(scanSchema, 'body'), docController.scanHandler);
  router.post(
    '/knowledge-bases/:kbId/documents',
    kbWritable,
    validateMiddleware(createDocumentSchema, 'body'),
    docController.createDocumentHandler,
  );
  router.get('/documents/:docId', docController.getDetailHandler);
  router.delete('/documents/:docId', docController.deleteDocumentHandler);
  router.get('/documents/:docId/preview', docController.previewHandler);
  // 编辑器读写原文。无 kbId 路由参数，故不挂 kbWritableMiddleware，
  // 由 Service 内部 assertWritable 按文档归属库校验（与 delete 路由一致）。
  router.get('/documents/:docId/content', docController.readContentHandler);
  router.put(
    '/documents/:docId/content',
    validateMiddleware(updateDocumentContentSchema, 'body'),
    docController.updateContentHandler,
  );

  // 导入
  router.post('/knowledge-bases/:kbId/imports', kbWritable, validateMiddleware(startImportSchema, 'body'), importController.startImportHandler);

  return router;
}
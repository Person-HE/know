// src/server/common/errors/errorCodes.ts
// 全局错误码枚举唯一真源。所有模块取码均从此处，禁止在各模块硬编码字符串码。
// 前缀约定：SYS(common) / KB(kb-doc) / TS(task) / AI(ai-engine) / GR(graph) / DP(draft-profile) / CL(cli)

/** 错误码元数据 */
export interface ErrorCodeMeta {
  readonly httpStatus: number;
  readonly logLevel: 'warn' | 'error';
  /** 用户可见中文提示，禁止含技术细节 */
  readonly userMessage: string;
}

export const ERROR_CODES = {
  // ── SYS · common ──────────────────────────────────────────────────────────
  SYSP001: 'SYSP001', SYSP002: 'SYSP002', SYSP003: 'SYSP003',
  SYSP004: 'SYSP004', SYSP005: 'SYSP005',
  SYSA001: 'SYSA001', SYSA002: 'SYSA002', SYSA003: 'SYSA003', SYSA004: 'SYSA004',
  SYSB001: 'SYSB001', SYSB002: 'SYSB002', SYSB003: 'SYSB003',
  SYSB404: 'SYSB404', SYSB405: 'SYSB405', SYSB406: 'SYSB406',
  SYSF001: 'SYSF001', SYSF002: 'SYSF002', SYSF003: 'SYSF003', SYSF004: 'SYSF004',
  SYSF005: 'SYSF005', SYSF006: 'SYSF006', SYSF007: 'SYSF007', SYSF008: 'SYSF008',
  SYSF009: 'SYSF009', SYSF010: 'SYSF010',

  // ── KB · kb-doc ───────────────────────────────────────────────────────────
  KBP001: 'KBP001',
  KBA001: 'KBA001', KBA002: 'KBA002',
  KBB001: 'KBB001', KBB002: 'KBB002', KBB003: 'KBB003',
  KBB006: 'KBB006', KBB007: 'KBB007', KBB008: 'KBB008', KBB009: 'KBB009',
  KBB404: 'KBB404', KBB405: 'KBB405', KBB409: 'KBB409',
  KBB010: 'KBB010', KBB011: 'KBB011',
  KBF001: 'KBF001', KBF002: 'KBF002', KBF003: 'KBF003',

  // ── TS · task ─────────────────────────────────────────────────────────────
  TSP001: 'TSP001', TSP002: 'TSP002', TSP003: 'TSP003', TSP004: 'TSP004',
  TSP005: 'TSP005', TSP006: 'TSP006',
  TSA001: 'TSA001',
  TSB003: 'TSB003', TSB004: 'TSB004', TSB005: 'TSB005', TSB006: 'TSB006',
  TSB007: 'TSB007', TSB008: 'TSB008', TSB009: 'TSB009', TSB010: 'TSB010',
  TSB011: 'TSB011', TSB013: 'TSB013',
  TSB404: 'TSB404',
  TSF001: 'TSF001', TSF002: 'TSF002', TSF003: 'TSF003', TSF004: 'TSF004', TSF005: 'TSF005',

  // ── AI · ai-engine ────────────────────────────────────────────────────────
  AIP001: 'AIP001', AIP002: 'AIP002', AIP003: 'AIP003', AIP004: 'AIP004',
  AIA001: 'AIA001', AIA002: 'AIA002',
  AIB001: 'AIB001', AIB002: 'AIB002', AIB003: 'AIB003', AIB004: 'AIB004',
  AIB005: 'AIB005', AIB006: 'AIB006', AIB007: 'AIB007', AIB008: 'AIB008',
  AIB009: 'AIB009', AIB010: 'AIB010',
  AIB404: 'AIB404', AIB405: 'AIB405', AIB409: 'AIB409',
  AIF001: 'AIF001', AIF002: 'AIF002', AIF003: 'AIF003', AIF004: 'AIF004',
  AIF005: 'AIF005', AIF006: 'AIF006', AIF007: 'AIF007',

  // ── GR · graph ────────────────────────────────────────────────────────────
  GRP001: 'GRP001', GRP002: 'GRP002', GRP003: 'GRP003', GRP004: 'GRP004', GRP005: 'GRP005',
  GRA001: 'GRA001',
  GRB002: 'GRB002', GRB003: 'GRB003', GRB004: 'GRB004', GRB005: 'GRB005', GRB006: 'GRB006',
  GRB404: 'GRB404', GRB405: 'GRB405', GRB409: 'GRB409',
  GRF001: 'GRF001', GRF002: 'GRF002', GRF003: 'GRF003', GRF004: 'GRF004',
  GRF005: 'GRF005',

  // ── DP · draft-profile ────────────────────────────────────────────────────
  DPP001: 'DPP001', DPP002: 'DPP002', DPP003: 'DPP003',
  DPA001: 'DPA001', DPA002: 'DPA002',
  DPB001: 'DPB001', DPB002: 'DPB002', DPB003: 'DPB003', DPB004: 'DPB004',
  DPB005: 'DPB005', DPB006: 'DPB006',
  DPB404: 'DPB404', DPB405: 'DPB405', DPB406: 'DPB406', DPB409: 'DPB409',
  DPB410: 'DPB410', DPB411: 'DPB411',
  DPB423: 'DPB423',
  DPF001: 'DPF001', DPF002: 'DPF002', DPF003: 'DPF003', DPF004: 'DPF004',
  DPF005: 'DPF005',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const ERROR_CODE_META: Readonly<Record<string, ErrorCodeMeta>> = {
  // ── SYS ───────────────────────────────────────────────────────────────────
  SYSP001: { httpStatus: 400, logLevel: 'warn', userMessage: '请求格式错误' },
  SYSP002: { httpStatus: 400, logLevel: 'warn', userMessage: '路径参数不合法' },
  SYSP003: { httpStatus: 400, logLevel: 'warn', userMessage: '存在不支持的配置项' },
  SYSP004: { httpStatus: 400, logLevel: 'warn', userMessage: '配置值不合法' },
  SYSP005: { httpStatus: 400, logLevel: 'warn', userMessage: '分页参数不合法' },
  SYSA001: { httpStatus: 401, logLevel: 'warn', userMessage: '非法来源，已拒绝' },
  SYSA002: { httpStatus: 401, logLevel: 'warn', userMessage: '本地令牌无效，请重启应用' },
  SYSA003: { httpStatus: 403, logLevel: 'warn', userMessage: '路径超出允许范围，已拒绝' },
  SYSA004: { httpStatus: 403, logLevel: 'warn', userMessage: '检测到符号链接越界，已拒绝' },
  SYSB001: { httpStatus: 429, logLevel: 'warn', userMessage: '操作过于频繁，请稍后重试' },
  SYSB002: { httpStatus: 422, logLevel: 'warn', userMessage: '磁盘空间不足，请清理草稿或迁移知识库' },
  SYSB003: { httpStatus: 422, logLevel: 'warn', userMessage: '该文件类型或大小不受支持' },
  SYSB404: { httpStatus: 404, logLevel: 'warn', userMessage: '接口不存在' },
  SYSB405: { httpStatus: 404, logLevel: 'warn', userMessage: '目标文件不存在，可能已被移动或删除' },
  SYSB406: { httpStatus: 404, logLevel: 'warn', userMessage: '指定的备份版本不存在' },
  SYSF001: { httpStatus: 500, logLevel: 'error', userMessage: '本地数据库异常，请查看日志' },
  SYSF002: { httpStatus: 500, logLevel: 'error', userMessage: '系统内部错误' },
  SYSF003: { httpStatus: 500, logLevel: 'error', userMessage: '文件访问被拒绝' },
  SYSF004: { httpStatus: 500, logLevel: 'error', userMessage: '本机密钥不可用，请重新配置 API Key' },
  SYSF005: { httpStatus: 500, logLevel: 'error', userMessage: '配置数据校验失败，请重新配置' },
  SYSF006: { httpStatus: 500, logLevel: 'error', userMessage: '备份失败，已取消覆盖以保护原文件' },
  SYSF007: { httpStatus: 500, logLevel: 'error', userMessage: '还原失败，请手动从 .kb_backup 目录恢复' },
  SYSF008: { httpStatus: 500, logLevel: 'error', userMessage: '磁盘信息读取失败，请查看日志' },
  SYSF009: { httpStatus: 500, logLevel: 'error', userMessage: '文件读取失败，请确认文件未被占用' },
  SYSF010: { httpStatus: 500, logLevel: 'error', userMessage: '向量数据库异常，请重启应用' },

  // ── KB ────────────────────────────────────────────────────────────────────
  KBP001: { httpStatus: 400, logLevel: 'warn', userMessage: '请求参数不合法' },
  KBA001: { httpStatus: 403, logLevel: 'warn', userMessage: '当前知识库为只读模式' },
  KBA002: { httpStatus: 403, logLevel: 'warn', userMessage: '非法文件路径，已拒绝访问' },
  KBB001: { httpStatus: 422, logLevel: 'warn', userMessage: '文件超过 2GB 上限，请拆分后再导入' },
  KBB002: { httpStatus: 409, logLevel: 'warn', userMessage: '该文件已在知识库中，请勿重复导入' },
  KBB003: { httpStatus: 422, logLevel: 'warn', userMessage: '目录层级过深（超过32层），已中止导入' },
  KBB006: { httpStatus: 422, logLevel: 'warn', userMessage: '单次导入文件数超过 20000，请分批导入' },
  KBB007: { httpStatus: 422, logLevel: 'warn', userMessage: '指定的路径不存在或不是有效目录' },
  KBB008: { httpStatus: 409, logLevel: 'warn', userMessage: '知识库名称已存在，请更换名称' },
  KBB009: { httpStatus: 409, logLevel: 'warn', userMessage: '该文档当前状态不支持此操作' },
  KBB404: { httpStatus: 404, logLevel: 'warn', userMessage: '知识库不存在' },
  KBB405: { httpStatus: 404, logLevel: 'warn', userMessage: '文档不存在' },
  KBB409: { httpStatus: 409, logLevel: 'warn', userMessage: '该文档当前状态不支持此操作' },
  // 编辑器写回：内容已被外部程序改动（乐观锁冲突），再保存会覆盖他人修改
  KBB010: { httpStatus: 409, logLevel: 'warn', userMessage: '文件内容已被其他程序修改，请刷新后重新编辑' },
  // 编辑器写回：非文本类文件（pdf/docx/图片/音视频）或目录不支持在线编辑
  KBB011: { httpStatus: 422, logLevel: 'warn', userMessage: '该文件类型不支持在线编辑，仅支持文本类文件' },
  KBF001: { httpStatus: 500, logLevel: 'error', userMessage: '文件解析失败，可能已损坏或格式受保护' },
  KBF002: { httpStatus: 500, logLevel: 'error', userMessage: '文件访问被拒绝，请检查权限' },
  KBF003: { httpStatus: 500, logLevel: 'error', userMessage: '缩略图生成失败' },

  // ── TS ────────────────────────────────────────────────────────────────────
  TSP001: { httpStatus: 400, logLevel: 'warn', userMessage: '参数格式错误：任务 ID 无效' },
  TSP002: { httpStatus: 400, logLevel: 'warn', userMessage: '分页参数超出允许范围' },
  TSP003: { httpStatus: 400, logLevel: 'warn', userMessage: '查询条件不合法' },
  TSP004: { httpStatus: 400, logLevel: 'warn', userMessage: '不支持的任务类型' },
  TSP005: { httpStatus: 400, logLevel: 'warn', userMessage: '任务参数与任务类型不匹配' },
  TSP006: { httpStatus: 400, logLevel: 'warn', userMessage: '优先级必须在 0~9 之间' },
  TSA001: { httpStatus: 403, logLevel: 'warn', userMessage: '当前知识库为只读模式，无法执行该操作' },
  TSB003: { httpStatus: 409, logLevel: 'warn', userMessage: '任务当前状态不满足该操作' },
  TSB004: { httpStatus: 409, logLevel: 'warn', userMessage: '任务状态正在变化，请刷新后重试' },
  TSB005: { httpStatus: 409, logLevel: 'warn', userMessage: '该知识库正有其他任务在写入，请稍后重试' },
  TSB006: { httpStatus: 422, logLevel: 'warn', userMessage: '进度文件版本不兼容（应用已升级），请重新开始该任务' },
  TSB007: { httpStatus: 422, logLevel: 'warn', userMessage: '该任务不支持断点续传，请取消后重新发起' },
  TSB008: { httpStatus: 409, logLevel: 'warn', userMessage: '任务已处于目标状态，无需重复操作' },
  TSB009: { httpStatus: 422, logLevel: 'warn', userMessage: '进度文件已丢失，可选择重新开始该任务' },
  TSB010: { httpStatus: 422, logLevel: 'warn', userMessage: '任务队列已满，请等待现有任务完成' },
  TSB011: { httpStatus: 422, logLevel: 'warn', userMessage: '关联的知识库已被删除，任务无法恢复' },
  TSB013: { httpStatus: 409, logLevel: 'warn', userMessage: '任务正在处理当前单元，暂停请求已排队，请稍候' },
  TSB404: { httpStatus: 404, logLevel: 'warn', userMessage: '任务不存在或已被清理' },
  TSF001: { httpStatus: 500, logLevel: 'error', userMessage: '保存任务进度失败，请查看日志' },
  TSF002: { httpStatus: 500, logLevel: 'error', userMessage: '进度文件已损坏，请重新开始该任务' },
  TSF003: { httpStatus: 500, logLevel: 'error', userMessage: '系统内部错误：任务执行器未就绪' },
  TSF004: { httpStatus: 500, logLevel: 'error', userMessage: '任务执行失败，请查看日志' },
  TSF005: { httpStatus: 500, logLevel: 'error', userMessage: '系统内部错误：任务执行器重复注册' },

  // ── AI ────────────────────────────────────────────────────────────────────
  AIP001: { httpStatus: 400, logLevel: 'warn', userMessage: '请求参数不合法' },
  AIP002: { httpStatus: 400, logLevel: 'warn', userMessage: '参数超出允许范围' },
  AIP003: { httpStatus: 400, logLevel: 'warn', userMessage: '查询条件不合法' },
  AIP004: { httpStatus: 400, logLevel: 'warn', userMessage: '不支持的任务类型' },
  AIA001: { httpStatus: 403, logLevel: 'warn', userMessage: '当前知识库为只读模式' },
  AIA002: { httpStatus: 403, logLevel: 'warn', userMessage: '非法来源，已拒绝' },
  AIB001: { httpStatus: 409, logLevel: 'warn', userMessage: '资源状态冲突' },
  AIB002: { httpStatus: 422, logLevel: 'warn', userMessage: 'AI 服务未配置，请先在设置中配置模型' },
  AIB003: { httpStatus: 422, logLevel: 'warn', userMessage: '当前文档未解析，请先完成解析' },
  AIB004: { httpStatus: 422, logLevel: 'warn', userMessage: 'AI 生成内容不合法，请重试' },
  AIB005: { httpStatus: 409, logLevel: 'warn', userMessage: '存在进行中的同类任务，请先等待或取消' },
  AIB006: { httpStatus: 409, logLevel: 'warn', userMessage: '操作冲突，请刷新后重试' },
  AIB007: { httpStatus: 422, logLevel: 'warn', userMessage: '输入内容过长' },
  AIB008: { httpStatus: 422, logLevel: 'warn', userMessage: '超出成本阈值，请确认后重试' },
  AIB009: { httpStatus: 409, logLevel: 'warn', userMessage: '该文档当前状态不支持此操作' },
  AIB010: { httpStatus: 422, logLevel: 'warn', userMessage: '只读知识库不可执行蒸馏' },
  AIB404: { httpStatus: 404, logLevel: 'warn', userMessage: '资源不存在' },
  AIB405: { httpStatus: 404, logLevel: 'warn', userMessage: '文档不存在' },
  AIB409: { httpStatus: 409, logLevel: 'warn', userMessage: '资源状态冲突' },
  AIF001: { httpStatus: 504, logLevel: 'error', userMessage: 'AI 调用超时，请稍后重试或检查网络' },
  AIF002: { httpStatus: 502, logLevel: 'error', userMessage: 'AI 服务返回错误，请稍后重试' },
  AIF003: { httpStatus: 500, logLevel: 'error', userMessage: 'AI 服务读取失败' },
  AIF004: { httpStatus: 500, logLevel: 'error', userMessage: '向量数据库异常，请重启应用' },
  AIF005: { httpStatus: 500, logLevel: 'error', userMessage: 'AI 服务未配置或不可用' },
  AIF006: { httpStatus: 500, logLevel: 'error', userMessage: 'AI 返回内容解析失败' },
  AIF007: { httpStatus: 500, logLevel: 'error', userMessage: 'AI 调用失败，请查看日志' },

  // ── GR ────────────────────────────────────────────────────────────────────
  GRP001: { httpStatus: 400, logLevel: 'warn', userMessage: '请求参数不合法' },
  GRP002: { httpStatus: 400, logLevel: 'warn', userMessage: '图谱连线不能指向文档自身' },
  GRP003: { httpStatus: 400, logLevel: 'warn', userMessage: '参数超出允许范围' },
  GRP004: { httpStatus: 400, logLevel: 'warn', userMessage: '查询条件不合法' },
  GRP005: { httpStatus: 400, logLevel: 'warn', userMessage: '更新内容为空，请提供至少一条变更' },
  GRA001: { httpStatus: 403, logLevel: 'warn', userMessage: '当前知识库为只读模式' },
  GRB002: { httpStatus: 409, logLevel: 'warn', userMessage: '该知识库已有图谱任务在运行，请等待完成' },
  GRB003: { httpStatus: 409, logLevel: 'warn', userMessage: '图谱任务状态冲突' },
  GRB004: { httpStatus: 422, logLevel: 'warn', userMessage: '图谱生成条件不满足' },
  GRB005: { httpStatus: 409, logLevel: 'warn', userMessage: '关系类型不合法，请检查后重试' },
  GRB006: { httpStatus: 409, logLevel: 'warn', userMessage: '该连线已存在，请勿重复添加' },
  GRB404: { httpStatus: 404, logLevel: 'warn', userMessage: '知识库不存在' },
  GRB405: { httpStatus: 404, logLevel: 'warn', userMessage: '连线的源或目标文档不存在，可能已被删除' },
  GRB409: { httpStatus: 409, logLevel: 'warn', userMessage: '资源状态冲突' },
  GRF001: { httpStatus: 500, logLevel: 'error', userMessage: '图谱数据读写失败，请查看日志' },
  GRF002: { httpStatus: 500, logLevel: 'error', userMessage: '关系抽取失败，请重试' },
  GRF003: { httpStatus: 500, logLevel: 'error', userMessage: '图谱导出失败' },
  GRF004: { httpStatus: 500, logLevel: 'error', userMessage: '图谱任务执行失败，请查看日志' },
  // 图谱关系抽取的前置依赖（embedding / LLM）整体不可用。
  // 区别于「真的没有关系」：此时必须让任务失败并提示，而不是产出 0 条边后报成功。
  GRF005: { httpStatus: 502, logLevel: 'error', userMessage: 'AI 服务不可用，未能生成文档关系。请检查 AI 设置或本地 embedding 模型是否已就绪' },

  // ── DP ────────────────────────────────────────────────────────────────────
  DPP001: { httpStatus: 400, logLevel: 'warn', userMessage: '请求参数不合法' },
  DPP002: { httpStatus: 400, logLevel: 'warn', userMessage: '参数超出允许范围' },
  DPP003: { httpStatus: 400, logLevel: 'warn', userMessage: '请求参数不合法' },
  DPP005: { httpStatus: 400, logLevel: 'warn', userMessage: '线索或回答为空或超出允许范围' },
  DPP006: { httpStatus: 400, logLevel: 'warn', userMessage: '追问目标不合法或状态未就绪' },
  DPA001: { httpStatus: 403, logLevel: 'warn', userMessage: '当前知识库为只读模式' },
  DPA002: { httpStatus: 403, logLevel: 'warn', userMessage: '非法文件路径，已拒绝访问' },
  DPB001: { httpStatus: 409, logLevel: 'warn', userMessage: '草稿状态冲突，请刷新后重试' },
  DPB002: { httpStatus: 409, logLevel: 'warn', userMessage: '目标文件已变更，草稿已失效，请重新生成' },
  DPB003: { httpStatus: 409, logLevel: 'warn', userMessage: '目标文档已删除，无法确认草稿' },
  DPB004: { httpStatus: 422, logLevel: 'warn', userMessage: '目标文件类型不允许覆盖' },
  DPB005: { httpStatus: 422, logLevel: 'warn', userMessage: '草稿文件已丢失' },
  DPB006: { httpStatus: 409, logLevel: 'warn', userMessage: '草稿已被处理，请刷新列表' },
  DPB404: { httpStatus: 404, logLevel: 'warn', userMessage: '草稿不存在' },
  DPB405: { httpStatus: 404, logLevel: 'warn', userMessage: '目标文档已被删除，无法继续操作' },
  DPB406: { httpStatus: 404, logLevel: 'warn', userMessage: '目标文件不存在，可能已被移动或删除' },
  DPB409: { httpStatus: 409, logLevel: 'warn', userMessage: '草稿状态已变化，请刷新后重试' },
  DPB410: { httpStatus: 409, logLevel: 'warn', userMessage: '操作冲突，请刷新后重试' },
  DPB411: { httpStatus: 403, logLevel: 'warn', userMessage: '知识库归属校验失败，已拒绝' },
  DPB423: { httpStatus: 423, logLevel: 'warn', userMessage: '待沉淀的认知尚未就绪，请先完成引导' },
  DPF001: { httpStatus: 500, logLevel: 'error', userMessage: '覆盖前备份失败，已中止操作以保护原文件' },
  DPF002: { httpStatus: 500, logLevel: 'error', userMessage: '覆盖失败，已尝试从备份还原' },
  DPF003: { httpStatus: 500, logLevel: 'error', userMessage: 'AI 生成失败，请稍后重试' },
  DPF004: { httpStatus: 500, logLevel: 'error', userMessage: '草稿写入失败，请查看日志' },
  DPF005: { httpStatus: 500, logLevel: 'error', userMessage: '认知缺口检测失败，请查看日志' },
};
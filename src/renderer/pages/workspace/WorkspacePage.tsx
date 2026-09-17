import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ROUTES } from '@/constants/routes';
import { useKbStore } from '@/stores';
import { useKbWritable } from '@/hooks/useKbWritable';
import { documentApi } from '@/api/document';
import { taskApi } from '@/api/task';
import { distillApi } from '@/api/distill';
import { kbApi } from '@/api/kb';
import client from '@/api/client';
import { kbKeys, documentKeys, taskKeys } from '@/api/queryKeys';
import type { TreeNode as ApiTreeNode, Task, ApiResponse } from '@/types';
import { MainLayout, openInspectionPanel, stampSeal } from '@/components/layout/MainLayout/MainLayout';
import { FileTree, type TreeNode } from '@/components/business/FileTree/FileTree';
import { FilePreview } from '@/components/business/FilePreview/FilePreview';
import { DistillCard } from '@/components/business/DistillCard/DistillCard';
import { GlobalTaskBar, type TaskSummary } from '@/components/business/GlobalTaskBar/GlobalTaskBar';
import { TaskProgressPanel } from '@/components/business/TaskProgressPanel/TaskProgressPanel';
import { ResumeTaskBanner } from '@/components/business/ResumeTaskBanner/ResumeTaskBanner';
import { DiskWarningBanner } from '@/components/business/DiskWarningBanner/DiskWarningBanner';
import { CostConfirmDialog } from '@/components/business/CostConfirmDialog/CostConfirmDialog';
import { ReadonlyGuard } from '@/components/business/ReadonlyGuard/ReadonlyGuard';
import { KbSwitcher } from '@/components/business/KbSwitcher/KbSwitcher';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { Spinner } from '@/components/ui/Spinner/Spinner';
import { Plus, FolderOpen, Download, FilePlus2, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { revealFromTo } from '@/components/business/SelectionLight/SelectionLight';

/**
 * 将 API TreeNode 转换为 FileTree 所需的 TreeNode。
 * 只附加 FileTree 的展开态，其余字段原样透传。
 *
 * 此前此处凭空构造了 id / path / ext（领域模型并不存在这三个字段），
 * 并把 type 映成 'folder'，而 FileTree 判定目录用的是 'dir'，
 * 导致：目录无法按目录渲染、选中态 `relPath === undefined` 恒真而多选。
 */
function toTreeNodes(apiNodes: ApiTreeNode[]): TreeNode[] {
  return apiNodes.map((node) => ({
    name: node.name,
    relPath: node.relPath,
    type: node.type,
    docId: node.docId,
    parseStatus: node.parseStatus,
    fileSize: node.fileSize,
    // 展开态由父组件受控管理（expandedSet），初始收起
    isExpanded: false,
    children: node.children ? toTreeNodes(node.children) : [],
  }));
}

/** 按相对路径在文件中查找节点（含子目录递归） */
function findNodeInTree(nodes: TreeNode[], path: string | undefined): TreeNode | null {
  if (!path) return null;
  for (const node of nodes) {
    if (node.relPath === path) return node;
    if (node.children) {
      const found = findNodeInTree(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

export function WorkspacePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { currentKbId, currentKbName, setCurrentKbId } = useKbStore();
  const { writable } = useKbWritable();
  const queryClient = useQueryClient();

  // 状态
  const [selectedPath, setSelectedPath] = useState<string | undefined>();
  const [selectedDocId, setSelectedDocId] = useState<string | undefined>();
  const [keywords, setKeywords] = useState('');
  const [isTaskBarExpanded, setIsTaskBarExpanded] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [showCostConfirm, setShowCostConfirm] = useState(false);
  const [distillTargetType, setDistillTargetType] = useState<'file' | 'folder'>('file');
  const [selectedNode, setSelectedNode] = useState<TreeNode | null>(null);
  /** 新建文档后待进入编辑态的文档 id（用于 FilePreview initialMode） */
  const [newDocEditId, setNewDocEditId] = useState<string | null>(null);
  /** 受控展开集合：relPath 为键（目录 docId 可能为 null，relPath 才是稳定身份） */
  const [expandedSet, setExpandedSet] = useState<Set<string>>(new Set());
  /** 当前知识库名缓存（导入/跳转 IPC 需要；以 kbDetail 回写为准） */
  const currentKbNameRef = useRef<string | null>(null);
  useEffect(() => {
    currentKbNameRef.current = currentKbName;
  }, [currentKbName]);
  /** 解析卡死保护：记录进入 parsing 状态的时间戳，超阈值强制刷新 */
  const parsingStartRef = useRef<number | null>(null);

  // 深链定位
  const deepLinkPath = searchParams.get('path') ?? undefined;

  // 查询：知识库详情
  const { data: kbDetail } = useQuery({
    queryKey: kbKeys.detail(currentKbId!),
    queryFn: async () => {
      if (!currentKbId) return null;
      return await kbApi.get(currentKbId);
    },
    enabled: !!currentKbId,
  });

  // 查询：文件树
  // 树查询：解析状态尚未同步（当前选中文档仍在解析）时轮询自愈
  const parsingRef = useRef(false);
  const {
    data: apiTreeData,
    isLoading: isTreeLoading,
    isError: isTreeError,
    refetch: refetchTree,
  } = useQuery({
    queryKey: documentKeys.tree(currentKbId!),
    queryFn: async () => {
      if (!currentKbId) return [];
      return await documentApi.getTree(currentKbId);
    },
    enabled: !!currentKbId,
    // 选中节点仍 'parsing' 时轮询树，解析完成 → 树刷新 → liveParseStatus 转正常 → 预览自愈
    refetchInterval: () => (parsingRef.current ? 4000 : false),
  });

  // 查询：当前选中文档的预览
  // 必须置于引用它的「卡死保护」useEffect 之前，否则该 effect 的依赖数组在渲染期
  // 立即求值时会访问尚未初始化的 refetchPreview，触发 TDZ：Cannot access 'refetchPreview' before initialization
  const {
    data: preview,
    isLoading: isPreviewLoading,
    refetch: refetchPreview,
  } = useQuery({
    queryKey: documentKeys.preview(selectedDocId!),
    queryFn: async () => {
      if (!selectedDocId) return null;
      return await documentApi.preview(selectedDocId);
    },
    enabled: !!selectedDocId,
  });

  const baseTreeData = toTreeNodes(apiTreeData ?? []);

  // 展开态注入：toTreeNodes 初始 isExpanded 全为 false，受控集合驱动展开/收起
  const treeData = useMemo(() => {
    const inject = (nodes: TreeNode[]): TreeNode[] =>
      nodes.map((node) => ({
        ...node,
        isExpanded: expandedSet.has(node.relPath),
        children: node.children ? inject(node.children) : [],
      }));
    return inject(baseTreeData);
  }, [baseTreeData, expandedSet]);

  // 选中节点的「实时」parseStatus：随树的轮询/失效自动同步，
  // 避免 selectedNode 快照停留在 'parsing' 导致预览永远显示「解析中…」。
  const liveSelectedNode = useMemo(
    () => findNodeInTree(treeData, selectedPath),
    [treeData, selectedPath]
  );
  // FIX：只要 liveSelectedNode 存在于树中，就绝对信任它的 parseStatus，
  // 不再回退到 stale 的 selectedNode。若后端未返回该字段，按 'pending' 处理。
  const liveParseStatus = liveSelectedNode != null
    ? (liveSelectedNode.parseStatus ?? 'pending')
    : (selectedNode?.parseStatus ?? 'pending');

  // 树是否需持续轮询：选中文档解析中，或树上仍存在解析中节点
  useEffect(() => {
    const anyParsing = (() => {
      const scan = (nodes: TreeNode[]): boolean =>
        nodes.some((n) => n.parseStatus === 'parsing' || (n.children && scan(n.children)));
      return scan(treeData);
    })();
    const isParsing = liveParseStatus === 'parsing';
    parsingRef.current = anyParsing || isParsing;

    // 卡死保护计时器：进入/退出 parsing 时记录时间戳
    if (isParsing) {
      if (parsingStartRef.current == null) {
        parsingStartRef.current = Date.now();
      }
    } else {
      parsingStartRef.current = null;
    }
  }, [treeData, liveParseStatus]);

  // 卡死保护：若单文档持续 parsing 超过 30 秒，强制刷新树与预览
  useEffect(() => {
    if (liveParseStatus !== 'parsing' || parsingStartRef.current == null) return;
    const stuckTimer = setInterval(() => {
      const elapsed = Date.now() - (parsingStartRef.current ?? 0);
      if (elapsed > 30000) {
        void refetchTree();
        if (selectedDocId) void refetchPreview();
        parsingStartRef.current = Date.now(); // 重置计时，避免疯狂刷新
      }
    }, 5000);
    return () => clearInterval(stuckTimer);
  }, [liveParseStatus, refetchTree, refetchPreview, selectedDocId]);

  // 查询：任务列表
  const {
    data: taskList,
    refetch: refetchTasks,
  } = useQuery({
    queryKey: taskKeys.list(),
    queryFn: async () => {
      const res = await taskApi.list({ kbId: currentKbId! });
      return res.items;
    },
    enabled: !!currentKbId,
    refetchInterval: 3000,
  });

  // 是否仍有后台活动（导入/解析）任务
  const hasActiveTasks =
    (taskList?.some((t) => t.status === 'running' || t.status === 'paused') ?? false);
  const prevActiveRef = useRef(hasActiveTasks);

  // 后台导入/解析全部结束后，刷新文件树以同步各文档最终的 parseStatus。
  // 此前树只在「新建/导入提交」时失效，若单文档解析在导入回调之后才完成，
  // parseStatus 会永久停在 'parsing'，预览永远显示「解析中…」。
  useEffect(() => {
    const was = prevActiveRef.current;
    prevActiveRef.current = hasActiveTasks;
    if (was && !hasActiveTasks) {
      void refetchTree();
      // 骑缝章（结尾时刻）：全部任务收尾，状态栏盖一枚朱砂印
      stampSeal('讫');
    }
  }, [hasActiveTasks, refetchTree]);

  // 转换任务列表为摘要
  const taskSummaries: TaskSummary[] = (taskList ?? [])
    .filter((t) => t.status === 'running' || t.status === 'paused' || t.status === 'failed')
    .map((t) => ({
      id: t.id,
      type: t.type === 'distill_file' || t.type === 'distill_folder' ? 'distill' : t.type,
      progress: null,
      status: t.status === 'failed' ? 'error' : t.status === 'paused' ? 'paused' : 'running',
      name: taskDisplayName(t),
    }));

  // 处理节点选择
  const handleSelectNode = useCallback((node: TreeNode) => {
    setSelectedPath(node.relPath);
    setSelectedNode(node);
    if (node.type === 'file') {
      setSelectedDocId(node.docId ?? undefined);
      // 选中文档 → 呼出右侧检查面板（蒸馏/任务覆盖浮层）
      openInspectionPanel();
      // 递火：从目录骨刻痕把火光递进内容纸面（等渲染挂载后再取目标矩形）
      requestAnimationFrame(() => {
        const from = document.querySelector(`[data-select-path="${CSS.escape(node.relPath)}"]`);
        const to = document.getElementById('kb-content-pane');
        revealFromTo(from, to?.firstElementChild ?? to);
      });
    } else {
      setSelectedDocId(undefined);
    }
  }, []);

  // 处理展开/折叠：受控集合驱动（修复：此前为空实现导致文件夹点击永远展不开）
  const handleToggleExpand = useCallback((nodeId: string) => {
    setExpandedSet((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, []);

  // 知识库切换后展开态重置（避免新库同名路径误展开）
  useEffect(() => {
    setExpandedSet(new Set());
    setNewDocEditId(null);
  }, [currentKbId]);

  // 深链定位：逐层展开祖先目录，否则子层节点不可见（修复：深链只选中不展开）
  useEffect(() => {
    if (!deepLinkPath) return;
    setExpandedSet((prev) => {
      const next = new Set(prev);
      const segs = deepLinkPath.split('/');
      segs.pop();
      let acc = '';
      for (const seg of segs) {
        acc = acc ? `${acc}/${seg}` : seg;
        next.add(acc);
      }
      return next;
    });
  }, [deepLinkPath]);

  // 资源管理器定位（文件→选中，文件夹→进入目录）；非桌面环境提示不可用
  const handleRevealNode = useCallback(
    (node: TreeNode) => {
      if (!currentKbName || !window.kbBridge) {
        toast.error('当前环境不支持打开资源管理器（仅桌面端可用）');
        return;
      }
      void window.kbBridge.revealKbPath(currentKbName, node.relPath).then((err) => {
        if (err) toast.error(err);
      });
    },
    [currentKbName]
  );

  // 用系统默认程序打开节点
  const handleOpenNodeExternally = useCallback(
    (node: TreeNode) => {
      if (!currentKbName || !window.kbBridge) {
        toast.error('当前环境不支持系统打开（仅桌面端可用）');
        return;
      }
      void window.kbBridge.openKbPath(currentKbName, node.relPath).then((err) => {
        if (err) toast.error(err);
      });
    },
    [currentKbName]
  );

  // 处理导入文件夹：桌面端走「主进程拷贝目录 → 相对路径异步导入」，浏览器环境提示不可用
  const importMutation = useMutation({
    mutationFn: async (args: { dir: string; kbName: string }) => {
      if (!currentKbId) throw new Error('未选择知识库');
      if (!window.kbBridge) throw new Error('仅桌面端支持导入文件夹');
      const rel = await window.kbBridge.importExternalFolder(args.kbName, args.dir);
      if (!rel) {
        throw new Error('目录已在知识库内，无需重复导入');
      }
      const target = rel === '' ? '/' : rel;
      const res = await documentApi.scan(currentKbId, { dir: target });
      if (res.exceededLimits) {
        toast.warning(
          `目录超过硬上限（层级＞32 或单次＞20000 文件），已跳过越界部分`,
        );
      }
      return res;
    },
    onSuccess: () => {
      toast.success('导入完成');
      queryClient.invalidateQueries({ queryKey: documentKeys.tree(currentKbId!) });
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
    },
    onError: (err: unknown) => {
      const msg =
        (err as { message?: string })?.message ?? '导入失败，请检查目录是否可读';
      toast.error(msg);
    },
  });

  // 处理导入文件夹
  const handleImportFolder = useCallback(() => {
    if (!currentKbId) {
      toast.error('请先选择知识库');
      return;
    }
    if (!window.kbBridge) {
      toast.error('仅桌面端支持导入文件夹（浏览器预览不可用）');
      return;
    }
    setIsImporting(true);
    const kbName = currentKbNameRef.current;
    if (!kbName) {
      toast.error('知识库名缺失，无法导入');
      setIsImporting(false);
      return;
    }
    window.kbBridge
      .openPathDialog()
      .then((dir) => {
        if (!dir) return null;
        return importMutation.mutateAsync({ dir, kbName });
      })
      .catch((err: unknown) => {
        const msg = (err as { message?: string })?.message ?? '导入失败';
        toast.error(msg);
      })
      .finally(() => setIsImporting(false));
  }, [currentKbId, importMutation]);

  const handleDropImport = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) return;
      // 拖拽导入暂未接通相对路径换算（File.path 与库根目录映射需要主进程配合），
      // 提示用户改用「导入文件夹」按钮，避免静默无响应
      void paths;
      toast.info('拖拽导入即将支持，请点击「导入文件夹」选择目录');
    },
    []
  );

  // 新建 Markdown 文档
  const createDocMutation = useMutation({
    mutationFn: async () => {
      if (!currentKbId) throw new Error('请先选择知识库');
      return documentApi.create(currentKbId, { name: '未命名.md' });
    },
    onSuccess: (doc) => {
      toast.success('已创建新文档');
      setNewDocEditId(doc.id);
      // 展开根目录，刷新树后选中新文档
      setExpandedSet((prev) => {
        const next = new Set(prev);
        next.add('/');
        return next;
      });
      queryClient.invalidateQueries({ queryKey: documentKeys.tree(currentKbId!) });
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
      setSelectedPath(doc.relPath);
      setSelectedNode({
        name: doc.name,
        relPath: doc.relPath,
        type: 'file',
        docId: doc.id,
        parseStatus: doc.parseStatus,
        fileSize: doc.sizeBytes,
        isExpanded: false,
        children: [],
      });
      setSelectedDocId(doc.id);
    },
    onError: (err: unknown) => {
      const msg =
        (err as { response?: { data?: { message?: string } }; message?: string })?.response?.data
          ?.message ?? (err as { message?: string })?.message ?? '新建文档失败';
      toast.error(msg);
    },
  });

  // 右键菜单：不传自定义实现，交给 FileTree 内置菜单（展开/收起、打开所在位置、系统程序打开）

  // 处理蒸馏请求
  const handleRequestDistill = useCallback(() => {
    // 未选中任何节点时直接拦截，避免弹窗提交后才报「缺少参数」（缺陷 #12）
    if (!selectedNode) {
      toast.error('请先选择一个文件或文件夹');
      return;
    }
    setDistillTargetType(selectedNode.type === 'dir' ? 'folder' : 'file');
    setShowCostConfirm(true);
  }, [selectedNode]);

  // 确认蒸馏
  const distillMutation = useMutation({
    mutationFn: async () => {
      if (!currentKbId || !selectedDocId) throw new Error('缺少参数');
      return distillApi.startDistill(currentKbId, { docId: selectedDocId });
    },
    onSuccess: () => {
      setShowCostConfirm(false);
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
    },
    onError: (err: any) => {
      setShowCostConfirm(false);
      const msg = err?.response?.data?.message || err?.message || '蒸馏失败，请检查文档是否已解析';
      toast.error(msg);
    },
  });

  const handleConfirmDistill = useCallback(() => {
    distillMutation.mutate();
  }, [distillMutation]);

  // 处理任务操作
  const handlePause = useCallback((taskId: string) => {
    taskApi.pause(taskId);
    queryClient.invalidateQueries({ queryKey: taskKeys.list() });
  }, [queryClient]);

  const handleResume = useCallback((taskId: string) => {
    taskApi.resume(taskId);
    queryClient.invalidateQueries({ queryKey: taskKeys.list() });
  }, [queryClient]);

  const handleCancel = useCallback((taskId: string) => {
    taskApi.cancel(taskId);
    queryClient.invalidateQueries({ queryKey: taskKeys.list() });
  }, [queryClient]);

  const handleViewLog = useCallback((_taskId: string) => {
    if (!window.kbBridge) {
      toast.error('当前环境不支持打开日志目录（仅桌面端可用）');
      return;
    }
    void window.kbBridge.openLogFolder();
  }, []);

  const handleDiscard = useCallback((taskId: string) => {
    queryClient.invalidateQueries({ queryKey: taskKeys.list() });
  }, [queryClient]);

  const handleResumeAll = useCallback(() => {
    refetchTasks();
  }, [refetchTasks]);

  // 深链定位
  useEffect(() => {
    if (deepLinkPath && treeData.length > 0) {
      const targetNode = findNodeInTree(treeData, deepLinkPath);
      if (targetNode) {
        handleSelectNode(targetNode);
      }
    }
  }, [deepLinkPath, treeData, handleSelectNode]);

  // 切换知识库
  const handleSwitchKb = useCallback((kbId: number) => {
    // 只切 id：name/isReadonly 由后端详情权威回写，避免写入 null（缺陷 #15）
    setCurrentKbId(kbId);
    navigate(ROUTES.WORKSPACE);
  }, [setCurrentKbId, navigate]);

  // 筛选关键字
  const filteredNodes = keywords
    ? filterTreeByKeyword(treeData, keywords)
    : treeData;

  // 计算磁盘剩余
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  useEffect(() => {
    const checkDisk = async () => {
      try {
        // 必须走 client（自动携带 LocalToken），原生 fetch 不带 token 会 401 导致预警静默失效（缺陷 P2-3）
        const res = await client.get<ApiResponse<{ freeBytes: number | null }>>('/system/disk');
        setFreeBytes(res.data.data?.freeBytes ?? null);
      } catch {
        // ignore
      }
    };
    checkDisk();
  }, []);

  // 渲染内容区
  const renderMainContent = () => {
    if (!currentKbId) {
      return (
        <EmptyState
          icon={<FolderOpen size={32} className="text-text-tertiary" />}
          title="请选择知识库"
          description="返回知识库管理页面选择一个知识库"
          action={
            <Button onClick={() => navigate(ROUTES.KB_LIST)}>
              前往知识库管理
            </Button>
          }
        />
      );
    }

    if (!selectedDocId) {
      return (
        <EmptyState
          icon={<Download size={32} className="text-text-tertiary" />}
          title="选择文件预览"
          description="从左侧文件树中选择一个文件以预览其内容"
          className="py-20"
        />
      );
    }

    return (
      <FilePreview
        docId={selectedDocId}
        kbId={String(currentKbId)}
        initialMode={newDocEditId === selectedDocId ? 'edit' : 'preview'}
        parseStatus={liveParseStatus ?? 'pending'}
        isReadonly={!writable}
        onRequestDistill={handleRequestDistill}
        preview={preview}
        isPreviewLoading={isPreviewLoading}
        onPreviewRetry={refetchPreview}
      />
    );
  };

  return (
    <MainLayout
      header={
        <div className="flex h-full items-center gap-4">
          <KbSwitcher
            currentKbId={currentKbId}
            onChange={handleSwitchKb}
          />
          <span className="text-body font-medium text-text-primary">工作台</span>
          <div className="ml-auto flex items-center gap-2">
            <ReadonlyGuard disabled={!writable}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => createDocMutation.mutate()}
                disabled={createDocMutation.isPending}
                isLoading={createDocMutation.isPending}
              >
                <FilePlus2 size={14} className="shrink-0" />
                新建文档
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleImportFolder}
                disabled={isImporting}
                isLoading={isImporting}
              >
                <Plus size={14} className="shrink-0" />
                导入文件夹
              </Button>
            </ReadonlyGuard>
          </div>
        </div>
      }
      banner={
        <>
          {freeBytes != null && freeBytes < 500 * 1024 * 1024 && (
            <DiskWarningBanner
              freeBytes={freeBytes}
              onIgnore={() => setFreeBytes(null)}
            />
          )}
          {taskSummaries.some((t) => t.status === 'running' || t.status === 'paused') && (
            <ResumeTaskBanner
              pendingTasks={taskSummaries.filter((t) => t.status === 'running' || t.status === 'paused')}
              onResumeAll={handleResumeAll}
              onDismiss={() => {}}
            />
          )}
        </>
      }
      sidebar={
        <div className="flex h-full flex-col">
          {/* 搜索框 */}
          <div className="px-2 py-2">
            <input
              type="text"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="搜索文件…"
              className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-body-sm text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <FileTree
            treeData={filteredNodes}
            selectedPath={selectedPath}
            keywords={keywords}
            isReadonly={!writable}
            onSelectNode={handleSelectNode}
            onToggleExpand={handleToggleExpand}
            onImportFolder={handleImportFolder}
            onDropImport={handleDropImport}
            onReveal={handleRevealNode}
            onOpenExternally={handleOpenNodeExternally}
          />
        </div>
      }
      aside={
        <div className="flex h-full flex-col gap-4 overflow-hidden p-4">
          <div className="shrink-0">
            <DistillCard
              content={null}
              targetType={selectedNode?.type === 'dir' ? 'folder' : 'file'}
              isDistilling={distillMutation.isPending}
              isReadonly={!writable}
              disabled={!selectedNode}
              onRedistill={handleRequestDistill}
            />
          </div>
          <div className="flex-1 overflow-hidden">
            <TaskProgressPanel
              tasks={taskList ?? []}
              isReadonly={!writable}
              onPause={handlePause}
              onResume={handleResume}
              onCancel={handleCancel}
              onDiscard={handleDiscard}
              onViewLog={handleViewLog}
            />
          </div>
        </div>
      }
      statusbar={
        <div className="flex h-full items-center gap-6 text-caption">
          <span className="truncate max-w-[200px]">
            {selectedPath ?? currentKbName ?? '工作台'}
          </span>
          {selectedNode?.fileSize != null && (
            <span>{formatBytes(selectedNode.fileSize)}</span>
          )}
          <span className="text-text-tertiary">
            任务：{(taskList?.length ?? 0)} 个
          </span>
          {freeBytes != null && (
            <span className={freeBytes < 500 * 1024 * 1024 ? 'text-warning' : 'text-text-tertiary'}>
              磁盘剩余：{formatBytes(freeBytes)}
            </span>
          )}
        </div>
      }
    >
      {/* 全局任务进度条 */}
      <GlobalTaskBar
        tasks={taskSummaries}
        isExpanded={isTaskBarExpanded}
        onToggleExpand={() => setIsTaskBarExpanded((v) => !v)}
        onPause={handlePause}
        onResume={handleResume}
        onViewLog={handleViewLog}
      />
      
      {/* 主内容区 */}
      <div id="kb-content-pane" className="flex h-full flex-1 flex-col overflow-hidden lantern-paper glow-wash ink-frame bg-surface">
        {isTreeLoading ? (
          <div className="flex h-full items-center justify-center">
            <Spinner className="h-8 w-8 text-primary" />
          </div>
        ) : isTreeError ? (
          <EmptyState
            icon={<AlertTriangle size={32} className="text-error" />}
            title="加载失败"
            description="文件树加载失败，请检查网络连接或刷新重试"
            action={
              // 不能直接把 refetchTree 交给 onClick：React 会把 MouseEvent 当作 refetch 的 options 传入
              <Button onClick={() => void refetchTree()}>
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <polyline points="23 4 23 10 17 10" />
                  <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
                </svg>
                重试
              </Button>
            }
            className="py-20"
          />
        ) : (
          renderMainContent()
        )}
      </div>

      {/* 成本确认对话框 */}
      {showCostConfirm && (
        <CostConfirmDialog
          targetType={distillTargetType}
          estimatedCost="1000-5000 tokens"
          onConfirm={handleConfirmDistill}
          onCancel={() => setShowCostConfirm(false)}
          isLoading={distillMutation.isPending}
        />
      )}
    </MainLayout>
  );
}

function taskDisplayName(task: Task): string {
  // 后端 TaskDto 未下发 payload 字段，此处必须防御性取值，否则整页崩溃
  const payload = task.payload as
    | { kind?: string; sourcePath?: string; docIds?: string[] }
    | undefined;
  switch (payload?.kind) {
    case 'import':
      return `导入：${payload?.sourcePath?.split('/').pop() ?? '未知'}`;
    case 'parse':
      return `解析：${payload?.docIds?.length ?? 0} 个文件`;
    case 'distill_file':
      return '文档蒸馏';
    case 'distill_folder':
      return '馆长寄语';
    default:
      return task.type;
  }
}

function filterTreeByKeyword(nodes: TreeNode[], keyword: string): TreeNode[] {
  const lowerKeyword = keyword.toLowerCase();
  return nodes.reduce<TreeNode[]>((acc, node) => {
    if (node.name.toLowerCase().includes(lowerKeyword)) {
      acc.push({ ...node, children: [] });
    } else if (node.children) {
      const filteredChildren = filterTreeByKeyword(node.children, keyword);
      if (filteredChildren.length > 0) {
        acc.push({ ...node, children: filteredChildren });
      }
    }
    return acc;
  }, []);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

WorkspacePage.displayName = 'WorkspacePage';

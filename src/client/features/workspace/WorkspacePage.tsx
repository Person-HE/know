import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderOpen, FilePlus2, Files, ScanSearch, Layers3 } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell, openInspectionPanel, stampSeal, emitTaskProgress } from '@/app/layout/AppShell';
import {
  Button, EmptyState, Spinner, Input,
  PageHeader, Panel, SectionHeader, StatusPill,
} from '@/ui';
import { useKbStore } from '@/shared/stores';
import { useKbWritable } from '@/shared/hooks';
import { documentApi, taskApi, distillApi, systemApi } from '@/shared/api';
import { documentKeys, taskKeys } from '@/shared/api/queryKeys';
import type { TreeNode as ApiTreeNode } from '@/shared/types';
import {
  FileTree,
  type TreeNode,
  FilePreview,
  DistillCard,
  TaskProgressPanel,
  CostConfirmDialog,
  KbSwitcher,
  DiskWarningBanner,
} from '@/shared/components';

function toTreeNodes(apiNodes: ApiTreeNode[]): TreeNode[] {
  return apiNodes.map((node) => ({
    name: node.name,
    relPath: node.relPath,
    type: node.type,
    docId: node.docId,
    parseStatus: node.parseStatus,
    fileSize: node.fileSize,
    isExpanded: false,
    children: node.children ? toTreeNodes(node.children) : [],
  }));
}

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

function taskPhase(type: string): string {
  const map: Record<string, string> = {
    import: '导入',
    parse: '解冻',
    distill_file: '融水·文件',
    distill_folder: '融水·文件夹',
    index: '索引',
    graph: '裂隙成网',
  };
  return map[type] ?? type;
}

export function WorkspacePage() {
  const [searchParams] = useSearchParams();
  const { currentKbId, currentKbName } = useKbStore();
  const { writable } = useKbWritable();
  const queryClient = useQueryClient();

  const [selectedPath, setSelectedPath] = useState<string | undefined>();
  const [selectedDocId, setSelectedDocId] = useState<string | undefined>();
  const [keywords, setKeywords] = useState('');
  const [showCostConfirm, setShowCostConfirm] = useState(false);
  const [distillTargetType, setDistillTargetType] = useState<'file' | 'folder'>('file');
  const [selectedNode, setSelectedNode] = useState<TreeNode | null>(null);
  const [newDocEditId, setNewDocEditId] = useState<string | null>(null);
  const [expandedSet, setExpandedSet] = useState<Set<string>>(new Set());
  const currentKbNameRef = useRef<string | null>(null);
  useEffect(() => {
    currentKbNameRef.current = currentKbName;
  }, [currentKbName]);
  const parsingStartRef = useRef<number | null>(null);
  const deepLinkPath = searchParams.get('path') ?? undefined;
  const frozen = !writable;

  const parsingRef = useRef(false);
  const {
    data: apiTreeData,
    isLoading: isTreeLoading,
    isError: isTreeError,
    refetch: refetchTree,
  } = useQuery({
    queryKey: documentKeys.tree(currentKbId!),
    queryFn: () => documentApi.getTree(currentKbId!),
    enabled: !!currentKbId,
    refetchInterval: () => (parsingRef.current ? 4000 : false),
  });

  const {
    data: preview,
    isLoading: isPreviewLoading,
    refetch: refetchPreview,
  } = useQuery({
    queryKey: documentKeys.preview(selectedDocId!),
    queryFn: () => documentApi.preview(selectedDocId!),
    enabled: !!selectedDocId,
  });

  const baseTreeData = useMemo(() => toTreeNodes(Array.isArray(apiTreeData) ? apiTreeData : []), [apiTreeData]);
  const treeData = useMemo(() => {
    const inject = (nodes: TreeNode[]): TreeNode[] =>
      nodes.map((node) => ({
        ...node,
        isExpanded: expandedSet.has(node.relPath),
        children: node.children ? inject(node.children) : [],
      }));
    return inject(baseTreeData);
  }, [baseTreeData, expandedSet]);

  const liveSelectedNode = useMemo(
    () => findNodeInTree(treeData, selectedPath),
    [treeData, selectedPath]
  );
  const liveParseStatus =
    liveSelectedNode != null
      ? (liveSelectedNode.parseStatus ?? 'pending')
      : (selectedNode?.parseStatus ?? 'pending');

  useEffect(() => {
    const anyParsing = (() => {
      const scan = (nodes: TreeNode[]): boolean =>
        nodes.some((n) => n.parseStatus === 'parsing' || (n.children && scan(n.children)));
      return scan(treeData);
    })();
    const isParsing = liveParseStatus === 'parsing';
    parsingRef.current = anyParsing || isParsing;
    if (isParsing) {
      if (parsingStartRef.current == null) parsingStartRef.current = Date.now();
    } else {
      parsingStartRef.current = null;
    }
  }, [treeData, liveParseStatus]);

  useEffect(() => {
    if (liveParseStatus !== 'parsing' || parsingStartRef.current == null) return;
    const stuckTimer = setInterval(() => {
      const elapsed = Date.now() - (parsingStartRef.current ?? 0);
      if (elapsed > 30000) {
        void refetchTree();
        if (selectedDocId) void refetchPreview();
        parsingStartRef.current = Date.now();
      }
    }, 5000);
    return () => clearInterval(stuckTimer);
  }, [liveParseStatus, refetchTree, refetchPreview, selectedDocId]);

  const { data: taskList } = useQuery({
    queryKey: taskKeys.list(),
    queryFn: async () => {
      const res = await taskApi.list({ kbId: currentKbId! });
      return res.items ?? res;
    },
    enabled: !!currentKbId,
    /* 仅在有跑动/暂停的任务时轮询；空闲时不再每 3 秒全页重渲染
       （此前无论有无任务都 3s 一刷，拖慢了一切点击反馈）。 */
    refetchInterval: (query) => {
      const items = (query.state.data ?? []) as Array<{ status?: string }>;
      const busy = items.some((t) => t.status === 'running' || t.status === 'paused');
      return busy ? 2000 : false;
    },
  });

  const { data: diskInfo } = useQuery({
    queryKey: ['system', 'disk'],
    queryFn: () => systemApi.getDiskInfo(),
    refetchInterval: 60_000,
  });

  const tasks = Array.isArray(taskList) ? taskList : [];
  const activeTasks = tasks.filter((t) => t.status === 'running' || t.status === 'paused');
  const hasActiveTasks = activeTasks.length > 0;
  const prevActiveRef = useRef(hasActiveTasks);

  useEffect(() => {
    if (hasActiveTasks) {
      const first = activeTasks[0];
      emitTaskProgress({
        percent: 50,
        phase: taskPhase(first?.type ?? 'task'),
        state: 'running',
        message: null,
      });
    } else {
      emitTaskProgress({ percent: 0, phase: '待机', state: 'idle', message: null });
    }
  }, [hasActiveTasks, activeTasks]);

  useEffect(() => {
    const was = prevActiveRef.current;
    prevActiveRef.current = hasActiveTasks;
    if (was && !hasActiveTasks) {
      void refetchTree();
      stampSeal('冻融完成');
    }
  }, [hasActiveTasks, refetchTree]);

  const handleSelectNode = useCallback((node: TreeNode) => {
    setSelectedPath(node.relPath);
    setSelectedNode(node);
    if (node.type === 'file') {
      setSelectedDocId(node.docId ?? undefined);
      openInspectionPanel();
    } else {
      setSelectedDocId(undefined);
    }
  }, []);

  const handleToggleExpand = useCallback((nodeId: string) => {
    setExpandedSet((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  useEffect(() => {
    setExpandedSet(new Set());
    setNewDocEditId(null);
  }, [currentKbId]);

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

  const importMutation = useMutation({
    mutationFn: async (dir: string) => {
      if (!currentKbId) throw new Error('未选择样方');
      if (!window.kbBridge) throw new Error('仅桌面端支持导入文件夹');
      const kbName = currentKbNameRef.current ?? '';
      const rel = await window.kbBridge.importExternalFolder(kbName, dir);
      if (!rel) throw new Error('目录已在样方内，无需重复导入');
      const target = rel === '' ? '/' : rel;
      const res = await documentApi.scan(currentKbId, { dir: target });
      if (res.exceededLimits) toast.warning('目录超过硬上限，已跳过越界部分');
      return res;
    },
    onSuccess: () => {
      toast.success('导入完成');
      queryClient.invalidateQueries({ queryKey: documentKeys.tree(currentKbId!) });
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
    },
    onError: (err: Error) => toast.error(err.message || '导入失败'),
  });

  const createDocMutation = useMutation({
    mutationFn: async () => {
      if (!currentKbId) throw new Error('未选择样方');
      return documentApi.create(currentKbId, { name: '未命名.md' });
    },
    onSuccess: (doc) => {
      toast.success('已创建文档');
      setNewDocEditId(doc.id);
      setSelectedDocId(doc.id);
      setSelectedPath(doc.relPath);
      queryClient.invalidateQueries({ queryKey: documentKeys.tree(currentKbId!) });
      openInspectionPanel();
    },
    onError: (err: Error) => toast.error(err.message || '创建失败'),
  });

  const distillMutation = useMutation({
    mutationFn: async () => {
      if (!currentKbId) throw new Error('未选择样方');
      if (distillTargetType === 'file') {
        if (!selectedDocId) throw new Error('请先选择文件');
        return distillApi.startDistill(currentKbId, { docId: selectedDocId });
      }
      return distillApi.startDistill(currentKbId, {
        folderRelPath: selectedNode?.relPath ?? '',
        recursive: true,
      });
    },
    onSuccess: () => {
      toast.success('融水汇集任务已提交');
      setShowCostConfirm(false);
      queryClient.invalidateQueries({ queryKey: taskKeys.list() });
      openInspectionPanel();
    },
    onError: (err: Error) => toast.error(err.message || '蒸馏失败'),
  });

  const handleImport = useCallback(() => {
    if (!window.kbBridge) {
      toast.error('仅桌面端支持导入');
      return;
    }
    void window.kbBridge.openPathDialog().then((dir: string | null) => {
      if (dir) importMutation.mutate(dir);
    });
  }, [importMutation]);

  return (
    <AppShell
      header={
        <>
          <KbSwitcher currentKbId={currentKbId} onChange={(id) => id && void id} />
          <Button
            size="sm"
            variant="secondary"
            disabled={frozen || !currentKbId}
            title={frozen ? '当前样方为封冻（只读）' : undefined}
            onClick={() => createDocMutation.mutate()}
            leadingIcon={<FilePlus2 className="h-3.5 w-3.5" />}
          >
            新建
          </Button>
          <Button
            size="sm"
            disabled={frozen || !currentKbId}
            title={frozen ? '当前样方为封冻（只读）' : undefined}
            onClick={handleImport}
            leadingIcon={<FolderOpen className="h-3.5 w-3.5" />}
          >
            <FolderOpen className="mr-1 h-3.5 w-3.5" />
            导入
          </Button>
        </>
      }
      banner={
        diskInfo && diskInfo.freeBytes < 500 * 1024 * 1024 ? (
          <DiskWarningBanner freeBytes={diskInfo.freeBytes} onIgnore={() => undefined} />
        ) : undefined
      }
      statusReadings={{
        pendingThaw: tasks.filter((t) => t.status === 'pending').length,
        monitoring: activeTasks.length,
      }}
      sidebar={
        <div className="flex h-full flex-col">
          <div className="shrink-0 border-b border-divider px-3 py-3">
            <SectionHeader eyebrow="文件" title="文档树" />
            <div className="mt-2.5">
              <Input
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                placeholder="过滤文件…"
                wrapperClassName="h-9"
                className="text-body-sm"
                leading={<ScanSearch className="h-3.5 w-3.5" />}
              />
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <StatusPill tone={hasActiveTasks ? 'running' : 'idle'}>
                {hasActiveTasks ? `${activeTasks.length} 个任务进行中` : '空闲'}
              </StatusPill>
              {frozen && <StatusPill tone="neutral">只读</StatusPill>}
            </div>
          </div>
          <div className="kb-scrollbar-thin min-h-0 flex-1 overflow-auto">
            {isTreeLoading ? (
              <div className="flex h-32 items-center justify-center">
                <Spinner />
              </div>
            ) : isTreeError ? (
              <EmptyState
                compact
                eyebrow="文件"
                icon={<Files />}
                title="文档树加载失败"
                description="请检查本地后端是否就绪"
                action={
                  <Button size="sm" variant="secondary" onClick={() => void refetchTree()}>
                    重试
                  </Button>
                }
              />
            ) : (
              <FileTree
                treeData={treeData}
                selectedPath={selectedPath}
                keywords={keywords}
                isReadonly={frozen}
                onSelectNode={handleSelectNode}
                onToggleExpand={handleToggleExpand}
                onImportFolder={handleImport}
                onDropImport={() => toast.info('拖拽导入即将支持')}
                onContextMenu={() => undefined}
              />
            )}
          </div>
        </div>
      }
      aside={
        <div className="flex h-full flex-col gap-3 overflow-auto p-3">
          <div className="editorial-label px-1 text-caption">检查面板</div>
          <Panel eyebrow="蒸馏" title="内容提炼" flush>
            <div className="p-3">
              <DistillCard
                content={null}
                targetType={distillTargetType}
                isDistilling={distillMutation.isPending}
                isReadonly={frozen}
                onRedistill={() => {
                  setDistillTargetType(selectedNode?.type === 'dir' ? 'folder' : 'file');
                  setShowCostConfirm(true);
                }}
                onCopy={() => undefined}
              />
            </div>
          </Panel>
          <Panel
            eyebrow="任务"
            title="后台进度"
            toolbar={<StatusPill tone={hasActiveTasks ? 'running' : 'idle'} pulse={hasActiveTasks} />}
            flush
          >
            <div className="p-3">
              <TaskProgressPanel
                tasks={tasks}
                isReadonly={frozen}
                onPause={(id) =>
                  void taskApi
                    .pause(id)
                    .then(() => queryClient.invalidateQueries({ queryKey: taskKeys.list() }))
                    .catch((e: Error) => toast.error(e.message))
                }
                onResume={(id) =>
                  void taskApi
                    .resume(id)
                    .then(() => queryClient.invalidateQueries({ queryKey: taskKeys.list() }))
                    .catch((e: Error) => toast.error(e.message))
                }
                onCancel={(id) =>
                  void taskApi
                    .cancel(id)
                    .then(() => queryClient.invalidateQueries({ queryKey: taskKeys.list() }))
                    .catch((e: Error) => toast.error(e.message))
                }
                onDiscard={() => undefined}
                onViewLog={() => void window.kbBridge?.openLogFolder()}
              />
            </div>
          </Panel>
        </div>
      }
    >
      <div id="kb-content-pane" className="flex min-h-0 flex-1 flex-col">
        <PageHeader
          eyebrow="工作区"
          title="文档工作台"
          description="左侧选文档，中间预览与编辑，右侧查看提炼结果与后台任务。"
          dividerless
          metrics={[
            { label: '当前知识库', value: currentKbName ?? '未选择' },
            { label: '进行中任务', value: activeTasks.length },
            { label: '解析状态', value: selectedDocId ? (liveParseStatus === 'parsing' ? '解析中' : '就绪') : '未选中' },
          ]}
        />
        <div className="min-h-0 flex-1 overflow-hidden">
          {selectedDocId ? (
            <FilePreview
              docId={selectedDocId}
              kbId={currentKbId!}
              parseStatus={liveParseStatus}
              isReadonly={frozen}
              preview={preview}
              isPreviewLoading={isPreviewLoading}
              onPreviewRetry={() => void refetchPreview()}
              onRequestDistill={() => {
                setDistillTargetType('file');
                setShowCostConfirm(true);
              }}
              onCite={() => undefined}
              initialMode={newDocEditId === selectedDocId ? 'edit' : undefined}
            />
          ) : (
            <EmptyState
              eyebrow="阅片台"
              icon={<Layers3 />}
              title="选择一篇文档开始"
              description="文档树里的每个文件都有真实的解析状态与预览内容；导入后会自动建索引。"
              steps={[
                { label: '从左侧文档树选中文件', hint: '可用上方输入框按路径过滤' },
                { label: '查看解析结果与正文预览', hint: 'PDF / Docx 会走真实提取器' },
                { label: '在右侧查看提炼与任务进度', hint: '任务状态来自后端真实状态机' },
              ]}
              action={
                <Button size="sm" onClick={handleImport} disabled={frozen} leadingIcon={<FolderOpen className="h-3.5 w-3.5" />}>
                  导入文件夹
                </Button>
              }
            />
          )}
        </div>
      </div>
      {showCostConfirm && (
        <CostConfirmDialog
          targetType={distillTargetType}
          estimatedCost="1000-5000 tokens"
          onConfirm={() => distillMutation.mutate()}
          onCancel={() => setShowCostConfirm(false)}
          isLoading={distillMutation.isPending}
        />
      )}
    </AppShell>
  );
}

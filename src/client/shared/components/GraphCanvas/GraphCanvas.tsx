import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { graphApi, taskApi, graphKeys } from '@/shared/api';
import { notifyError } from '@/shared/utils/notify';
import { toast } from 'sonner';

// 注册 Cytoscape 扩展
cytoscape.use(fcose);

interface CyStylesheet {
  selector: string;
  style: Record<
    string,
    | string
    | number
    | ((ele: cytoscape.SingularElementReturnValue) => string | number)
  >;
}

/** 从 CSS 变量读取当前主题色（浅/暗自动切换）；失败时回退冻融默认 */
function themeColors() {
  if (typeof window === 'undefined') {
    return {
      nodeFill: 'oklch(0.52 0.04 210)',
      nodeStroke: 'oklch(0.72 0.03 210)',
      label: 'oklch(0.24 0.02 216)',
      labelOutline: 'oklch(0.96 0.006 210)',
      edge: 'oklch(0.62 0.03 210 / 0.55)',
      edgeHot: 'oklch(0.72 0.13 75)',
      selected: 'oklch(0.72 0.13 75)',
      selectedStroke: 'oklch(0.85 0.08 80)',
      dim: 'oklch(0.7 0.02 210 / 0.35)',
      bg: 'oklch(0.96 0.006 210)',
    };
  }
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string, fb: string) => cs.getPropertyValue(n).trim() || fb;
  return {
    nodeFill: v('--ice-500', 'oklch(0.52 0.04 210)'),
    nodeStroke: v('--ice-300', 'oklch(0.72 0.03 210)'),
    label: v('--color-text', 'oklch(0.24 0.02 216)'),
    labelOutline: v('--ice-50', 'oklch(0.96 0.006 210)'),
    edge: v('--ice-400', 'oklch(0.62 0.03 210)'),
    edgeHot: v('--melt-500', 'oklch(0.72 0.13 75)'),
    selected: v('--melt-500', 'oklch(0.72 0.13 75)'),
    selectedStroke: v('--melt-200', 'oklch(0.85 0.08 80)'),
    dim: v('--ice-400', 'oklch(0.7 0.02 210 / 0.35)'),
    bg: v('--color-bg', 'oklch(0.96 0.006 210)'),
  };
}

function buildStylesheet(): CyStylesheet[] {
  const c = themeColors();
  return [
    {
      selector: 'core',
      style: {
        'active-bg-color': c.selected,
        'active-bg-opacity': 0.12,
        'selection-box-color': c.selected,
        'selection-box-opacity': 0.08,
        'selection-box-border-color': c.selected,
        'selection-box-border-width': 1,
      },
    },
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        'background-color': c.nodeFill,
        'background-opacity': 0.92,
        // 冰晶：外描边 + 内高光（cytoscape 用 border + underlay 近似）
        'border-width': 2,
        'border-color': c.nodeStroke,
        'border-opacity': 0.95,
        label: 'data(label)',
        'text-valign': 'center',
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': '110px',
        'text-outline-width': 3,
        'text-outline-color': c.labelOutline,
        'text-outline-opacity': 0.92,
        width: (ele: cytoscape.SingularElementReturnValue) => {
          const d = Number(ele.data('degree') ?? 1);
          return Math.min(92, 48 + Math.log2(Math.max(1, d)) * 10);
        },
        height: (ele: cytoscape.SingularElementReturnValue) => {
          const d = Number(ele.data('degree') ?? 1);
          return Math.min(92, 48 + Math.log2(Math.max(1, d)) * 10);
        },
        'font-size': '11px',
        color: c.label,
        'font-weight': 500,
        'overlay-padding': 4,
      },
    },
    {
      selector: 'node:selected',
      style: {
        'background-color': c.selected,
        'border-width': 3,
        'border-color': c.selectedStroke,
        'border-opacity': 1,
        'underlay-color': c.selected,
        'underlay-opacity': 0.22,
        'underlay-padding': 10,
        'font-weight': 600,
      },
    },
    {
      selector: 'node.hover',
      style: {
        'border-width': 3,
        'border-color': c.edgeHot,
        'underlay-color': c.edgeHot,
        'underlay-opacity': 0.15,
        'underlay-padding': 8,
      },
    },
    {
      selector: 'edge',
      style: {
        width: (ele: cytoscape.SingularElementReturnValue) => {
          const conf = Number(ele.data('confidence') ?? 0.6);
          return 1.2 + conf * 2.4;
        },
        'line-color': c.edge,
        'target-arrow-color': c.edge,
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.7,
        'curve-style': 'unbundled-bezier',
        'control-point-distances': 18,
        'control-point-weights': 0.5,
        'line-style': 'solid',
        // 裂隙标签
        label: (ele: cytoscape.SingularElementReturnValue) => {
          const desc = (ele.data('relationDesc') ?? '') as string;
          return desc.length > 14 ? desc.slice(0, 14) + '…' : desc;
        },
        'text-rotation': 'autorotate',
        'text-margin-y': -8,
        'font-size': '9px',
        color: c.label,
        'text-outline-width': 2.5,
        'text-outline-color': c.labelOutline,
        'text-outline-opacity': 0.9,
        opacity: 0.78,
      },
    },
    {
      selector: 'edge:selected',
      style: {
        'line-color': c.edgeHot,
        'target-arrow-color': c.edgeHot,
        width: 3.2,
        opacity: 1,
        'underlay-color': c.edgeHot,
        'underlay-opacity': 0.25,
        'underlay-padding': 6,
        'font-weight': 600,
      },
    },
    {
      selector: 'edge.hover',
      style: {
        'line-color': c.edgeHot,
        'target-arrow-color': c.edgeHot,
        opacity: 1,
      },
    },
    {
      selector: '.faded',
      style: {
        opacity: 0.22,
      },
    },
    {
      selector: '.neighbor',
      style: {
        opacity: 1,
      },
    },
  ];
}

/** 缩放边界与步进。构造参数与工具栏按钮共用，避免两处魔法数漂移 */
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const ZOOM_STEP = 1.25;
/**
 * 滚轮缩放灵敏度。此前为 0.2（默认值的 1/5），滚动时缩放变化细微到几乎无感，
 * 用户直观感受就是「不能放大缩小」。恢复为 Cytoscape 默认值 1。
 */
const WHEEL_SENSITIVITY = 1;

export interface GraphCanvasProps {
  kbId: number;
  focusDocId?: string | null;
  isReadonly: boolean;
}

export function GraphCanvas({ kbId, focusDocId, isReadonly }: GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(focusDocId ?? null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [nodeCount, setNodeCount] = useState(0);
  const [edgeCount, setEdgeCount] = useState(0);
  const [isGenerating, setIsGenerating] = useState(false);
  /** 图谱生成任务的失败原因（后端 userMessage）；非空时展示错误条 */
  const [genError, setGenError] = useState<string | null>(null);
  /** 任务轮询定时器 */
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Cytoscape 实例是否就绪（ref 变化不触发重渲染，故用 state 驱动按钮禁用态） */
  const [isCyReady, setIsCyReady] = useState(false);
  const queryClient = useQueryClient();

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  // 卸载时清理轮询，避免在已卸载组件上 setState
  useEffect(() => stopPolling, [stopPolling]);

  // 查询图谱数据
  const { data: graphData, isLoading, error } = useQuery({
    queryKey: graphKeys.data(kbId),
    queryFn: async () => graphApi.getData(kbId),
    staleTime: Infinity,
  });

  // meta 在组件渲染作用域（JSX 中展示截断提示）与 useEffect 中都会用到，
  // 必须在组件体层级解构，否则 useEffect 内的局部声明在 render 时不可见。
  const { meta } = graphData ?? {};

  // 生成图谱任务
  const generateMutation = useMutation({
    mutationFn: async (params?: { topM?: number; simThreshold?: number; minConfidence?: number }) => {
      return graphApi.generate(kbId, params);
    },
    onMutate: () => {
      setIsGenerating(true);
      setGenError(null);
      stopPolling();
    },
    onSuccess: (data) => {
      const taskId = data?.taskId;
      if (!taskId) {
        setIsGenerating(false);
        return;
      }
      // 轮询真实任务状态，取代原先「固定等 3 秒」的盲目等待。
      // 原实现下，即使任务失败（如 AI 服务不可用）也只会静默刷新出 0 条边，
      // 界面停在「N 节点 / 0 关系」，用户无法区分「AI 挂了」与「确实没关系」。
      const TICK_MS = 1500;
      const MAX_MS = 180000; // 与后端 AI 调用超时阈值一致
      let elapsed = 0;

      pollRef.current = setInterval(async () => {
        elapsed += TICK_MS;
        try {
          const task = await taskApi.getById(taskId);

          if (task.status === 'failed' || task.status === 'cancelled') {
            stopPolling();
            setIsGenerating(false);
            setGenError(task.errorMessage ?? '图谱生成失败，请查看日志');
            return;
          }

          if (task.status === 'completed') {
            stopPolling();
            setIsGenerating(false);
            await queryClient.invalidateQueries({ queryKey: graphKeys.data(kbId) });
            return;
          }

          if (elapsed >= MAX_MS) {
            stopPolling();
            setIsGenerating(false);
            setGenError('图谱生成超时（180 秒），请稍后重试或检查 AI 设置');
          }
        } catch {
          // 轮询请求本身失败（如后端瞬时不可用）：不立即放弃，交由超时兜底
          if (elapsed >= MAX_MS) {
            stopPolling();
            setIsGenerating(false);
            setGenError('图谱生成超时（180 秒），请稍后重试或检查 AI 设置');
          }
        }
      }, TICK_MS);
    },
    onError: (err) => {
      setIsGenerating(false);
      notifyError(err, '图谱分析启动失败');
    },
  });

  // 初始化/更新 Cytoscape 实例
  useEffect(() => {
    if (!containerRef.current || !graphData) return;

    // 销毁旧实例
    if (cyRef.current) {
      cyRef.current.destroy();
      cyRef.current = null;
      setIsCyReady(false);
    }

    const { nodes, edges } = graphData;

    const cy = cytoscape({
      container: containerRef.current,
      elements: {
        nodes: nodes.map((n) => ({
          data: { id: n.id, label: n.label, degree: n.degree },
        })),
        edges: edges.map((e) => ({
          data: {
            id: e.id,
            source: e.source,
            target: e.target,
            relationType: e.relationType,
            relationDesc: e.relationDesc,
            confidence: e.confidence,
            isDirected: e.isDirected,
          },
        })),
      },
      style: buildStylesheet(),
      // 注意：布局不写在构造参数里。构造期内 cytoscape 会立即执行 layout(fit:true)，
      // 而此时监听器尚未注册，fit 产生的缩放不会触发 zoom 事件，
      // 导致界面一直显示初始的 100%（缺陷 #14）。改为下方显式 run()。
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      wheelSensitivity: WHEEL_SENSITIVITY,
    });

    cyRef.current = cy;
    setIsCyReady(true);

    // 点击节点
    cy.on('tap', 'node', (evt) => {
      const nodeId = evt.target.id();
      setSelectedNodeId((prev) => prev === nodeId ? null : nodeId);
      setSelectedEdgeId(null);
    });

    // 点击边
    cy.on('tap', 'edge', (evt) => {
      const edgeId = evt.target.id();
      setSelectedEdgeId((prev) => prev === edgeId ? null : edgeId);
      setSelectedNodeId(null);
    });

    // 点击空白取消选择
    cy.on('tap', (evt) => {
      if (evt.target === cy) {
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
      }
    });

    // 悬停高亮：节点冰缘 / 边熔痕
    cy.on('mouseover', 'node', (evt) => {
      evt.target.addClass('hover');
    });
    cy.on('mouseout', 'node', (evt) => {
      evt.target.removeClass('hover');
    });
    cy.on('mouseover', 'edge', (evt) => {
      evt.target.addClass('hover');
    });
    cy.on('mouseout', 'edge', (evt) => {
      evt.target.removeClass('hover');
    });

    // 选中节点时邻域聚焦，其余淡出（裂隙局部解冻）
    const applyNeighborhood = (nodeId: string | null) => {
      if (!nodeId) {
        cy.elements().removeClass('faded').removeClass('neighbor');
        return;
      }
      const n = cy.getElementById(nodeId);
      if (!n.length) return;
      const neighborhood = n.closedNeighborhood();
      cy.elements().addClass('faded').removeClass('neighbor');
      neighborhood.removeClass('faded').addClass('neighbor');
      n.removeClass('faded');
    };

    cy.on('tap', 'node', (evt) => {
      applyNeighborhood(evt.target.id());
    });
    cy.on('tap', () => {
      // selection state updated async; re-apply on next tick
      requestAnimationFrame(() => {
        const sel = cy.$('node:selected');
        applyNeighborhood(sel.length === 1 ? sel.id() : null);
      });
    });

    // 缩放变化
    cy.on('zoom pan', () => {
      setZoom(cy.zoom());
    });

    // 布局结束（fit 生效后）同步真实缩放值
    cy.one('layoutstop', () => {
      setZoom(cy.zoom());
    });

    setNodeCount(nodes.length);
    setEdgeCount(edges.length);

    // 监听器注册完成后再显式运行布局
    // fcose 的 fit / animate 的 fit.elements 是扩展选项，@types/cytoscape 未声明
    cy.layout({
      name: 'fcose',
      fit: true,
      padding: 20,
      animate: false,
      randomize: false,
    } as unknown as cytoscape.LayoutOptions).run();

    // 深链聚焦
    if (focusDocId) {
      const node = cy.$(`#${focusDocId}`);
      if (node.length) {
        cy.animate({
          fit: { elements: node, padding: 50 },
          duration: 300,
        } as unknown as cytoscape.AnimateOptions);
        setSelectedNodeId(focusDocId);
      }
    }

    return () => {
      // 不销毁，保留实例
    };
  }, [graphData, focusDocId]);

  // 工具函数
  const handleFit = useCallback(() => {
    cyRef.current?.fit(undefined, 50);
  }, []);

  // 缩放边界统一取常量，避免「构造参数」与「按钮逻辑」两处魔法数不一致
  const handleZoomIn = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const next = Math.min(cy.zoom() * ZOOM_STEP, MAX_ZOOM);
    cy.zoom(next);
    setZoom(next);
  }, []);

  const handleZoomOut = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const next = Math.max(cy.zoom() / ZOOM_STEP, MIN_ZOOM);
    cy.zoom(next);
    setZoom(next);
  }, []);

  const handleZoomReset = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.zoom(1);
    setZoom(1);
  }, []);

  const handleExport = useCallback(async (format: 'json' | 'csv' | 'graphml') => {
    try {
      const blob = await graphApi.exportGraph(kbId, format);
      const url = URL.createObjectURL(blob as unknown as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `graph_${kbId}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('图谱已导出');
    } catch (err) {
      notifyError(err, '导出失败，请重试');
    }
  }, [kbId]);

  const selectedNode = useMemo(
    () => graphData?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graphData, selectedNodeId]
  );

  const selectedEdge = useMemo(
    () => graphData?.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [graphData, selectedEdgeId]
  );

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
          </svg>
          <span className="text-body-sm text-text-secondary">加载图谱中…</span>
        </div>
      </div>
    );
  }

  if (error || !graphData) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center">
          <p className="text-body-sm text-error">图谱加载失败</p>
          <button
            className="mt-2 text-body-sm text-text-link hover:underline"
            onClick={() => queryClient.invalidateQueries({ queryKey: graphKeys.data(kbId) })}
          >
            重试
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 工具栏 */}
      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-surface px-2 py-2">
        {/* 生成图谱 */}
        <button
          className="rounded px-2 py-1 text-caption font-medium text-text-primary hover:bg-surface-hover disabled:opacity-50"
          disabled={isGenerating || isReadonly}
          onClick={() => generateMutation.mutate()}
          title="重新分析文档关系"
        >
          {isGenerating ? '裂隙扩展中…' : '裂隙成网'}
        </button>

        <div className="mx-1 h-4 w-px bg-border" />

        {/* 缩放控制。此前为无文字的 16px 纯图标，可发现性极差，
            用户直观结论就是「不能放大缩小」；现补文字标签 + 禁用态 + aria-label */}
        <div className="flex items-center gap-0.5">
          <button
            className="flex items-center gap-1 rounded px-1.5 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            onClick={handleZoomOut}
            disabled={!isCyReady}
            title="缩小（也可滚轮下滚）"
            aria-label="缩小"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
            <span>缩小</span>
          </button>
          <button
            className="min-w-[46px] rounded px-1 py-1 text-center text-caption tabular-nums text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            onClick={handleZoomReset}
            disabled={!isCyReady}
            title="重置为 100%"
            aria-label="重置缩放"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            className="flex items-center gap-1 rounded px-1.5 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            onClick={handleZoomIn}
            disabled={!isCyReady}
            title="放大（也可滚轮上滚）"
            aria-label="放大"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
            <span>放大</span>
          </button>
          <button
            className="flex items-center gap-1 rounded px-1.5 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            onClick={handleFit}
            disabled={!isCyReady}
            title="缩放至全部节点可见"
            aria-label="适配画布"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>
            <span>适配</span>
          </button>
        </div>

        <div className="mx-1 h-4 w-px bg-border" />

        {/* 导出 */}
        <button
          className="rounded px-2 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary"
          onClick={() => handleExport('json')}
          title="导出为 JSON"
        >
          导出 JSON
        </button>
        <button
          className="rounded px-2 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary"
          onClick={() => handleExport('csv')}
          title="导出为 CSV"
        >
          导出 CSV
        </button>
      </div>

      {/* 生成失败横幅。此前失败被静默吞掉，界面只显示「0 关系」，
          用户无法区分「AI 服务不可用」与「文档间确实没关系」。 */}
      {genError && (
        <div
          className="flex shrink-0 items-start gap-2 border-b border-error-200 bg-error-50 px-3 py-2 text-caption text-error"
          data-testid="kb-graph-gen-error"
        >
          <svg className="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <span className="flex-1 break-words">{genError}</span>
          <button
            className="shrink-0 rounded px-1.5 py-0.5 text-caption text-error underline hover:opacity-80"
            onClick={() => setGenError(null)}
            aria-label="关闭错误提示"
          >
            关闭
          </button>
        </div>
      )}

      {/* 画布 · 冻融裂隙场 */}
      <div className="flex flex-1 overflow-hidden">
        <div
          ref={containerRef}
          className="crack-grid flex-1 overflow-hidden"
          style={{
            background: 'var(--color-bg-secondary, var(--color-bg, #fff))',
          }}
          data-testid="kb-graph-canvas"
        />
      </div>

      {/* 详情面板 */}
      {(selectedNode || selectedEdge) && (
        <div className="shrink-0 border-t border-border bg-surface p-3 text-caption frost-panel">
          {selectedNode && (
            <div>
              <div className="text-h4 text-text">{selectedNode.label}</div>
              <div className="mt-1 text-text-tertiary">裂隙关联 · {selectedNode.degree}</div>
            </div>
          )}
          {selectedEdge && (
            <div>
              <div className="text-h4 text-text">
                {selectedEdge.source} → {selectedEdge.target}
              </div>
              <div className="mt-1 text-melt-700 dark:text-melt-400">{selectedEdge.relationType}</div>
              {selectedEdge.relationDesc && (
                <div className="mt-1 text-text-secondary">{selectedEdge.relationDesc}</div>
              )}
              <div className="mt-1 font-mono text-[10px] text-text-muted">
                置信度 {(Number(selectedEdge.confidence) * 100).toFixed(0)}%
              </div>
            </div>
          )}
        </div>
      )}

      {/* 状态栏 */}
      <div className="shrink-0 border-t border-border bg-surface px-3 py-1.5 text-caption text-text-tertiary">
        <span className="font-mono">{nodeCount}</span> 样本 ·{' '}
        <span className="font-mono">{edgeCount}</span> 裂隙
        {meta?.truncated && <span className="ml-2 text-warning">（已截断）</span>}
        {/* 0 关系时的可操作引导。此前界面只冷冰冰地显示「0 关系」，
            用户不知道下一步该做什么，也不知道这是失败还是需要点按钮。 */}
        {edgeCount === 0 && !isGenerating && !error && (
          <span className="ml-2">
            {nodeCount < 2
              ? '（至少需要 2 篇已索引文档才能产生关系）'
              : '（尚未生成关系，请点击「裂隙成网」）'}
          </span>
        )}
      </div>
    </div>
  );
}

GraphCanvas.displayName = 'GraphCanvas';

import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { SYSTEM_NODE_TYPE_LABELS } from '@/shared/types';
import type { SystemNodeGraph, SystemNodeType, SystemNodeEdgeColor } from '@/shared/types';

cytoscape.use(fcose);

interface CyStylesheet {
  selector: string;
  style: Record<string, string | number | ((ele: cytoscape.SingularElementReturnValue) => string | number)>;
}

type Lod = 0 | 1 | 2;
function lodForZoom(z: number): Lod {
  if (z < 0.55) return 0;
  if (z > 1.7) return 2;
  return 1;
}
function truncLabel(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/** 节点按类型上色（深色高饱和底 + 白字，确保可读） */
function nodeFillForType(t: SystemNodeType | 'cognition'): string {
  switch (t) {
    case 'identity':
      return 'oklch(0.55 0.17 290)';
    case 'principle':
      return 'oklch(0.55 0.15 250)';
    case 'model':
      return 'oklch(0.55 0.15 200)';
    case 'framework':
      return 'oklch(0.55 0.16 150)';
    case 'heuristic':
      return 'oklch(0.62 0.16 80)';
    case 'boundary':
      return 'oklch(0.58 0.18 30)';
    case 'cognition':
      return 'oklch(0.62 0.04 90)';
    default:
      return 'oklch(0.5 0.05 230)';
  }
}

/** 边按契约 color 上色 */
const EDGE_COLOR_MAP: Record<SystemNodeEdgeColor, string> = {
  green: 'oklch(0.7 0.16 150)',
  red: 'oklch(0.64 0.21 25)',
  orange: 'oklch(0.72 0.17 60)',
  gray: 'oklch(0.62 0.02 230)',
};

export const EDGE_COLOR_LABELS: Record<SystemNodeEdgeColor, string> = {
  green: '支撑',
  red: '矛盾',
  orange: '修正',
  gray: '泛化',
};

function themeColors() {
  const dark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  const cs = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
  const v = (n: string, fb: string) => cs?.getPropertyValue(n).trim() || fb;
  return {
    canvasBg: dark ? 'oklch(0.165 0.012 218)' : v('--ice-50', 'oklch(0.96 0.006 210)'),
    edgeLabel: dark ? 'oklch(0.9 0.02 225)' : 'oklch(0.3 0.04 235)',
    selected: 'oklch(0.62 0.18 55)',
    selectedStroke: dark ? 'oklch(0.84 0.13 70)' : 'oklch(0.45 0.15 55)',
    nodeLabel: '#ffffff',
  };
}

function buildStylesheet(
  lodOf: () => Lod,
  colorOf: (ele: cytoscape.SingularElementReturnValue) => string,
): CyStylesheet[] {
  const c = themeColors();
  return [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        'corner-radius': 8,
        'background-color': (ele: cytoscape.SingularElementReturnValue) =>
          nodeFillForType(ele.data('type') as SystemNodeType),
        'background-opacity': (ele: cytoscape.SingularElementReturnValue) =>
          ele.data('confirmed') ? 1 : 0.55,
        'border-width': 1.5,
        'border-color': (ele: cytoscape.SingularElementReturnValue) =>
          ele.data('confirmed') ? 'oklch(0.95 0 0 / 0.9)' : 'oklch(0.7 0.18 80)',
        'border-style': (ele: cytoscape.SingularElementReturnValue) =>
          ele.data('confirmed') ? 'solid' : 'dashed',
        label: (ele: cytoscape.SingularElementReturnValue) => {
          const lod = lodOf();
          if (lod === 0) return '';
          if (lod === 2) return truncLabel(String(ele.data('label') ?? ''), 24);
          return String(ele.data('labelMid') ?? '');
        },
        'text-valign': 'center',
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': (ele: cytoscape.SingularElementReturnValue) => (lodOf() === 2 ? 11 * 11 + 4 : 9 * 10 + 4),
        'text-outline-width': 0,
        color: c.nodeLabel,
        'font-size': (ele: cytoscape.SingularElementReturnValue) => (lodOf() === 2 ? 11 : 10),
        'font-weight': 500,
        'overlay-padding': 4,
        width: (ele: cytoscape.SingularElementReturnValue) => {
          const lod = lodOf();
          if (lod === 0) return 18;
          const per = lod === 2 ? 11 : 9;
          const font = lod === 2 ? 11 : 10;
          const shown =
            lod === 2
              ? truncLabel(String(ele.data('label') ?? ''), 24)
              : String(ele.data('labelMid') ?? '');
          const cols = Math.min(Math.max(shown.length, 4), per);
          return Math.round(cols * font + 20);
        },
        height: (ele: cytoscape.SingularElementReturnValue) => {
          const lod = lodOf();
          if (lod === 0) return 18;
          const per = lod === 2 ? 11 : 9;
          const font = lod === 2 ? 11 : 10;
          const shown =
            lod === 2
              ? truncLabel(String(ele.data('label') ?? ''), 24)
              : String(ele.data('labelMid') ?? '');
          const lines = Math.max(1, Math.ceil(shown.length / per));
          return Math.round(lines * (font + 4) + 12);
        },
      },
    },
    {
      selector: 'node:selected',
      style: {
        'border-width': 3,
        'border-color': c.selectedStroke,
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
        'border-color': 'oklch(0.72 0.18 60)',
        'underlay-color': 'oklch(0.72 0.18 60)',
        'underlay-opacity': 0.15,
        'underlay-padding': 8,
      },
    },
    {
      selector: 'edge',
      style: {
        width: 2.2,
        'line-color': (ele: cytoscape.SingularElementReturnValue) => colorOf(ele),
        'target-arrow-color': (ele: cytoscape.SingularElementReturnValue) => colorOf(ele),
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.7,
        'curve-style': 'unbundled-bezier',
        'control-point-distances': 18,
        'control-point-weights': 0.5,
        'line-style': (ele: cytoscape.SingularElementReturnValue) =>
          ele.data('color') === 'gray' ? 'dashed' : 'solid',
        label: (ele: cytoscape.SingularElementReturnValue) => {
          const lod = lodOf();
          if (lod === 0) return '';
          return truncLabel(String(ele.data('relation') ?? ''), 8);
        },
        'text-rotation': 'autorotate',
        'text-margin-y': -6,
        'font-size': 9,
        color: c.edgeLabel,
        'text-background-color': c.canvasBg,
        'text-background-opacity': 0.92,
        'text-background-padding': 2,
        'text-background-shape': 'roundrectangle',
        'text-wrap': 'wrap',
        'text-max-width': 150,
        opacity: 0.92,
      },
    },
    {
      selector: 'edge:selected',
      style: {
        width: 3.4,
        'line-color': 'oklch(0.72 0.17 60)',
        'target-arrow-color': 'oklch(0.72 0.17 60)',
        opacity: 1,
        'underlay-color': 'oklch(0.72 0.17 60)',
        'underlay-opacity': 0.25,
        'underlay-padding': 6,
        'font-weight': 600,
      },
    },
    {
      selector: 'edge.hover',
      style: {
        opacity: 1,
      },
    },
    {
      selector: '.faded',
      style: { opacity: 0.2 },
    },
    {
      selector: '.neighbor',
      style: { opacity: 1 },
    },
  ];
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const ZOOM_STEP = 1.25;

export interface SystemGraphCanvasProps {
  graph: SystemNodeGraph;
  onSelectNode?: (id: string | null) => void;
}

export function SystemGraphCanvas({ graph, onSelectNode }: SystemGraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [nodeCount, setNodeCount] = useState(0);
  const [edgeCount, setEdgeCount] = useState(0);
  const [isCyReady, setIsCyReady] = useState(false);
  const [hoverTip, setHoverTip] = useState<{ x: number; y: number; text: string } | null>(null);

  const { nodes, edges } = graph;

  useEffect(() => {
    if (!containerRef.current) return;
    if (cyRef.current) {
      cyRef.current.destroy();
      cyRef.current = null;
      setIsCyReady(false);
    }
    if (nodes.length === 0) return;

    let lod: Lod = 1;
    const applyLod = (next: Lod) => {
      if (next === lod) return;
      lod = next;
      cy?.elements().addClass('lod-refresh');
      cy?.elements().removeClass('lod-refresh');
    };
    const colorOf = (ele: cytoscape.SingularElementReturnValue): string => {
      const col = (ele.data('color') as SystemNodeEdgeColor) ?? 'gray';
      return EDGE_COLOR_MAP[col] ?? EDGE_COLOR_MAP.gray;
    };

    const cy = cytoscape({
      container: containerRef.current,
      elements: {
        nodes: nodes.map((n) => ({
          data: {
            id: n.id,
            label: n.title,
            labelMid: truncLabel(n.title ?? '', 8),
            type: n.type,
            confirmed: Boolean(n.confirmed),
            domain: n.domain,
          },
        })),
        edges: edges.map((e) => ({
          data: {
            id: e.id,
            source: e.source,
            target: e.target,
            relation: e.relation,
            color: e.color,
            kind: e.kind,
          },
        })),
      },
      style: buildStylesheet(() => lod, colorOf),
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      wheelSensitivity: 1,
    });
    cyRef.current = cy;
    setIsCyReady(true);

    const pushSelect = (id: string | null) => {
      setSelectedNodeId(id);
      setSelectedEdgeId(null);
      onSelectNode?.(id);
    };

    cy.on('tap', 'node', (evt) => {
      const id = evt.target.id();
      setSelectedNodeId((prev) => {
        const next = prev === id ? null : id;
        onSelectNode?.(next);
        return next;
      });
      setSelectedEdgeId(null);
    });
    cy.on('tap', 'edge', (evt) => {
      const id = evt.target.id();
      setSelectedEdgeId((prev) => (prev === id ? null : id));
      setSelectedNodeId(null);
    });
    cy.on('tap', (evt) => {
      if (evt.target === cy) {
        pushSelect(null);
        setSelectedEdgeId(null);
      }
    });

    const showTip = (evt: cytoscape.EventObject, text: string) => {
      const oe = evt.originalEvent as MouseEvent | undefined;
      if (oe && typeof oe.clientX === 'number') setHoverTip({ x: oe.clientX, y: oe.clientY, text });
    };
    cy.on('mouseover', 'node', (evt) => {
      evt.target.addClass('hover');
      const label = String(evt.target.data('label') ?? '');
      if (label.length > 8) showTip(evt, label);
    });
    cy.on('mouseout', 'node', (evt) => {
      evt.target.removeClass('hover');
      setHoverTip(null);
    });
    cy.on('mouseover', 'edge', (evt) => {
      evt.target.addClass('hover');
      const rel = String(evt.target.data('relation') ?? '');
      if (rel) showTip(evt, rel);
    });
    cy.on('mouseout', 'edge', (evt) => {
      evt.target.removeClass('hover');
      setHoverTip(null);
    });
    cy.on('drag pan zoom', () => setHoverTip(null));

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
    cy.on('tap', 'node', (evt) => applyNeighborhood(evt.target.id()));
    cy.on('tap', () => {
      requestAnimationFrame(() => {
        const sel = cy.$('node:selected');
        applyNeighborhood(sel.length === 1 ? sel.id() : null);
      });
    });

    cy.on('zoom pan', () => {
      const z = cy.zoom();
      setZoom(z);
      applyLod(lodForZoom(z));
    });
    cy.one('layoutstop', () => {
      setZoom(cy.zoom());
      applyLod(lodForZoom(cy.zoom()));
    });

    setNodeCount(nodes.length);
    setEdgeCount(edges.length);

    cy.layout({
      name: 'fcose',
      fit: true,
      padding: 50,
      animate: false,
      randomize: false,
      nodeRepulsion: () => 12000,
      idealEdgeLength: () => 150,
      edgeElasticity: () => 120,
      nodeSeparation: 140,
    } as unknown as cytoscape.LayoutOptions).run();

    return () => {
      cy.destroy();
      cyRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, onSelectNode]);

  const handleFit = useCallback(() => cyRef.current?.fit(undefined, 50), []);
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

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );

  if (nodes.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center text-body-sm text-text-secondary">
          <p>暂无体系节点</p>
          <p className="mt-1 text-caption text-text-tertiary">
            先在「蒸馏引擎」中生成并确认若干候选节点
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-2 py-2">
        <div className="flex items-center gap-0.5">
          <button
            className="flex items-center gap-1 rounded px-1.5 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            onClick={handleZoomOut}
            disabled={!isCyReady}
            title="缩小（也可滚轮下滚）"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
              <line x1="8" y1="11" x2="14" y2="11" />
            </svg>
            <span>缩小</span>
          </button>
          <button
            className="min-w-[46px] rounded px-1 py-1 text-center text-caption tabular-nums text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            onClick={handleZoomReset}
            disabled={!isCyReady}
            title="重置为 100%"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            className="flex items-center gap-1 rounded px-1.5 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            onClick={handleZoomIn}
            disabled={!isCyReady}
            title="放大（也可滚轮上滚）"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
              <line x1="11" y1="8" x2="11" y2="14" />
              <line x1="8" y1="11" x2="14" y2="11" />
            </svg>
            <span>放大</span>
          </button>
          <button
            className="flex items-center gap-1 rounded px-1.5 py-1 text-caption text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            onClick={handleFit}
            disabled={!isCyReady}
            title="缩放至全部节点可见"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M15 3h6v6" />
              <path d="M9 21H3v-6" />
              <path d="M21 3l-7 7" />
              <path d="M3 21l7-7" />
            </svg>
            <span>适配</span>
          </button>
        </div>

        <div className="mx-1 h-4 w-px bg-border" />

        <div className="flex flex-wrap items-center gap-2 text-caption text-text-tertiary">
          {(['green', 'red', 'orange', 'gray'] as SystemNodeEdgeColor[]).map((col) => (
            <span key={col} className="flex items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-full"
                style={{ background: EDGE_COLOR_MAP[col] }}
              />
              {EDGE_COLOR_LABELS[col]}
            </span>
          ))}
        </div>
      </div>

      <div className="relative flex flex-1 overflow-hidden">
        <div ref={containerRef} className="crack-grid flex-1 overflow-hidden" data-testid="system-graph-canvas" />
        {hoverTip && (
          <div
            className="pointer-events-none absolute z-10 max-w-[280px] rounded-md border border-border bg-surface px-2 py-1 text-caption text-text shadow-lg"
            style={{
              left: Math.max(4, hoverTip.x - (containerRef.current?.getBoundingClientRect().left ?? 0) + 12),
              top: Math.max(4, hoverTip.y - (containerRef.current?.getBoundingClientRect().top ?? 0) + 12),
            }}
          >
            {hoverTip.text}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-border bg-surface px-3 py-1.5 text-caption text-text-tertiary">
        <span className="font-mono">{nodeCount}</span> 节点 · <span className="font-mono">{edgeCount}</span> 关系
        {selectedNode && (
          <span className="ml-2 text-text-secondary">
            （选中：{SYSTEM_NODE_TYPE_LABELS[selectedNode.type]} · {selectedNode.title} ·{' '}
            {selectedNode.confirmed ? '已确认' : '待裁定'}）
          </span>
        )}
      </div>
    </div>
  );
}

SystemGraphCanvas.displayName = 'SystemGraphCanvas';

import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppShell } from '@/app/layout/AppShell';
import { Button, Select, Badge, EmptyState, Spinner, Tabs } from '@/ui';
import { systemNodeApi, profileApi } from '@/shared/api';
import { systemNodeKeys } from '@/shared/api/queryKeys';
import { SystemGraphCanvas } from './SystemGraphCanvas';
import {
  SYSTEM_NODE_TYPE_LABELS,
  DOMAIN_LABELS_FOR_SYSTEM,
  SYSTEM_NODE_EVIDENCE_LABELS,
  type SystemNodeCandidate,
  type SystemNode,
  type EvolutionConflict,
  type CognitionDomain,
  type SystemNodeType,
  type SystemNodeEvidenceRole,
} from '@/shared/types';
import type { CognitionLog } from '@/shared/types';

const DOMAIN_LIST = Object.keys(DOMAIN_LABELS_FOR_SYSTEM) as CognitionDomain[];

/** 截断长文本 */
function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function CognitiveSystemPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'distill' | 'graph'>('distill');
  const [distillDomain, setDistillDomain] = useState<CognitionDomain>('self');
  const [graphDomain, setGraphDomain] = useState<CognitionDomain | ''>('');
  const [candidates, setCandidates] = useState<SystemNodeCandidate[]>([]);
  const [selectedCogIds, setSelectedCogIds] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTitle, setMergeTitle] = useState('');
  const [mergeStatement, setMergeStatement] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  // ── 认知碎片映射（用于把候选的 evidenceCogIds 还原成真实认知内容） ─────────
  const { data: cogMap } = useQuery({
    queryKey: ['cognitions-map'],
    queryFn: async (): Promise<Record<string, CognitionLog>> => {
      const page = await profileApi.listCognitions({ page: 1, pageSize: 200 });
      const map: Record<string, CognitionLog> = {};
      for (const c of page.items) map[c.id] = c;
      return map;
    },
    staleTime: 30_000,
  });

  const cogContent = (id: string): string =>
    cogMap?.[id]?.content ?? `（认知 ${id.slice(0, 8)}，未取到正文）`;

  // ── 已确认体系节点（T2 资产清单） ─────────────────────────────────────────
  const confirmedQuery = useQuery({
    queryKey: systemNodeKeys.list({ confirmedOnly: true }),
    queryFn: () => systemNodeApi.list({ confirmedOnly: true, pageSize: 200 }),
  });

  // ── 体系图谱（阶段3） ─────────────────────────────────────────────────────
  const graphQuery = useQuery({
    queryKey: systemNodeKeys.graph(graphDomain || undefined),
    queryFn: () => systemNodeApi.graph(graphDomain || undefined),
  });

  // ── 演化矛盾（阶段3 · 标红） ───────────────────────────────────────────────
  const conflictsQuery = useQuery({
    queryKey: systemNodeKeys.conflicts(graphDomain || 'self'),
    queryFn: () => systemNodeApi.conflicts(graphDomain || 'self'),
  });

  // ── 选中节点详情（statement + 证据链） ─────────────────────────────────────
  const nodeDetailQuery = useQuery({
    queryKey: systemNodeKeys.detail(selectedNodeId ?? 'none'),
    queryFn: () => systemNodeApi.get(selectedNodeId as string),
    enabled: Boolean(selectedNodeId),
  });

  // ── 阶段2：蒸馏引擎生成候选 ───────────────────────────────────────────────
  const generateMutation = useMutation({
    mutationFn: (domain: CognitionDomain) => systemNodeApi.generate(domain),
    onSuccess: (data) => {
      setCandidates(data);
      setSelectedCogIds([]);
      setMergeOpen(false);
      toast.success(`已生成 ${data.length} 条候选节点`);
    },
    onError: (e: Error) => toast.error(e.message || '蒸馏引擎生成失败'),
  });

  const confirmMutation = useMutation({
    mutationFn: (id: string) => systemNodeApi.confirm(id),
    onSuccess: () => {
      toast.success('候选已确认为体系节点');
      void queryClient.invalidateQueries({ queryKey: systemNodeKeys.all });
    },
    onError: (e: Error) => toast.error(e.message || '确认失败'),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => systemNodeApi.remove(id),
    onSuccess: () => toast.success('已删除候选'),
    onError: (e: Error) => toast.error(e.message || '删除失败'),
  });

  const mergeMutation = useMutation({
    mutationFn: (ids: string[]) =>
      systemNodeApi.merge({
        ids,
        title: mergeTitle.trim(),
        statement: mergeStatement.trim(),
        domain: distillDomain,
      }),
    onSuccess: () => {
      setMergeOpen(false);
      setMergeTitle('');
      setMergeStatement('');
      setSelectedCogIds([]);
      setCandidates([]);
      toast.success('已合并为体系节点');
      void queryClient.invalidateQueries({ queryKey: systemNodeKeys.all });
    },
    onError: (e: Error) => toast.error(e.message || '合并失败'),
  });

  const handleConfirm = (id: string) => {
    confirmMutation.mutate(id);
    setCandidates((prev) => prev.filter((c) => c.id !== id));
  };
  const handleRemove = (id: string) => {
    removeMutation.mutate(id);
    setCandidates((prev) => prev.filter((c) => c.id !== id));
  };
  const toggleSelect = (id: string) => {
    setSelectedCogIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const openMerge = () => {
    if (selectedCogIds.length < 2) {
      toast.warning('请先勾选至少 2 条候选');
      return;
    }
    const picked = candidates.filter((c) => selectedCogIds.includes(c.id));
    setMergeTitle(picked[0]?.title ?? '');
    setMergeStatement(picked.map((c) => c.statement).join('\n\n'));
    setMergeOpen(true);
  };
  const submitMerge = () => {
    if (!mergeTitle.trim() || !mergeStatement.trim()) {
      toast.warning('合并后的标题与陈述不能为空');
      return;
    }
    mergeMutation.mutate([...selectedCogIds]);
  };

  const conflicts: EvolutionConflict[] = Array.isArray(conflictsQuery.data) ? conflictsQuery.data : [];
  const conflictNodeIds = useMemo(
    () => new Set(conflicts.map((c) => c.nodeId)),
    [conflicts],
  );

  return (
    <AppShell
      header={
        <>
          <span className="text-body-sm text-text-secondary">个人认知体系</span>
          <Badge tone="melt">
            已确认 {confirmedQuery.data?.items?.length ?? 0} 个体系节点
          </Badge>
        </>
      }
      aside={
        nodeDetailQuery.data ? (
          <NodeDetailPanel node={nodeDetailQuery.data} cogContent={cogContent} />
        ) : conflictNodeIds.size > 0 ? (
          <ConflictAside conflicts={conflicts} />
        ) : undefined
      }
    >
      <div className="flex h-full min-h-0 flex-col overflow-y-auto">
        <Tabs
          value={activeTab}
          onChange={(id) => setActiveTab(id as 'distill' | 'graph')}
          items={[
            { id: 'distill', label: '蒸馏引擎' },
            {
              id: 'graph',
              label: '体系图谱',
              badge:
                conflicts.length > 0 ? (
                  <Badge tone="error" className="ml-1.5">
                    {conflicts.length} 处矛盾
                  </Badge>
                ) : undefined,
            },
          ]}
          className="px-4 pt-3"
        />

        {activeTab === 'distill' && (
          <DistillPanel
            domain={distillDomain}
            onDomainChange={setDistillDomain}
            generating={generateMutation.isPending}
            onGenerate={() => generateMutation.mutate(distillDomain)}
            candidates={candidates}
            selectedCogIds={selectedCogIds}
            onToggleSelect={toggleSelect}
            onConfirm={handleConfirm}
            onRemove={handleRemove}
            confirming={confirmMutation.isPending}
            mergeOpen={mergeOpen}
            onOpenMerge={openMerge}
            onCloseMerge={() => setMergeOpen(false)}
            mergeTitle={mergeTitle}
            onMergeTitle={setMergeTitle}
            mergeStatement={mergeStatement}
            onMergeStatement={setMergeStatement}
            onSubmitMerge={submitMerge}
            merging={mergeMutation.isPending}
            cogContent={cogContent}
          />
        )}

        {activeTab === 'graph' && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-divider px-4 py-2">
              <span className="text-caption text-text-tertiary">图谱领域</span>
              <div className="w-36">
                <Select
                  value={graphDomain}
                  onChange={(e) => setGraphDomain(e.target.value as CognitionDomain | '')}
                >
                  <option value="">全领域</option>
                  {DOMAIN_LIST.map((d) => (
                    <option key={d} value={d}>
                      {DOMAIN_LABELS_FOR_SYSTEM[d]}
                    </option>
                  ))}
                </Select>
              </div>
              <span className="text-caption text-text-tertiary">
                节点 {graphQuery.data?.nodes.length ?? 0} · 关系{' '}
                {graphQuery.data?.edges.length ?? 0}
              </span>
              {conflicts.length > 0 && (
                <Badge tone="error">演化矛盾 {conflicts.length} 处</Badge>
              )}
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  void queryClient.invalidateQueries({ queryKey: systemNodeKeys.all })
                }
              >
                刷新
              </Button>
            </div>

            <div className="min-h-0 flex-1">
              {graphQuery.isLoading ? (
                <div className="flex h-full items-center justify-center">
                  <Spinner className="h-6 w-6 text-text-tertiary" label="加载图谱中" />
                </div>
              ) : graphQuery.error ? (
                <div className="flex h-full items-center justify-center text-body-sm text-error">
                  图谱加载失败
                </div>
              ) : (
                <SystemGraphCanvas
                  graph={graphQuery.data ?? { nodes: [], edges: [] }}
                  onSelectNode={setSelectedNodeId}
                />
              )}
            </div>

            {conflicts.length > 0 && (
              <div className="shrink-0 border-t border-error-200 bg-error-50 px-4 py-2">
                <div className="mb-1 text-caption font-medium text-error">
                  演化矛盾（新认知冲击已有体系，需重新裁定边界）
                </div>
                <div className="max-h-40 space-y-1 overflow-auto">
                  {conflicts.map((c, i) => (
                    <div
                      key={`${c.nodeId}-${c.cogId}-${i}`}
                      className="rounded border border-error-200 bg-surface px-2 py-1 text-caption text-text"
                    >
                      <span className="font-mono text-error">{c.nodeId.slice(0, 8)}</span>
                      <span className="mx-1 text-text-tertiary">←</span>
                      <span className="font-mono text-text-secondary">{c.cogId.slice(0, 8)}</span>
                      <p className="mt-0.5 text-error">{c.conflict}</p>
                      <p className="text-text-secondary">建议边界：{c.suggestedBoundary}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}

/* ───────────────────────── 蒸馏引擎面板 ───────────────────────── */

interface DistillPanelProps {
  domain: CognitionDomain;
  onDomainChange: (d: CognitionDomain) => void;
  generating: boolean;
  onGenerate: () => void;
  candidates: SystemNodeCandidate[];
  selectedCogIds: string[];
  onToggleSelect: (id: string) => void;
  onConfirm: (id: string) => void;
  onRemove: (id: string) => void;
  confirming: boolean;
  mergeOpen: boolean;
  onOpenMerge: () => void;
  onCloseMerge: () => void;
  mergeTitle: string;
  onMergeTitle: (v: string) => void;
  mergeStatement: string;
  onMergeStatement: (v: string) => void;
  onSubmitMerge: () => void;
  merging: boolean;
  cogContent: (id: string) => string;
}

function DistillPanel(props: DistillPanelProps) {
  return (
    <div className="flex-1 space-y-4 px-4 py-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="mb-1 block text-caption text-text-tertiary">蒸馏领域</label>
          <div className="w-40">
            <Select value={props.domain} onChange={(e) => props.onDomainChange(e.target.value as CognitionDomain)}>
              {DOMAIN_LIST.map((d) => (
                <option key={d} value={d}>
                  {DOMAIN_LABELS_FOR_SYSTEM[d]}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <Button onClick={props.onGenerate} isLoading={props.generating}>
          {props.generating ? '蒸馏中…' : '生成候选节点'}
        </Button>
        <Button
          variant="secondary"
          onClick={props.onOpenMerge}
          disabled={props.selectedCogIds.length < 2}
        >
          合并所选（{props.selectedCogIds.length}）
        </Button>
      </div>

      {props.mergeOpen && (
        <div className="rounded-md border border-border bg-surface p-3">
          <div className="mb-2 text-body-sm font-medium text-text">合并为体系节点</div>
          <label className="mb-1 block text-caption text-text-tertiary">标题</label>
          <input
            value={props.mergeTitle}
            onChange={(e) => props.onMergeTitle(e.target.value)}
            className="mb-2 w-full rounded border border-border bg-bg px-2 py-1.5 text-body text-text outline-none focus:border-primary"
          />
          <label className="mb-1 block text-caption text-text-tertiary">陈述</label>
          <textarea
            value={props.mergeStatement}
            onChange={(e) => props.onMergeStatement(e.target.value)}
            rows={4}
            className="mb-2 w-full rounded border border-border bg-bg px-2 py-1.5 text-body text-text outline-none focus:border-primary"
          />
          <div className="flex gap-2">
            <Button size="sm" onClick={props.onSubmitMerge} isLoading={props.merging}>
              确认合并
            </Button>
            <Button size="sm" variant="ghost" onClick={props.onCloseMerge}>
              取消
            </Button>
          </div>
        </div>
      )}

      {props.candidates.length === 0 ? (
        <EmptyState
          title="尚无候选"
          description="选择领域后点击「生成候选节点」，AI 会基于你的认知碎片蒸馏出待裁定的体系节点。"
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {props.candidates.map((c) => (
            <CandidateCard
              key={c.id}
              candidate={c}
              checked={props.selectedCogIds.includes(c.id)}
              onToggle={() => props.onToggleSelect(c.id)}
              onConfirm={() => props.onConfirm(c.id)}
              onRemove={() => props.onRemove(c.id)}
              confirming={props.confirming}
              cogContent={props.cogContent}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface CandidateCardProps {
  candidate: SystemNodeCandidate;
  checked: boolean;
  onToggle: () => void;
  onConfirm: () => void;
  onRemove: () => void;
  confirming: boolean;
  cogContent: (id: string) => string;
}

function CandidateCard({ candidate, checked, onToggle, onConfirm, onRemove, confirming, cogContent }: CandidateCardProps) {
  const typeLabel = SYSTEM_NODE_TYPE_LABELS[candidate.type as SystemNodeType];
  return (
    <div
      className={`flex flex-col rounded-md border bg-surface p-3 ${
        checked ? 'border-primary' : 'border-border'
      }`}
    >
      <div className="mb-1 flex items-center gap-2">
        <input type="checkbox" checked={checked} onChange={onToggle} className="accent-primary" />
        <Badge tone="melt">{typeLabel}</Badge>
        <span className="text-body-sm font-medium text-text">{candidate.title}</span>
      </div>
      <p className="text-caption text-text-secondary">{clip(candidate.statement, 160)}</p>
      {candidate.rationale && (
        <p className="mt-1 text-caption text-text-tertiary">理据：{clip(candidate.rationale, 120)}</p>
      )}

      {/* 证据溯源：候选必须引用真实认知碎片，禁止凭空编造 */}
      <div className="mt-2">
        <div className="mb-1 text-caption text-text-tertiary">
          证据溯源（{candidate.evidenceCogIds.length} 条真实认知）
        </div>
        <div className="space-y-1">
          {candidate.evidenceCogIds.map((cid) => (
            <div
              key={cid}
              className="rounded border border-border bg-bg px-2 py-1 text-caption text-text-secondary"
            >
              <span className="font-mono text-text-tertiary">{cid.slice(0, 8)}</span>
              <span className="mx-1 text-text-tertiary">·</span>
              <span className="italic">{clip(cogContent(cid), 140)}</span>
            </div>
          ))}
          {candidate.evidenceCogIds.length === 0 && (
            <p className="text-caption text-warning">（无证据引用）</p>
          )}
        </div>
      </div>

      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={onConfirm} isLoading={confirming}>
          确认
        </Button>
        <Button size="sm" variant="danger" onClick={onRemove}>
          删除
        </Button>
      </div>
    </div>
  );
}

/* ───────────────────────── 节点详情面板 ───────────────────────── */

function NodeDetailPanel({
  node,
  cogContent,
}: {
  node: SystemNode;
  cogContent: (id: string) => string;
}) {
  const roleTone: Record<SystemNodeEvidenceRole, 'success' | 'error' | 'warning'> = {
    support: 'success',
    refute: 'error',
    refine: 'warning',
  };
  return (
    <div className="flex h-full flex-col overflow-auto p-4">
      <div className="mb-2 flex items-center gap-2">
        <Badge tone="melt">{SYSTEM_NODE_TYPE_LABELS[node.type as SystemNodeType]}</Badge>
        <span className="text-body-sm font-medium text-text">{node.title}</span>
      </div>
      <p className="text-caption text-text-secondary">{node.statement}</p>
      {node.rationale && (
        <p className="mt-2 text-caption text-text-tertiary">理据：{node.rationale}</p>
      )}
      <div className="mt-3 text-caption text-text-tertiary">
        置信度 {(node.confidence * 100).toFixed(0)}% ·{' '}
        {node.confirmedAt ? '已确认' : '待裁定'}
      </div>

      <div className="mt-3 border-t border-divider pt-2">
        <div className="mb-1 text-caption font-medium text-text">证据链</div>
        {node.evidence && node.evidence.length > 0 ? (
          <div className="space-y-1">
            {node.evidence.map((ev) => (
              <div key={ev.id} className="rounded border border-border bg-bg px-2 py-1">
                <div className="flex items-center gap-1">
                  <Badge tone={roleTone[ev.role]}>
                    {SYSTEM_NODE_EVIDENCE_LABELS[ev.role]}
                  </Badge>
                  <span className="font-mono text-caption text-text-tertiary">
                    {ev.cogId.slice(0, 8)}
                  </span>
                </div>
                <p className="mt-0.5 text-caption text-text-secondary">
                  {clip(cogContent(ev.cogId), 140)}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-caption text-text-tertiary">（无证据）</p>
        )}
      </div>
    </div>
  );
}

function ConflictAside({ conflicts }: { conflicts: EvolutionConflict[] }) {
  return (
    <div className="flex h-full flex-col overflow-auto p-4">
      <div className="mb-2 text-body-sm font-medium text-error">演化矛盾</div>
      <p className="mb-2 text-caption text-text-tertiary">
        新认知冲击已有体系节点，建议重新裁定边界。
      </p>
      <div className="space-y-2">
        {conflicts.map((c, i) => (
          <div key={`${c.nodeId}-${c.cogId}-${i}`} className="rounded border border-error-200 bg-error-50 px-2 py-1.5">
            <div className="text-caption">
              <span className="font-mono text-error">{c.nodeId.slice(0, 8)}</span>
              <span className="mx-1 text-text-tertiary">←</span>
              <span className="font-mono text-text-secondary">{c.cogId.slice(0, 8)}</span>
            </div>
            <p className="mt-1 text-caption text-error">{c.conflict}</p>
            <p className="text-caption text-text-secondary">建议边界：{c.suggestedBoundary}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

CognitiveSystemPage.displayName = 'CognitiveSystemPage';

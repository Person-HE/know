import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BrainCircuit,
  RefreshCw,
  Sparkles,
  ScrollText,
  ShieldAlert,
  ClipboardCopy,
  Waves,
  Network,
} from 'lucide-react';
import { AppShell } from '@/app/layout/AppShell';
import {
  Button,
  Select,
  Badge,
  EmptyState,
  Spinner,
  Tabs,
  Input,
  Textarea,
  PageHeader,
  Panel,
  StatusPill,
  Toolbar,
} from '@/ui';
import { cognitiveKernelApi } from '@/shared/api';
import { cognitiveKernelKeys } from '@/shared/api/queryKeys';
import {
  KERNEL_OPERATOR_TYPE_LABELS,
  KERNEL_OPERATOR_TYPE_ORDER,
  type KernelOperator,
  type KernelPayload,
  type GenerateResult,
  type VerifyScore,
  type ScanReport,
  type CogKernelState,
  type DistillResult,
  type AiFlavorGate,
  type ProfileView,
  type ProfileEntryInput,
} from '@/shared/types';
import { cn } from '@/shared/utils/cn';

const YIELD_TONE: Record<string, 'success' | 'warning' | 'error' | 'melt'> = {
  high: 'success',
  medium: 'warning',
  low: 'melt',
  none: 'error',
  unknown: 'melt',
};

/** 材料来源类型：与后端 scan._personal_kb_kind / distill.kind 对齐 */
const MATERIAL_KIND_LABEL: Record<string, string> = {
  record: '个人知识库',
  ledger: '会话蒸馏账本',
  dropbox: '补充投放',
  session: '行为信号',
};

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/**
 * 认知内核 · 替代旧 蒸馏 / 认知体系 / 个人画像。
 * 五视图：输入源 → 蒸馏 → 内核 → 生成 → 校验校准。
 * 不暴露任何「抄素材 / 检索内容」入口（旧痛点根因）。
 */
export function CognitiveKernelPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'sources' | 'distill' | 'profile' | 'kernel' | 'generate' | 'verify'>('sources');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // 跨视图共享：最近一次生成文本 + 校验结果 + 机械闸门/材料溯源
  const [generatedText, setGeneratedText] = useState<string>('');
  const [verifyResult, setVerifyResult] = useState<VerifyScore | null>(null);
  const [lastGenerate, setLastGenerate] = useState<GenerateResult | null>(null);
  const [lastDistill, setLastDistill] = useState<DistillResult | null>(null);

  const stateQuery = useQuery({
    queryKey: cognitiveKernelKeys.state(),
    queryFn: cognitiveKernelApi.state,
    staleTime: 15_000,
  });
  const operatorsQuery = useQuery({
    queryKey: cognitiveKernelKeys.operators(),
    queryFn: () => cognitiveKernelApi.operators(),
  });
  const kernelQuery = useQuery({
    queryKey: cognitiveKernelKeys.kernel(),
    queryFn: cognitiveKernelApi.kernel,
  });
  const profileQuery = useQuery({
    queryKey: cognitiveKernelKeys.profile(),
    queryFn: cognitiveKernelApi.profile,
  });

  const scanMutation = useMutation({
    mutationFn: () => cognitiveKernelApi.scan(),
    onSuccess: () => {
      toast.success('扫描完成');
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.state() });
    },
    onError: (e: Error) => toast.error(e.message || '扫描失败'),
  });

  const distillMutation = useMutation({
    mutationFn: () => cognitiveKernelApi.distill(),
    onSuccess: (data) => {
      setLastDistill(data);
      const entries = data.entriesStored ?? 0;
      toast.success(
        `蒸馏完成：算子 ${data.operatorsMerged} 条（established ${data.established}）· 表面条目 ${entries} 条`,
      );
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.operators() });
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.state() });
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.profile() });
    },
    onError: (e: Error) => toast.error(e.message || '蒸馏失败'),
  });

  const syncProfileMutation = useMutation({
    mutationFn: () => cognitiveKernelApi.syncProfile(),
    onSuccess: (data) => {
      toast.success(`个人画像已同步到知识库（${data.written.length} 个文件 · ${data.totalEntries} 条条目）`);
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.profile() });
    },
    onError: (e: Error) => toast.error(e.message || '画像同步失败'),
  });

  const addEntryMutation = useMutation({
    mutationFn: (req: { category: string; title: string; content: string; quote?: string; date?: string }) =>
      cognitiveKernelApi.addEntry({
        category: req.category as ProfileEntryInput['category'],
        title: req.title,
        content: req.content,
        quote: req.quote,
        date: req.date,
      }),
    onSuccess: (data) => {
      toast.success(`已写入个人画像（${data.category} 类，现共 ${data.totalEntries} 条）`);
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.profile() });
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.state() });
    },
    onError: (e: Error) => toast.error(e.message || '条目写入失败'),
  });

  const precipitateMutation = useMutation({
    mutationFn: () => cognitiveKernelApi.precipitate(),
    onSuccess: (data) => {
      toast.success(`内核已编译 v${data.version}（${data.operatorCount} 条算子）`);
      if (data.samplesRejected?.length) {
        toast.warning(
          `${data.samplesRejected.length} 条规则样例因第一人称虚构经历 / 八股连接词被机械剔除（未补造替代）`,
        );
      }
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.kernel() });
      void queryClient.invalidateQueries({ queryKey: cognitiveKernelKeys.state() });
    },
    onError: (e: Error) => toast.error(e.message || '编译失败'),
  });

  const generateMutation = useMutation({
    mutationFn: (req: { topic: string; fmt: string }) => cognitiveKernelApi.generate(req),
    onSuccess: (data: GenerateResult) => {
      setGeneratedText(data.text);
      setLastGenerate(data);
      setVerifyResult(null);
      // 真机 7b 常无视语感禁令吐八股，不能把它当「他写的」静默交付
      if (data.voiceGate?.passed === false) {
        toast.warning(
          `已生成，但机械闸门判定这段不像他（${data.voiceGate.hitCount} 处通用 AI 套话），请勿直接当本人产出使用`,
        );
      } else {
        toast.success('已以他的逻辑生成（零检索）');
      }
    },
    onError: (e: Error) => toast.error(e.message || '生成失败'),
  });

  const verifyMutation = useMutation({
    mutationFn: (text: string) => cognitiveKernelApi.verify({ text }),
    onSuccess: (data: VerifyScore) => {
      setVerifyResult(data);
      toast.success('校验完成');
    },
    onError: (e: Error) => toast.error(e.message || '校验失败'),
  });

  const calibrateMutation = useMutation({
    mutationFn: (req: { like: boolean; note: string }) =>
      cognitiveKernelApi.calibrate({ text: generatedText, like: req.like, note: req.note }),
    onSuccess: (data) => {
      toast.success(data.constraintAdded ? '已记录并把「不像」提炼为硬约束' : '已记录反馈');
    },
    onError: (e: Error) => toast.error(e.message || '校准失败'),
  });

  const state = stateQuery.data;
  const readiness = state?.readiness;
  const operators = operatorsQuery.data ?? [];
  const filteredOperators = operators.filter(
    (op) =>
      (typeFilter === 'all' || op.type === typeFilter) &&
      (statusFilter === 'all' || op.status === statusFilter),
  );

  const tabs = (
    <Tabs
      value={activeTab}
      onChange={(id) => setActiveTab(id as typeof activeTab)}
      renderPanel={false}
      items={[
        { id: 'sources', label: '输入源' },
        { id: 'distill', label: '蒸馏' },
        { id: 'profile', label: '个人知识库' },
        { id: 'kernel', label: '内核' },
        { id: 'generate', label: '生成' },
        { id: 'verify', label: '校验校准' },
      ]}
    />
  );

  const pageHeader = (
    <PageHeader
      eyebrow="知识资产 · 认知内核"
      title="认知内核"
      description="把「他这个人」蒸馏成可装载的操作规则（8 类认知算子），编译成内核后即可以他的逻辑生成、或导出给外部 AI 模仿。"
      actions={tabs}
      metrics={[
        { label: '真实入口文件', value: state?.inputSources?.personalFileCount ?? '—' },
        { label: '已锚定事件', value: state?.eventTotal ?? '—' },
        { label: 'established 算子', value: state?.operatorsByStatus?.established ?? 0 },
        { label: '内核版本', value: state?.kernel?.version ?? '未编译' },
      ]}
    />
  );

  return (
    <AppShell
      header={
        <>
          <span className="text-body-sm text-text-secondary">认知内核</span>
          <Badge tone="melt">
            {readiness?.hasKernel ? '内核就绪' : readiness?.hasEstablished ? '算子已就绪' : '待蒸馏'}
          </Badge>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col">
        {pageHeader}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {activeTab === 'sources' ? (
            <SourcesTab
              state={state}
              scan={scanMutation.data ?? null}
              onScan={() => scanMutation.mutate()}
              scanning={scanMutation.isPending}
            />
          ) : activeTab === 'distill' ? (
            <DistillTab
              operators={filteredOperators}
              typeFilter={typeFilter}
              statusFilter={statusFilter}
              onTypeFilter={setTypeFilter}
              onStatusFilter={setStatusFilter}
              onDistill={() => distillMutation.mutate()}
              distilling={distillMutation.isPending}
              anchorMin={state?.eventAnchorMin ?? 3}
              lastDistill={lastDistill ?? undefined}
            />
          ) : activeTab === 'profile' ? (
            <ProfileTab
              profile={profileQuery.data ?? null}
              loading={profileQuery.isLoading}
              onSync={() => syncProfileMutation.mutate()}
              syncing={syncProfileMutation.isPending}
              onAdd={(req) => addEntryMutation.mutate(req)}
              adding={addEntryMutation.isPending}
            />
          ) : activeTab === 'kernel' ? (
            <KernelTab
              payload={kernelQuery.data?.payload ?? null}
              onPrecipitate={() => precipitateMutation.mutate()}
              precipitating={precipitateMutation.isPending}
            />
          ) : activeTab === 'generate' ? (
            <GenerateTab
              generatedText={generatedText}
              voiceGate={lastGenerate?.voiceGate}
              onGenerate={(topic, fmt) => generateMutation.mutate({ topic, fmt })}
              generating={generateMutation.isPending}
              onVerify={(text) => verifyMutation.mutate(text)}
              verifying={verifyMutation.isPending}
              onCalibrate={(like, note) => calibrateMutation.mutate({ like, note })}
              calibrating={calibrateMutation.isPending}
            />
          ) : (
            <VerifyTab verifyResult={verifyResult} hasText={Boolean(generatedText)} />
          )}
        </div>
      </div>
    </AppShell>
  );
}

/* ───────────────────────── 输入源 ───────────────────────── */

function SourcesTab({
  state,
  scan,
  onScan,
  scanning,
}: {
  state?: CogKernelState;
  scan: ScanReport | null;
  onScan: () => void;
  scanning: boolean;
}) {
  const tools = state?.tools ?? {};
  const toolRows = Object.entries(tools);
  const reportTools = scan?.tools ?? {};
  return (
    <div className="mx-auto max-w-[1100px] p-5">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel eyebrow="认知体系最初的入口" title="个人知识库 + AI 工具会话记忆/记录蒸馏账本">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="paper-inset rounded-lg px-3 py-2">
                <p className="text-caption text-text-tertiary">个人知识库</p>
                <p className="font-mono tabular-nums text-body text-text">
                  {state?.inputSources?.byKind?.record ?? '—'} <span className="text-caption text-text-tertiary">文件</span>
                </p>
              </div>
              <div className="paper-inset rounded-lg px-3 py-2">
                <p className="text-caption text-text-tertiary">会话蒸馏账本</p>
                <p className="font-mono tabular-nums text-body text-text">
                  {state?.inputSources?.byKind?.ledger ?? '—'} <span className="text-caption text-text-tertiary">文件</span>
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-body-sm text-text-secondary">真实资料体积</span>
              <span className="font-mono tabular-nums text-text">
                {state?.inputSources ? `${(state.inputSources.personalBytes / 1024 / 1024).toFixed(2)} MB` : '—'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-body-sm text-text-secondary">ck_entries 落库</span>
              <span className="font-mono tabular-nums text-caption text-text-tertiary">
                手动 {state?.entryOrigins?.manual ?? '—'} 条 · 蒸馏 {state?.entryOrigins?.distill ?? '—'} 条
              </span>
            </div>
            {(state?.inputSources?.roots ?? []).map((r) => (
              <div key={r.path} className="flex items-center justify-between gap-2">
                <span className="text-body-sm text-text-secondary">真实根</span>
                <span className="truncate font-mono text-caption text-text-tertiary" title={r.path}>
                  {r.exists ? `${r.files} 文件` : '不存在'} · {clip(r.path, 34)}
                </span>
              </div>
            ))}
            <div className="flex items-center justify-between">
              <span className="text-body-sm text-text-secondary">可选补充投放口</span>
              <span className="font-mono text-caption text-text-tertiary">
                self-kb/records · {state?.inputSources?.dropboxFileCount ?? '—'} 文件
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-body-sm text-text-secondary">扫描缓存</span>
              <span className="truncate font-mono text-caption text-text-tertiary">
                {state?.scannedAt ? clip(state.scannedAt, 19) : '尚未扫描'}
              </span>
            </div>
            <p className="text-caption leading-relaxed text-text-tertiary">
              这两个入口是<strong className="text-text-secondary">只读自动消费</strong>，不需要把资料搬进
              <code>self-kb/records/</code>；该目录为空属正常。<code>self-kb/</code> 只存事件 / 算子 / 内核产出，绝不回写你的资料库。
            </p>
          </div>
          <div className="mt-4">
            <Button
              onClick={onScan}
              isLoading={scanning}
              leadingIcon={<RefreshCw className="h-4 w-4" />}
            >
              {scanning ? '扫描中…' : '扫描辅助行为信号'}
            </Button>
          </div>
        </Panel>

        <Panel eyebrow="辅助输入 · 6 工具会话扫描" title="行为信号源（诚实标 yield）">
          {toolRows.length === 0 ? (
            <EmptyState compact icon={<Network className="h-6 w-6" />} title="尚未扫描" description="点击左侧按钮扫描 6 个智能体工具的会话目录。" />
          ) : (
            <div className="space-y-2">
              {toolRows.map(([tool, info]) => (
                <div key={tool} className="flex items-center justify-between paper-inset rounded-lg px-3 py-2">
                  <span className="font-mono text-caption text-text-secondary">{tool}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-caption text-text-tertiary">
                      候选 {state?.scanPending ? '—' : info.hits}
                    </span>
                    <span className="font-mono tabular-nums text-text" title="带真实会话信号的文件数">
                      会话 {state?.scanPending ? '—' : (info.signalFileCount ?? 0)}
                    </span>
                    <Badge tone={YIELD_TONE[info.yieldTier] ?? 'melt'}>
                      {state?.scanPending ? '未扫描' : `${info.yieldTier} · 期望 ${info.expectedTier}`}
                    </Badge>
                  </div>
                </div>
              ))}
              <p className="text-caption text-text-tertiary">
                「候选」是文本命中数，不等于可用会话数。蒸馏只取高信号会话文件；应用配置、元数据、二进制乱码都不进语料。
              </p>
            </div>
          )}
        </Panel>
      </div>

      {state?.note && (
        <p className="mt-3 text-caption text-text-tertiary">{state.note}</p>
      )}

      {scan && (
        <Panel eyebrow="本次扫描明细" title="逐工具命中（稀疏源如实标未命中）" className="mt-4">
          <div className="space-y-2">
            {Object.entries(reportTools).map(([tool, info]) => (
              <div key={tool} className="paper-inset rounded-lg px-3 py-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-caption text-text-secondary">{tool}</span>
                  <Badge tone={YIELD_TONE[info.yieldTier] ?? 'melt'}>
                    {info.yieldTier === 'none' ? '未命中' : `${info.yieldTier} · 期望 ${info.expectedTier}`}
                  </Badge>
                </div>
                <p className="mt-1 text-caption text-text-tertiary">
                  文本候选 {info.hits} 文件 · 其中高信号会话 {info.signalFileCount ?? 0} 文件 · 跳过/不可解析 {info.parseErrors} · 根：{info.roots.join('；') || '（不存在）'}
                </p>
              </div>
            ))}
            <p className="text-caption text-text-tertiary">
              真实入口：个人知识库 {scan.inputSources?.byKind?.record ?? '—'} 文件 ·
              会话蒸馏账本 {scan.inputSources?.byKind?.ledger ?? '—'} 文件 ·
              合计 {scan.inputSources?.personalFileCount ?? '—'} 文件；
              可选补充投放口 {scan.inputSources?.dropboxFileCount ?? '—'} 文件（为空不影响蒸馏）。
            </p>
          </div>
        </Panel>
      )}
    </div>
  );
}

/* ───────────────────────── 蒸馏 ───────────────────────── */

function DistillTab({
  operators,
  typeFilter,
  statusFilter,
  onTypeFilter,
  onStatusFilter,
  onDistill,
  distilling,
  anchorMin,
  lastDistill,
}: {
  operators: KernelOperator[];
  typeFilter: string;
  statusFilter: string;
  onTypeFilter: (v: string) => void;
  onStatusFilter: (v: string) => void;
  onDistill: () => void;
  distilling: boolean;
  anchorMin: number;
  lastDistill?: DistillResult;
}) {
  const grouped = useMemo(() => {
    const map = new Map<string, KernelOperator[]>();
    for (const op of operators) {
      if (!map.has(op.type)) map.set(op.type, []);
      map.get(op.type)!.push(op);
    }
    return map;
  }, [operators]);

  return (
    <div className="mx-auto max-w-[1200px] p-5">
      <Toolbar
        left={
          <>
            <span className="editorial-label text-caption">类型</span>
            <div className="w-44">
              <Select value={typeFilter} onChange={(e) => onTypeFilter(e.target.value)} aria-label="类型筛选">
                <option value="all">全部类型</option>
                {KERNEL_OPERATOR_TYPE_ORDER.map((t) => (
                  <option key={t} value={t}>{KERNEL_OPERATOR_TYPE_LABELS[t]}</option>
                ))}
              </Select>
            </div>
            <span className="editorial-label text-caption">状态</span>
            <div className="w-36">
              <Select value={statusFilter} onChange={(e) => onStatusFilter(e.target.value)} aria-label="状态筛选">
                <option value="all">全部状态</option>
                <option value="established">established</option>
                <option value="pending">pending</option>
                <option value="seed">seed</option>
              </Select>
            </div>
          </>
        }
        right={
          <>
            <StatusPill tone={distilling ? 'running' : 'idle'} pulse={distilling}>
              {distilling ? '蒸馏中' : '引擎就绪'}
            </StatusPill>
            <Button onClick={onDistill} isLoading={distilling} leadingIcon={<Sparkles className="h-4 w-4" />}>
              {distilling ? '蒸馏中…' : '开始蒸馏'}
            </Button>
          </>
        }
      />

      {lastDistill && (
        <Panel eyebrow="本次蒸馏溯源" title="真实材料来源与喂入规模" className="mb-4">
          <div className="space-y-2">
            <p className="text-caption text-text-secondary">
              批次 {lastDistill.batches} · 每批实际喂入 {(lastDistill.batchChars ?? []).join(' / ')} 字符 ·
              established {lastDistill.established} / pending {lastDistill.pending}
            </p>
            {lastDistill.inputSources && (
              <div className="paper-inset rounded-md px-3 py-2 text-caption text-text-secondary">
                <p>
                  表面条目 {lastDistill.entriesStored ?? 0} 条（累计{' '}
                  {Object.entries(lastDistill.entriesByCategory ?? {}).map(([k, n]) => (
                    <span key={k} className="mr-1.5 font-mono">{k}={n}</span>
                  ))}
                  ）· 去「个人画像」页查看与同步
                </p>
                <p>
                  真实入口切片：
                  {Object.entries(lastDistill.inputSources.chunksByKind ?? {}).map(([k, n]) => (
                    <span key={k} className="mr-2 font-mono">{MATERIAL_KIND_LABEL[k] ?? k}={n}</span>
                  ))}
                  · 辅助行为信号 {lastDistill.inputSources.sessionChunks} 片
                </p>
                <p className="mt-1 font-mono text-text-tertiary">
                  sourceChars={lastDistill.inputSources.sourceChars} · fedChars={lastDistill.inputSources.fedChars}
                  {lastDistill.inputSources.coverageLimited && (
                    <span className="text-warning"> · 受批次/字符成本闸门截断，未覆盖部分如实标注</span>
                  )}
                </p>
              </div>
            )}
            {(lastDistill.materialFiles ?? []).length > 0 ? (
              <div className="max-h-52 space-y-1 overflow-auto">
                {lastDistill.materialFiles.map((m, i) => (
                  <div key={i} className="paper-inset rounded-md px-2.5 py-1.5 font-mono text-caption text-text-tertiary">
                    <span className="text-text-secondary">
                      [{MATERIAL_KIND_LABEL[m.kind ?? ''] ?? m.tool}] score={m.signalScore}
                    </span> {m.relPath}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-caption text-warning">本次没有可用的真实材料文件。</p>
            )}
            <p className="text-caption text-text-tertiary">
              按截断后的实际喂入长度切批、逐文件轮转覆盖；应用配置 / 缓存 / 二进制乱码不在此列。
            </p>
          </div>
        </Panel>
      )}

      {operators.length === 0 ? (
        <div className="p-6">
          <EmptyState
            eyebrow="蒸馏引擎"
            icon={<BrainCircuit className="h-7 w-7" />}
            title="尚无认知算子"
            description="系统会只读自动消费你的个人知识库与 AI 工具会话蒸馏账本，点「开始蒸馏」抽 8 类认知算子（操作规则，而非内容复述）。"
          />
        </div>
      ) : (
        <div className="space-y-5">
          {KERNEL_OPERATOR_TYPE_ORDER.filter((t) => grouped.has(t)).map((type) => (
            <div key={type}>
              <div className="mb-2 flex items-center gap-2">
                <Badge tone="melt">{KERNEL_OPERATOR_TYPE_LABELS[type]}</Badge>
                <span className="editorial-label text-caption">{grouped.get(type)!.length} 条</span>
              </div>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {grouped.get(type)!.map((op) => (
                  <OperatorCard key={op.id} op={op} anchorMin={anchorMin} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function OperatorCard({ op, anchorMin }: { op: KernelOperator; anchorMin: number }) {
  const anchorN = op.eventAnchorIds.length;
  const established = op.status === 'established';
  return (
    <article className={cn('paper-card rounded-xl px-4 py-3.5', established ? 'border-primary/40' : 'border-warning/40')}>
      <div className="mb-1.5 flex items-center gap-2">
        <Badge tone={established ? 'success' : op.status === 'pending' ? 'warning' : 'melt'}>
          {established ? 'established' : op.status}
        </Badge>
        <span className="text-caption text-text-tertiary">锚点 {anchorN}</span>
        <span className="text-caption text-text-tertiary">· 来源 {op.sourceRef || '—'}</span>
      </div>
      <p className="text-body-sm leading-relaxed text-text-secondary">{op.rule}</p>
      {!established && (
        <p className="mt-1.5 text-caption text-warning">锚点不足 {anchorMin} 条，停在 pending（需更多真实事件锚定）</p>
      )}
    </article>
  );
}

/* ───────────────────────── 个人画像 ───────────────────────── */

const PROFILE_CATEGORY_FILES: Record<string, string> = {
  D: '10-事迹.md', P: '20-过程.md', G: '30-目标与结果.md', T: '40-思考.md',
  C: '50-认知.md', E: '60-经验.md', X: '70-坑.md', Q: '80-原话.md',
};

function ProfileTab({
  profile,
  loading,
  onSync,
  syncing,
  onAdd,
  adding,
}: {
  profile: ProfileView | null;
  loading: boolean;
  onSync: () => void;
  syncing: boolean;
  onAdd: (req: { category: string; title: string; content: string; quote?: string; date?: string }) => void;
  adding: boolean;
}) {
  const [cat, setCat] = useState('C');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [quote, setQuote] = useState('');
  const [date, setDate] = useState('');
  const kernelOpStatus = profile?.operatorsByStatus ?? {};

  const submit = () => {
    if (!title.trim() || !content.trim()) {
      toast.error('标题与内容都必须非空');
      return;
    }
    if (cat === 'Q' && !quote.trim()) {
      toast.error('Q 类（原话）必须逐字粘贴原话，不许改写');
      return;
    }
    onAdd({ category: cat, title, content, quote, date });
    setTitle('');
    setContent('');
    setQuote('');
  };

  if (loading) {
    return <div className="p-8"><Spinner /></div>;
  }
  if (!profile) {
    return (
      <div className="p-6">
        <EmptyState
          eyebrow="个人画像"
          icon={<BrainCircuit className="h-7 w-7" />}
          title="画像尚未建立"
          description="先在「蒸馏」页跑一次蒸馏沉淀，再回到这里查看表面条目与认知内核。"
        />
      </div>
    );
  }
  const allEntries = profile?.categories.flatMap((c) => c.entries) ?? [];
  const manualCount = allEntries.filter((e) => e.origin === 'manual').length;
  const distillCount = allEntries.length - manualCount;

  return (
    <div className="mx-auto max-w-[1100px] space-y-4 p-5">
      <Panel
        eyebrow="认知碎片 · 手动录入"
        title="零散认知写进个人知识库"
        toolbar={<Badge tone="success">已有 {manualCount} 条手动</Badge>}
      >
        <div className="space-y-3">
          <p className="text-caption leading-relaxed text-text-secondary">
            手动碎片写进 <code>self-kb.ck_entries</code>（origin=manual），写入后自动重投影到
            <span className="font-mono"> 个人知识库\个人画像\ </span>
            的 8 个分册；该目录本身在个人知识库根内，所以下一次蒸馏会把这些碎片一并当输入源消费。
            <strong className="text-text">不要直接改投影文件</strong>，否则会被下一次投影覆盖。
          </p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <div>
              <label className="editorial-label text-caption">类别</label>
              <Select value={cat} onChange={(e) => setCat(e.target.value)}>
                <option value="D">D 事迹</option>
                <option value="P">P 过程</option>
                <option value="G">G 目标与结果</option>
                <option value="T">T 思考</option>
                <option value="C">C 认知</option>
                <option value="E">E 经验</option>
                <option value="X">X 坑</option>
                <option value="Q">Q 原话（逐字）</option>
              </Select>
            </div>
            <div className="md:col-span-2">
              <label className="editorial-label text-caption">标题</label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="一句话说清这条碎片是什么" />
            </div>
            <div>
              <label className="editorial-label text-caption">日期（可选）</label>
              <Input value={date} onChange={(e) => setDate(e.target.value)} placeholder="YYYY-MM-DD" />
            </div>
          </div>
          <div>
            <label className="editorial-label text-caption">内容（背景 / 动作 / 结果，写细节）</label>
            <Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={3} placeholder="具体发生的事、当时的判断、可复用的经验……" />
          </div>
          {cat === 'Q' && (
            <div>
              <label className="editorial-label text-caption">原话（逐字粘贴，一字不改）</label>
              <Textarea value={quote} onChange={(e) => setQuote(e.target.value)} rows={2} placeholder="亲口说的原话" />
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <p className="text-caption text-text-tertiary">
              写完后可在下方 8 个分册里核对落点，页脚会标「手动输入 / 蒸馏」来源。
            </p>
            <Button onClick={submit} isLoading={adding} leadingIcon={<Sparkles className="h-4 w-4" />}>
              写入个人知识库
            </Button>
          </div>
        </div>
      </Panel>

      <Panel
        eyebrow="口径 · 两个输入源"
        title="个人知识库（真源） + AI 工具会话蒸馏账本"
        toolbar={
          <Button onClick={onSync} isLoading={syncing} leadingIcon={<RefreshCw className="h-4 w-4" />}>
            {syncing ? '同步中…' : '重投影到个人知识库'}
          </Button>
        }
      >
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div className="paper-inset rounded-lg px-3 py-2">
              <p className="text-caption text-text-tertiary">表面条目总数</p>
              <p className="font-mono tabular-nums text-body text-text">{profile?.totalEntries ?? 0}</p>
            </div>
            <div className="paper-inset rounded-lg px-3 py-2">
              <p className="text-caption text-text-tertiary">手动碎片</p>
              <p className="font-mono tabular-nums text-body text-text">{manualCount}</p>
            </div>
            <div className="paper-inset rounded-lg px-3 py-2">
              <p className="text-caption text-text-tertiary">蒸馏沉淀</p>
              <p className="font-mono tabular-nums text-body text-text">{distillCount}</p>
            </div>
            <div className="paper-inset rounded-lg px-3 py-2">
              <p className="text-caption text-text-tertiary">内核算子</p>
              <p className="font-mono tabular-nums text-body text-text">
                {kernelOpStatus.established ?? 0} <span className="text-caption text-text-tertiary">established</span>
              </p>
            </div>
          </div>
          <p className="text-caption text-text-tertiary">{profile.note}</p>
          <p className="font-mono text-caption text-text-tertiary">投影落点：{profile.profileDir}</p>
        </div>
      </Panel>

      <Panel eyebrow="AI 学得像他的关键" title="认知内核（装载即按他的逻辑运转）">
        {profile.kernel ? (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg paper-inset p-3 font-mono text-caption leading-relaxed text-text-secondary">
            {profile.kernel.contextBlock}
          </pre>
        ) : (
          <p className="text-caption text-text-tertiary">
            尚未编译内核：先蒸馏出 established 算子（每条 ≥3 个真实事件锚），再到「内核」页点编译。
          </p>
        )}
      </Panel>

      {profile.categories.map((c) => (
        <Panel
          key={c.code}
          eyebrow={`分册 ${PROFILE_CATEGORY_FILES[c.code] ?? ''}`}
          title={`${c.label}（${c.code}）`}
          toolbar={<Badge tone="melt">{c.count} 条</Badge>}
        >
          {c.entries.length === 0 ? (
            <p className="text-caption text-text-tertiary">
              暂无条目——蒸馏材料里没有这类内容，或还没蒸馏到覆盖这部分。
            </p>
          ) : (
            <div className="max-h-80 space-y-2 overflow-auto">
              {c.entries.map((e) => (
                <article key={`${c.code}-${e.entryNo}`} className="paper-inset rounded-lg px-3 py-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <h4 className="text-body-sm font-medium text-text">
                      <span className="font-mono text-caption text-text-tertiary">{c.code}-{String(e.entryNo).padStart(3, '0')} · </span>
                      {e.title}
                    </h4>
                    <Badge tone={e.origin === 'manual' ? 'success' : 'melt'}>
                      {e.origin === 'manual' ? '手动输入' : '蒸馏'}
                    </Badge>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-body-sm leading-relaxed text-text-secondary">{e.content}</p>
                  {e.quote && (
                    <p className="mt-1.5 border-l-2 border-border-primary pl-2.5 text-body-sm italic leading-relaxed text-text-secondary">
                      「{e.quote}」
                    </p>
                  )}
                  <p className="mt-1.5 text-caption text-text-tertiary">
                    {[e.date, e.tool, e.sourceRef].filter(Boolean).join(' · ') || '—'}
                  </p>
                </article>
              ))}
            </div>
          )}
        </Panel>
      ))}

    </div>
  );
}

/* ───────────────────────── 内核 ───────────────────────── */

function KernelTab({
  payload,
  onPrecipitate,
  precipitating,
}: {
  payload: KernelPayload | null;
  onPrecipitate: () => void;
  precipitating: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const copyContext = async () => {
    // 必须取后端完整 context_block（含声纹/样例/立场/张力），不能在前端拼残缺文本
    setExporting(true);
    try {
      const { contextBlock } = await cognitiveKernelApi.context();
      await navigator.clipboard.writeText(contextBlock);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('导出失败：内核尚未编译，或剪贴板不可用');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1100px] p-5">
      <Toolbar
        right={
          <>
            <Button variant="secondary" onClick={copyContext} disabled={!payload} isLoading={exporting} leadingIcon={<ClipboardCopy className="h-4 w-4" />}>
              {copied ? '已复制' : exporting ? '导出中…' : '导出 context_block'}
            </Button>
            <Button onClick={onPrecipitate} isLoading={precipitating} leadingIcon={<RefreshCw className="h-4 w-4" />}>
              {precipitating ? '编译中…' : '重新编译'}
            </Button>
          </>
        }
      />

      {!payload ? (
        <div className="p-6">
          <EmptyState
            eyebrow="内核"
            icon={<Waves className="h-7 w-7" />}
            title="尚未编译内核"
            description="先在「蒸馏」视图积累 established 算子（锚够 ≥3 条真实事件），再点「重新编译」。"
            steps={[
              { label: '蒸馏出 established 算子', hint: '每条算子锚定 ≥3 真实事件' },
              { label: '编译内核', hint: '编译成 system_instruction / constraints / samples / voice_model / stance_index / tension_set' },
              { label: '生成或导出给外部 AI', hint: '装载内核以他的逻辑产出' },
            ]}
            action={<Button onClick={onPrecipitate} isLoading={precipitating}>重新编译</Button>}
          />
        </div>
      ) : (
        <div className="space-y-4">
          <Panel eyebrow="系统指令" title="让 LLM 变成他的系统指令">
            <p className="text-body-sm leading-relaxed text-text-secondary whitespace-pre-wrap">{payload.systemInstruction}</p>
          </Panel>
          <Panel eyebrow="硬约束" title="客观硬约束（违反即不像他）">
            <ul className="space-y-1.5">
              {(payload.constraints ?? []).map((c, i) => (
                <li key={i} className="paper-inset rounded-md px-3 py-2 text-body-sm text-text-secondary">{c}</li>
              ))}
            </ul>
          </Panel>
          <Panel eyebrow="声纹模型" title="voice_model">
            <p className="text-body-sm text-text-secondary">指纹：{payload.voiceModel?.statisticalFingerprint}</p>
            {payload.voiceModel?.measuredBaseline ? (
              <div className="mt-2 paper-inset rounded-md px-3 py-2 text-caption text-text-secondary">
                <span className="font-medium text-success">机械实测基线</span>：句长方差 {payload.voiceModel.measuredBaseline.lenVar}
                {' · '}逗号密度 {payload.voiceModel.measuredBaseline.commaDensity}
                {' · '}短句占比 {payload.voiceModel.measuredBaseline.shortRatio}
                <div className="mt-0.5 text-text-tertiary">{payload.voiceModel.measuredBaseline.note}</div>
              </div>
            ) : (
              <p className="mt-2 text-caption text-warning">机械实测基线：未测（无真实记录语料，未填默认值）</p>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(payload.voiceModel?.signatureExpressions ?? []).map((e, i) => (
                <Badge key={i} tone="melt">{e}</Badge>
              ))}
              {(payload.voiceModel?.forbiddenWords ?? []).map((w, i) => (
                <Badge key={i} tone="error">{w}</Badge>
              ))}
            </div>
          </Panel>
          <Panel eyebrow="规则样例" title="samples（算子在行动中 · 现造演示，非原话）">
            {(payload.samples ?? []).length === 0 ? (
              <p className="text-caption text-text-tertiary">（无）</p>
            ) : (
              <div className="space-y-1.5">
                {(payload.samples ?? []).map((s, i) => (
                  <div key={i} className="paper-inset rounded-md px-3 py-2">
                    <div className="mb-1 flex items-center gap-2">
                      <Badge tone="melt">{KERNEL_OPERATOR_TYPE_LABELS[s.operatorType as keyof typeof KERNEL_OPERATOR_TYPE_LABELS] ?? s.operatorType}</Badge>
                      <span className="text-caption text-text-tertiary">{s.ruleApplied}</span>
                    </div>
                    <p className="text-body-sm text-text-secondary">{s.text}</p>
                  </div>
                ))}
              </div>
            )}
            <p className="mt-2 text-caption text-text-tertiary">样例用于演示规则如何作用于新句子，不是可抄的素材。</p>
          </Panel>
          <Panel eyebrow="立场索引" title="stance_index（预计算，杜绝临场编中立）">
            <div className="space-y-1.5">
              {(payload.stanceIndex ?? []).map((s, i) => (
                <div key={i} className="paper-inset rounded-md px-3 py-2">
                  <span className="text-body-sm font-medium text-text">{s.topic}</span>
                  <span className="mx-1.5 text-text-muted">→</span>
                  <span className="text-body-sm text-text-secondary">{s.stance}</span>
                </div>
              ))}
            </div>
          </Panel>
          <Panel eyebrow="张力集" title="tension_set（保留不调和）">
            <div className="space-y-1.5">
              {(payload.tensionSet ?? []).map((t, i) => (
                <div key={i} className="paper-inset rounded-md px-3 py-2 text-body-sm text-text-secondary">{t}</div>
              ))}
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── 生成 ───────────────────────── */

function GenerateTab({
  generatedText,
  voiceGate,
  onGenerate,
  generating,
  onVerify,
  verifying,
  onCalibrate,
  calibrating,
}: {
  generatedText: string;
  voiceGate?: AiFlavorGate;
  onGenerate: (topic: string, fmt: string) => void;
  generating: boolean;
  onVerify: (text: string) => void;
  verifying: boolean;
  onCalibrate: (like: boolean, note: string) => void;
  calibrating: boolean;
}) {
  const [topic, setTopic] = useState('');
  const [fmt, setFmt] = useState('长文');
  const [calibNote, setCalibNote] = useState('');

  return (
    <div className="mx-auto max-w-[1100px] p-5">
      <Panel eyebrow="装载内核生成" title="以他的逻辑产出（零检索）">
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-body-sm font-medium text-text">主题</span>
            <Input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="想让他就什么产出？" />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-body-sm font-medium text-text">格式</span>
            <div className="w-48">
              <Select value={fmt} onChange={(e) => setFmt(e.target.value)} aria-label="生成格式">
                <option value="长文">长文</option>
                <option value="短帖">短帖</option>
                <option value="对话">对话</option>
                <option value="复盘">复盘</option>
              </Select>
            </div>
          </label>
          <Button
            onClick={() => onGenerate(topic.trim(), fmt)}
            isLoading={generating}
            disabled={!topic.trim()}
            leadingIcon={<Sparkles className="h-4 w-4" />}
          >
            {generating ? '生成中…' : '以他的逻辑生成'}
          </Button>
        </div>
      </Panel>

      {generatedText && (
        <Panel eyebrow="产出（零检索）" title="生成文本" className="mt-4">
          {voiceGate && !voiceGate.passed && (
            <div className="paper-inset mb-3 rounded-md px-3 py-2 text-caption text-warning">
              机械闸门未通过：检测到 {voiceGate.hitCount} 处通用 AI 套话
              （{voiceGate.hits.join('、') || '—'}）。这段文本不应被视为「他写的」，仅供核查；
              真机 7b 模型常无视提示词里的语感禁令。
            </div>
          )}
          <Textarea rows={12} value={generatedText} readOnly className="font-serif" />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => navigator.clipboard?.writeText(generatedText)} leadingIcon={<ClipboardCopy className="h-3.5 w-3.5" />}>
              复制
            </Button>
            <Button variant="secondary" size="sm" onClick={() => onVerify(generatedText)} isLoading={verifying} leadingIcon={<ShieldAlert className="h-3.5 w-3.5" />}>
              校验 me-ness
            </Button>
            <span className="mx-1 text-caption text-text-tertiary">像他吗？</span>
            <Button variant="secondary" size="sm" onClick={() => onCalibrate(true, '')}>像</Button>
            <Button variant="danger" size="sm" onClick={() => onCalibrate(false, calibNote)} isLoading={calibrating}>不像</Button>
            <Input
              className="ml-1 w-56"
              value={calibNote}
              onChange={(e) => setCalibNote(e.target.value)}
              placeholder="不像的原因（不像时填写，用于提炼硬约束）"
            />
          </div>
        </Panel>
      )}
    </div>
  );
}

/* ───────────────────────── 校验校准 ───────────────────────── */

function VerifyTab({
  verifyResult,
  hasText,
}: {
  verifyResult: VerifyScore | null;
  hasText: boolean;
}) {
  if (!verifyResult) {
    return (
      <div className="mx-auto max-w-[1100px] p-5">
        <EmptyState
          eyebrow="校验校准"
          icon={<ShieldAlert className="h-7 w-7" />}
          title="尚无校验结果"
          description={hasText ? '在「生成」视图点「校验 me-ness」后，这里会拆解立场一致率 / 张力保留率 / 声纹统计距离 / 事件可映射率四项客观闸门。' : '请先在「生成」视图生成一段文本，再回来校验。'}
        />
      </div>
    );
  }
  const v = verifyResult;
  const em = v.eventMappability;
  const vd = v.voiceDistance;
  return (
    <div className="mx-auto max-w-[1100px] space-y-4 p-5">
      <Panel eyebrow="me-ness 四项客观闸门" title="非 AI 自评 · 缺项如实留空">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Badge tone={v.meNessVerdict === 'measured' ? 'success' : v.meNessVerdict === 'rejected' ? 'error' : 'warning'}>
            {v.meNessVerdict === 'measured'
              ? '四项齐全 · 已评分'
              : v.meNessVerdict === 'rejected'
                ? '机械闸门否决 · 评分作废'
                : '分项未齐 · 不掺假填充'}
          </Badge>
          <span className="text-caption text-text-tertiary">
            机械套话命中 {v.aiFlavor?.hitCount ?? 0} / 阈值 {v.aiFlavor?.threshold ?? '—'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Metric label="立场一致率" value={v.stanceConsistencyRate} />
          <Metric label="张力保留率" value={v.tensionRetentionRate} />
          <Metric label="声纹相似度" value={vd.similarity} />
          <Metric label="事件可映射率" value={em.rate} />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Metric label="声纹统计距离" value={vd.distance} />
          <Metric label="声纹机械分" value={v.voiceMetrics.score} />
          <Metric label="综合 me-ness（4/4）" value={v.overallMeNess} />
          <Metric label={`部分分（${v.measuredComponentCount}/4）`} value={v.partialMeNess} />
        </div>
        {v.overallMeNess === null && (
          <div className="paper-inset mt-3 rounded-md px-3 py-2 text-caption text-warning">{v.honest}</div>
        )}
        {v.aiFlavor && !v.aiFlavor.passed && (
          <div className="paper-inset mt-2 rounded-md px-3 py-2 text-caption text-error">
            机械判定这段是通用 AI 八股：{v.aiFlavor.hits.join('、') || '（结构命中）'}。
            总分与部分分均已作废，不要拿语义自评的高分当「像他」。
          </div>
        )}
        {!v.llmMeasured && (
          <div className="paper-inset mt-2 rounded-md px-3 py-2 text-caption text-warning">
            语义两项（立场/张力）本次不可测：{v.stanceNotes}
          </div>
        )}
      </Panel>

      <Panel eyebrow="反编造核验" title="事件可映射率（具体事实能否追溯到真实依据）">
        <p className="text-body-sm text-text-secondary">
          事实句 {em.factualSentenceCount} 条 · 可映射 {em.mappedSentenceCount} 条 · 覆盖率阈值 {em.coverageThreshold}
        </p>
        {em.unmappedFacts.length > 0 ? (
          <div className="mt-2 space-y-1.5">
            <p className="text-caption text-error">以下事实性断言找不到真实依据，需要人工核查是否编造：</p>
            {em.unmappedFacts.map((f, i) => (
              <div key={i} className="paper-inset rounded-md px-3 py-2 text-caption text-error">
                {f.sentence}
                {f.bestCoverage !== null && (
                  <span className="ml-2 text-text-tertiary">最高覆盖率 {f.bestCoverage}</span>
                )}
              </div>
            ))}
          </div>
        ) : em.rate === null ? (
          <p className="mt-2 text-caption text-warning">本项不可测：{em.note}</p>
        ) : (
          <p className="mt-2 text-caption text-success">无未映射的事实性断言。</p>
        )}
        {em.mappedEventIds.length > 0 && (
          <p className="mt-2 text-caption text-text-tertiary">映射到的真实依据：{em.mappedEventIds.join('、')}</p>
        )}
        <p className="mt-2 text-caption text-text-tertiary">{em.note}</p>
      </Panel>

      <Panel eyebrow="声纹统计距离" title="机械实测基线 vs 当前文本">
        {vd.baseline ? (
          <div className="paper-inset space-y-0.5 rounded-md px-3 py-2 text-caption text-text-secondary">
            <div>基线：句长方差 {vd.baseline.lenVar} · 逗号密度 {vd.baseline.commaDensity} · 短句占比 {vd.baseline.shortRatio}</div>
            <div>
              当前：{vd.current
                ? `句长方差 ${vd.current.lenVar} · 逗号密度 ${vd.current.commaDensity} · 短句占比 ${vd.current.shortRatio}`
                : '不可测'}
            </div>
            <div className="text-text-tertiary">{vd.baseline.note}</div>
          </div>
        ) : (
          <p className="text-caption text-warning">{vd.note}</p>
        )}
        {vd.baseline && <p className="mt-2 text-caption text-text-tertiary">{vd.note}</p>}
      </Panel>

      <Panel eyebrow="机械明细" title="句法统计 / 禁忌词 / 语义说明">
        <div className="space-y-2">
          <div className="paper-inset rounded-md px-3 py-2 text-caption text-text-secondary">
            句数 {v.voiceMetrics.sentenceCount} · 平均句长 {v.voiceMetrics.avgLen} · 句长方差 {v.voiceMetrics.lenVar} · 逗号密度 {v.voiceMetrics.commaDensity} · 短句占比 {v.voiceMetrics.shortRatio}
          </div>
          {v.voiceMetrics.forbiddenHits.length > 0 && (
            <div className="paper-inset rounded-md px-3 py-2 text-caption text-error">
              命中禁忌词：{v.voiceMetrics.forbiddenHits.join('、')}
            </div>
          )}
          {v.voiceMetrics.signatureHits.length > 0 && (
            <div className="paper-inset rounded-md px-3 py-2 text-caption text-success">
              命中标志表达：{v.voiceMetrics.signatureHits.join('、')}
            </div>
          )}
          <div className="paper-inset rounded-md px-3 py-2 text-caption text-text-secondary">立场说明：{v.stanceNotes}</div>
          <div className="paper-inset rounded-md px-3 py-2 text-caption text-text-secondary">张力说明：{v.tensionNotes}</div>
        </div>
      </Panel>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="paper-inset rounded-lg px-3 py-2.5 text-center">
      <div className="font-mono text-h4 tabular-nums text-text">
        {value === null ? '—' : `${Math.round(value * 100)}%`}
      </div>
      <div className="mt-0.5 text-caption text-text-tertiary">{label}</div>
    </div>
  );
}

CognitiveKernelPage.displayName = 'CognitiveKernelPage';

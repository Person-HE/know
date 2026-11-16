// src/client/pages/personal-distill/PersonalDistillPage.tsx
// Personal distill wizard: 来源 → 文件 → 沉淀
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Database,
  FileText,
  FolderOpen,
  Loader2,
  ScanLine,
  Sparkles,
} from 'lucide-react';
import { AppShell } from '@/app/layout/AppShell';
import { Button, EmptyState, Spinner } from '@/ui';
import { cn, notifyError, notifySuccess, formatBytes } from '@/shared/utils';
import {
  personalDistillApi,
  type DistillSourceFile,
  type DistillSourceStatus,
  type DistillImportResult,
} from '@/shared/api';
import { ROUTES } from '@/shared/constants/routes';

const ALL_SOURCES = ['.workbuddy', '.qoder', '.qoder-cn', '.trae', '.openclaw', '.mimocode'] as const;

const SOURCE_HINTS: Record<string, string> = {
  '.workbuddy': 'WorkBuddy 长期记忆 / 对话沉淀',
  '.qoder': 'Qoder 记忆与上下文',
  '.qoder-cn': 'Qoder 国内版记忆与上下文',
  '.trae': 'Trae 编码助手记忆',
  '.openclaw': 'OpenClaw 会话偏好',
  '.mimocode': 'Mimocode 记忆',
};

type Step = 1 | 2 | 3;

const STEPS: Array<{ id: Step; label: string; short: string }> = [
  { id: 1, label: '来源', short: '扫描 AI 工具目录' },
  { id: 2, label: '文件', short: '勾选候选 .md 文件' },
  { id: 3, label: '沉淀', short: '蒸馏预览并写入知识库' },
];

function StepStepper({ step }: { step: Step }) {
  return (
    <ol className="mb-8 flex flex-wrap items-stretch gap-2">
      {STEPS.map((item, index) => {
        const active = item.id === step;
        const done = item.id < step;
        const upcoming = item.id > step;
        return (
          <li key={item.id} className="flex min-w-0 flex-1 items-center gap-2">
            <div
              className={cn(
                'flex min-w-0 flex-1 items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors',
                active && 'border-melt-400/60 bg-melt-50 shadow-[inset_0_1px_0_oklch(1_0_0/0.45)]',
                done && 'border-success-200 bg-success-50',
                upcoming && 'border-border bg-surface',
              )}
            >
              <span
                className={cn(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-caption font-medium',
                  active && 'bg-melt-500 text-fg-on-solid',
                  done && 'bg-success text-fg-on-solid',
                  upcoming && 'border border-border bg-bg-tertiary text-text-muted',
                )}
              >
                {done ? <Check className="h-4 w-4" /> : item.id}
              </span>
              <div className="min-w-0">
                <div
                  className={cn(
                    'text-body-sm font-medium',
                    active ? 'text-text' : done ? 'text-success-700' : 'text-text-tertiary',
                  )}
                >
                  {item.label}
                </div>
                <div className="truncate text-caption text-text-muted">{item.short}</div>
              </div>
            </div>
            {index < STEPS.length - 1 && (
              <ArrowRight className="hidden h-4 w-4 shrink-0 text-text-muted sm:block" />
            )}
          </li>
        );
      })}
    </ol>
  );
}

function SourceStatusPill({ status }: { status?: DistillSourceStatus }) {
  if (!status) {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-border bg-bg-tertiary px-1.5 py-0.5 font-mono text-caption text-text-muted">
        待扫描
      </span>
    );
  }
  if (status.exists) {
    return (
      <span className="inline-flex items-center gap-1 rounded-sm border border-success-200 bg-success-50 px-1.5 py-0.5 font-mono text-caption text-success-700">
        <Check className="h-3 w-3" />
        已检测
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-border bg-bg-tertiary px-1.5 py-0.5 font-mono text-caption text-text-muted">
      未找到
    </span>
  );
}

export function PersonalDistillPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>(1);
  const [sources, setSources] = useState<string[]>([...ALL_SOURCES]);
  const [sourceStatus, setSourceStatus] = useState<DistillSourceStatus[]>([]);
  const [files, setFiles] = useState<DistillSourceFile[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [markdown, setMarkdown] = useState<string>('');
  const [result, setResult] = useState<DistillImportResult | null>(null);

  const [scanning, setScanning] = useState(false);
  const [distilling, setDistilling] = useState(false);
  const [importing, setImporting] = useState(false);

  const selectedFiles = useMemo(
    () => files.filter((f) => selected.has(f.absPath)),
    [files, selected],
  );
  const selectedCount = selectedFiles.length;
  const selectedBytes = selectedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);

  const toggleSource = (s: string) => {
    setSources((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const toggleFile = (absPath: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(absPath)) next.delete(absPath);
      else next.add(absPath);
      return next;
    });
  };

  const handleScan = async () => {
    if (sources.length === 0) {
      notifyError({ message: '请至少选择一个来源目录' });
      return;
    }
    setScanning(true);
    try {
      const data = await personalDistillApi.scan(sources);
      setSourceStatus(data.sources);
      setFiles(data.files);
      setSelected(new Set(data.files.map((f) => f.absPath)));
      setMarkdown('');
      setResult(null);
      setStep(2);
      if (data.files.length === 0) {
        notifyError({
          message: '所选来源中未找到 .md 记忆/偏好文件（已排除密钥与 node_modules）',
        });
      }
    } catch (err) {
      notifyError(err, '扫描来源失败');
    } finally {
      setScanning(false);
    }
  };

  const handleDistill = async () => {
    if (selectedCount === 0) {
      notifyError({ message: '请至少勾选一个文件后再蒸馏' });
      return;
    }
    setDistilling(true);
    try {
      const chosen = selectedFiles.map((f) => f.absPath);
      const data = await personalDistillApi.distill({ files: chosen });
      setMarkdown(data.markdown || '（蒸馏结果为空）');
      setResult(null);
      setStep(3);
    } catch (err) {
      notifyError(err, '蒸馏失败');
    } finally {
      setDistilling(false);
    }
  };

  const handleImport = async () => {
    if (!markdown.trim()) {
      notifyError({ message: '蒸馏内容为空，无法沉淀' });
      return;
    }
    setImporting(true);
    try {
      const chosen = selectedFiles.map((f) => f.absPath);
      const data = await personalDistillApi.importToKb({ markdown, files: chosen });
      setResult(data);
      notifySuccess('已沉淀进「个人知识库」');
    } catch (err) {
      notifyError(err, '沉淀失败');
    } finally {
      setImporting(false);
    }
  };

  const handleReset = () => {
    setStep(1);
    setFiles([]);
    setSelected(new Set());
    setMarkdown('');
    setResult(null);
  };

  return (
    <AppShell
      header={
        <span className="flex items-center gap-2 text-caption text-text-secondary">
          <Sparkles className="h-4 w-4 text-melt-600" />
          扫描 AI 工具记忆 / 偏好 → 蒸馏过程·经历·经验·认知 → 沉淀进个人知识库
        </span>
      }
    >
      <div className="mx-auto flex min-h-0 w-full max-w-[900px] flex-1 flex-col overflow-y-auto px-6 py-8 md:px-8">
        <div className="mb-2 flex items-center gap-3">
          <Sparkles className="h-5 w-5 text-melt-600" />
          <div>
            <h1 className="text-h3 font-semibold text-text">个人经验蒸馏</h1>
            <p className="mt-0.5 text-body-sm text-text-secondary">
              把散落在本机 AI 工具里的记忆，按「过程 → 经历 → 经验 → 认知」蒸馏沉淀进个人知识库，重点保留一遍遍经历的过程。
            </p>
          </div>
        </div>

        <StepStepper step={step} />

        {/* 步骤 1：来源 */}
        {step === 1 && (
          <section className="frost-panel space-y-5 p-6">
            <div>
              <h2 className="text-h4 font-semibold text-text">选择要扫描的来源</h2>
              <p className="mt-1 text-body-sm text-text-secondary">
                仅读取只读白名单中的 .md 记忆/偏好文件，自动排除 .env、密钥与 node_modules。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {ALL_SOURCES.map((s) => {
                const st = sourceStatus.find((x) => x.name === s);
                const active = sources.includes(s);
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => toggleSource(s)}
                    aria-pressed={active}
                    className={cn(
                      'rounded-lg border p-4 text-left transition-colors',
                      active
                        ? 'border-melt-400/70 bg-melt-50 shadow-[inset_0_1px_0_oklch(1_0_0/0.5)]'
                        : 'border-border bg-surface hover:border-melt-300',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FolderOpen
                          className={cn('h-4 w-4', active ? 'text-melt-600' : 'text-text-muted')}
                        />
                        <span className="font-mono text-body-sm font-medium text-text">{s}</span>
                      </div>
                      <SourceStatusPill status={st} />
                    </div>
                    <p className="mt-2 text-caption text-text-secondary">
                      {SOURCE_HINTS[s] ?? '本地记忆目录'}
                    </p>
                    {st?.home && (
                      <p className="mt-1 truncate font-mono text-[11px] text-text-muted" title={st.home}>
                        {st.home}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>

            {sourceStatus.length > 0 && (
              <div className="rounded-md border border-border bg-bg-tertiary px-3 py-2 text-caption text-text-secondary">
                上次扫描：{sourceStatus.filter((s) => s.exists).length}/{sourceStatus.length} 个来源可用
                ，共发现 {files.length} 个候选文件。
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-caption text-text-muted">建议全选，再在下一步按需剔除。</p>
              <Button
                size="md"
                leadingIcon={<ScanLine className="h-4 w-4" />}
                onClick={handleScan}
                isLoading={scanning}
                disabled={sources.length === 0}
              >
                扫描来源
              </Button>
            </div>
          </section>
        )}

        {/* 步骤 2：文件 */}
        {step === 2 && (
          <section className="space-y-4">
            <div className="frost-panel space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-h4 font-semibold text-text">候选文件</h2>
                  <p className="mt-1 text-body-sm text-text-secondary">
                    已选 <span className="font-mono tabular-nums text-text">{selectedCount}</span>
                    /{files.length} 个文件
                    {selectedBytes > 0 && (
                      <>
                        {' · '}
                        <span className="font-mono tabular-nums">{formatBytes(selectedBytes)}</span>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setSelected(new Set(files.map((f) => f.absPath)))}
                    disabled={files.length === 0 || selectedCount === files.length}
                  >
                    全选
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setSelected(new Set())}
                    disabled={selectedCount === 0}
                  >
                    清空
                  </Button>
                </div>
              </div>

              {sourceStatus.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {sourceStatus.map((s) => (
                    <span
                      key={s.name}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-caption',
                        s.exists
                          ? 'border-melt-200 bg-melt-50 text-melt-800'
                          : 'border-border bg-bg-tertiary text-text-muted',
                      )}
                    >
                      {s.name}
                      <span className="opacity-70">{s.exists ? '可用' : '缺失'}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {scanning ? (
              <div className="flex h-40 items-center justify-center">
                <Spinner className="h-8 w-8 text-melt-600" />
              </div>
            ) : files.length === 0 ? (
              <EmptyState
                icon={<AlertCircle className="h-8 w-8 text-text-muted" />}
                title="未找到可蒸馏的 .md 文件"
                description="所选来源中没有可用记忆/偏好文件。请返回上一步调整来源，或确认对应工具目录存在。"
                action={
                  <Button size="sm" variant="secondary" onClick={() => setStep(1)}>
                    返回选择来源
                  </Button>
                }
              />
            ) : (
              <ul className="space-y-2">
                {files.map((f) => {
                  const checked = selected.has(f.absPath);
                  return (
                    <li key={f.absPath}>
                      <label
                        className={cn(
                          'flex cursor-pointer gap-3 rounded-lg border bg-surface p-3 transition-colors',
                          checked
                            ? 'border-melt-300/70 bg-melt-50/40'
                            : 'border-border hover:border-melt-300/50',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleFile(f.absPath)}
                          className="mt-1 h-4 w-4 accent-[var(--color-primary)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <FileText
                              className={cn(
                                'h-4 w-4 shrink-0',
                                checked ? 'text-melt-600' : 'text-text-muted',
                              )}
                            />
                            <span className="truncate text-body-sm font-medium text-text">
                              {f.title}
                            </span>
                            <span className="font-mono text-caption tabular-nums text-text-muted">
                              {formatBytes(f.sizeBytes)}
                            </span>
                            <span className="rounded-sm border border-border bg-bg-tertiary px-1.5 py-0.5 font-mono text-[11px] text-text-secondary">
                              {f.source}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-caption text-text-muted">
                            {f.relPath}
                          </div>
                          {f.preview && (
                            <div className="mt-1 line-clamp-2 text-caption text-text-secondary">
                              {f.preview}
                            </div>
                          )}
                        </div>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button size="sm" variant="ghost" onClick={() => setStep(1)} disabled={distilling}>
                上一步 · 来源
              </Button>
              <Button
                size="md"
                leadingIcon={<Sparkles className="h-4 w-4" />}
                onClick={handleDistill}
                isLoading={distilling}
                disabled={selectedCount === 0}
              >
                开始蒸馏（{selectedCount}）
              </Button>
            </div>
          </section>
        )}

        {/* 步骤 3：沉淀 */}
        {step === 3 && (
          <section className="space-y-4">
            <div className="frost-panel space-y-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-h4 font-semibold text-text">蒸馏预览</h2>
                  <p className="mt-1 text-body-sm text-text-secondary">
                    来自 {selectedCount} 个文件 · 约 {markdown.length.toLocaleString()} 字符。
                    确认无误后写入「个人知识库」。
                  </p>
                </div>
                {result && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 font-mono text-caption',
                      result.action === 'skipped'
                        ? 'border-border bg-bg-tertiary text-text-secondary'
                        : 'border-success-200 bg-success-50 text-success-700',
                    )}
                  >
                    <Check className="h-3 w-3" />
                    {result.action === 'created' ? '已沉淀' : result.action === 'merged' ? '时间线并入' : '已跳过'}
                  </span>
                )}
              </div>

              <div className="max-h-[420px] overflow-auto rounded-md border border-border bg-bg-tertiary p-4">
                {distilling ? (
                  <div className="flex items-center gap-2 text-body-sm text-text-muted">
                    <Loader2 className="h-4 w-4 animate-spin" /> 正在蒸馏…
                  </div>
                ) : markdown ? (
                  <pre className="whitespace-pre-wrap break-words font-mono text-code text-text">
                    {markdown}
                  </pre>
                ) : (
                  <div className="text-body-sm text-text-muted">暂无蒸馏内容。</div>
                )}
              </div>
            </div>

            {result && (
              <div className="frost-panel flex items-start gap-3 border-melt-300/50 bg-melt-50/50 p-4">
                <Database className="mt-0.5 h-5 w-5 shrink-0 text-melt-600" />
                <div className="min-w-0 flex-1 text-body-sm text-text">
                  <div className="font-medium">
                    {result.action === 'created' && '已沉淀进「个人知识库」'}
                    {result.action === 'merged' && '已按时间线并入既有条目（历史过程保留）'}
                    {result.action === 'skipped' && '判定为重复，已跳过入库'}
                  </div>
                  <div className="mt-1 space-y-0.5 text-caption text-text-secondary">
                    <div className="truncate">文档：{result.title}</div>
                    <div className="font-mono tabular-nums">
                      字符数：{result.charCount.toLocaleString()} · 知识库 ID：{result.kbId}
                      {result.docId ? ` · 文档 ID：${result.docId}` : ''}
                      {typeof result.similarity === 'number' ? ` · 相似度 ${result.similarity.toFixed(2)}` : ''}
                    </div>
                    {result.meta && (
                      <div className="mt-1.5 grid gap-1 rounded-md border border-border bg-bg-tertiary/60 p-2 font-mono text-[11px]">
                        <div>
                          溯源：{result.meta.provenance.sourceCount} 个源文件 ·{' '}
                          {result.meta.provenance.sources.map((s) => `${s.name}×${s.count}`).join('、')}
                        </div>
                        <div>
                          置信度：{result.meta.confidence.score.toFixed(2)}（未证实标记{' '}
                          {result.meta.confidence.factors.unverifiedMarkers} · 覆盖{' '}
                          {(result.meta.confidence.factors.coverage * 100).toFixed(0)}%）
                        </div>
                        <div>
                          时效：{result.meta.freshness.score.toFixed(2)}（源最新{' '}
                          {result.meta.freshness.sourceLatest ?? '未知'}
                          {result.meta.freshness.ageDays !== null ? ` · ${result.meta.freshness.ageDays} 天前` : ''}）
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => navigate(ROUTES.KB_LIST)}
                    >
                      查看知识库列表
                    </Button>
                    <Button size="sm" variant="ghost" onClick={handleReset}>
                      再扫一批
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setStep(2)}
                disabled={importing}
              >
                上一步 · 文件
              </Button>
              <Button
                size="md"
                leadingIcon={<Database className="h-4 w-4" />}
                onClick={handleImport}
                isLoading={importing}
                disabled={!!result || !markdown.trim()}
              >
                沉淀进个人知识库
              </Button>
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}

PersonalDistillPage.displayName = 'PersonalDistillPage';

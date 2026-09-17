// src/renderer/pages/kb-manage/PersonalDistillPage.tsx
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Sparkles, ScanLine, FileText, Check, Loader2, ArrowRight, Database, AlertCircle,
} from 'lucide-react';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { Button } from '@/components/ui/Button/Button';
import { notifyError, notifySuccess } from '@/utils/notify';
import { personalDistillApi, type DistillSourceFile, type DistillImportResult } from '@/api/personalDistill';
import { ROUTES } from '@/constants/routes';

const ALL_SOURCES = ['.workbuddy', '.trae', '.openclaw'];

type Step = 1 | 2 | 3;
const STEP_LABELS: Record<Step, string> = {
  1: '选择来源',
  2: '预览文件',
  3: '蒸馏并沉淀',
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function PersonalDistillPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>(1);
  const [sources, setSources] = useState<string[]>(ALL_SOURCES);
  const [sourceStatus, setSourceStatus] = useState<{ name: string; exists: boolean }[]>([]);
  const [files, setFiles] = useState<DistillSourceFile[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [markdown, setMarkdown] = useState<string>('');
  const [result, setResult] = useState<DistillImportResult | null>(null);

  const [scanning, setScanning] = useState(false);
  const [distilling, setDistilling] = useState(false);
  const [importing, setImporting] = useState(false);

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
    setScanning(true);
    try {
      const data = await personalDistillApi.scan(sources);
      setSourceStatus(data.sources.map((s) => ({ name: s.name, exists: s.exists })));
      setFiles(data.files);
      setSelected(new Set(data.files.map((f) => f.absPath)));
      setStep(2);
      if (data.files.length === 0) {
        notifyError({ message: '所选来源中未找到 .md 记忆/偏好文件（已排除密钥与 node_modules）' });
      }
    } catch (err) {
      notifyError(err, '扫描来源失败');
    } finally {
      setScanning(false);
    }
  };

  const handleDistill = async () => {
    setDistilling(true);
    try {
      const chosen = files.filter((f) => selected.has(f.absPath)).map((f) => f.absPath);
      const data = await personalDistillApi.distill({ files: chosen });
      setMarkdown(data.markdown);
      setStep(3);
    } catch (err) {
      notifyError(err, '蒸馏失败');
    } finally {
      setDistilling(false);
    }
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      const chosen = files.filter((f) => selected.has(f.absPath)).map((f) => f.absPath);
      const data = await personalDistillApi.importToKb({ markdown, files: chosen });
      setResult(data);
      notifySuccess('已沉淀进「个人知识库」');
    } catch (err) {
      notifyError(err, '沉淀失败');
    } finally {
      setImporting(false);
    }
  };

  const selectedCount = files.filter((f) => selected.has(f.absPath)).length;

  return (
    <MainLayout
      header={
        <div className="flex items-center gap-3">
          <Sparkles className="h-5 w-5 text-primary" />
          <span className="text-body font-medium text-text-primary">个人经验蒸馏</span>
        </div>
      }
      aside={undefined}
      statusbar={<span>扫描 AI 工具记忆/偏好 → 结构化蒸馏 → 沉淀进个人知识库</span>}
    >
      <div className="mx-auto flex min-h-0 max-w-[860px] flex-1 flex-col overflow-y-auto px-8 py-8">
        {/* 步骤指示 */}
        <div className="mb-8 flex items-center gap-2">
          {(Object.keys(STEP_LABELS) as unknown as Step[]).map((s, i) => {
            const n = Number(s) as Step;
            const active = n === step;
            const done = n < step;
            return (
              <div key={n} className="flex items-center gap-2">
                <span
                  className={
                    'flex h-7 w-7 items-center justify-center rounded-full text-caption font-medium ' +
                    (active ? 'bg-primary text-white' : done ? 'bg-primary/20 text-primary' : 'bg-surface text-text-tertiary')
                  }
                >
                  {done ? <Check className="h-4 w-4" /> : n}
                </span>
                <span className={active ? 'text-body-sm text-text-primary' : 'text-body-sm text-text-tertiary'}>
                  {STEP_LABELS[n]}
                </span>
                {i < 2 && <ArrowRight className="h-4 w-4 text-text-tertiary" />}
              </div>
            );
          })}
        </div>

        {/* 步骤 1：选择来源 */}
        {step === 1 && (
          <section className="space-y-4 rounded-lg border border-border bg-surface p-6">
            <h2 className="text-h4 font-semibold text-text-primary">选择要扫描的来源</h2>
            <p className="text-caption text-text-tertiary">
              仅读取只读白名单中的 .md 记忆/偏好文件，自动排除 .env、密钥与 node_modules。
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {ALL_SOURCES.map((s) => {
                const st = sourceStatus.find((x) => x.name === s);
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => toggleSource(s)}
                    className={
                      'rounded-md border px-3 py-3 text-left text-body-sm transition-colors ' +
                      (sources.includes(s)
                        ? 'border-primary bg-primary/10 text-text-primary'
                        : 'border-border bg-surface text-text-secondary hover:border-primary/50')
                    }
                  >
                    <div className="font-medium">{s}</div>
                    <div className="mt-1 text-caption text-text-tertiary">
                      {st ? (st.exists ? '已检测到' : '未找到') : '待扫描'}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex justify-end">
              <Button size="sm" onClick={handleScan} isLoading={scanning} disabled={sources.length === 0}>
                <ScanLine className="mr-1 h-4 w-4" /> 扫描来源
              </Button>
            </div>
          </section>
        )}

        {/* 步骤 2：预览文件 */}
        {step === 2 && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-h4 font-semibold text-text-primary">
                候选文件（{selectedCount}/{files.length} 已选）
              </h2>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setSelected(new Set(files.map((f) => f.absPath)))}>
                  全选
                </Button>
                <Button size="sm" variant="outline" onClick={() => setSelected(new Set())}>
                  清空
                </Button>
              </div>
            </div>
            {files.length === 0 ? (
              <div className="flex items-center gap-2 rounded-md border border-border bg-surface p-4 text-body-sm text-text-tertiary">
                <AlertCircle className="h-4 w-4" /> 未找到可蒸馏的 .md 文件，请返回上一步调整来源。
              </div>
            ) : (
              <div className="space-y-2">
                {files.map((f) => (
                  <label
                    key={f.absPath}
                    className="flex cursor-pointer gap-3 rounded-md border border-border bg-surface p-3 hover:border-primary/40"
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(f.absPath)}
                      onChange={() => toggleFile(f.absPath)}
                      className="mt-1 h-4 w-4 accent-[var(--color-primary)]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-body-sm text-text-primary">
                        <FileText className="h-4 w-4 text-text-tertiary" />
                        <span className="truncate font-medium">{f.title}</span>
                        <span className="text-caption text-text-tertiary">{formatBytes(f.sizeBytes)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-caption text-text-tertiary">
                        {f.source} / {f.relPath}
                      </div>
                      {f.preview && (
                        <div className="mt-1 line-clamp-2 text-caption text-text-tertiary">{f.preview}</div>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            )}
            <div className="flex justify-between">
              <Button size="sm" variant="ghost" onClick={() => setStep(1)} disabled={distilling}>
                上一步
              </Button>
              <Button size="sm" onClick={handleDistill} isLoading={distilling} disabled={selectedCount === 0}>
                <Sparkles className="mr-1 h-4 w-4" /> 开始蒸馏
              </Button>
            </div>
          </section>
        )}

        {/* 步骤 3：蒸馏并沉淀 */}
        {step === 3 && (
          <section className="space-y-4">
            <h2 className="text-h4 font-semibold text-text-primary">蒸馏预览</h2>
            <div className="max-h-[420px] overflow-auto rounded-md border border-border bg-surface p-4">
              {distilling ? (
                <div className="flex items-center gap-2 text-body-sm text-text-tertiary">
                  <Loader2 className="h-4 w-4 animate-spin" /> 正在蒸馏…
                </div>
              ) : (
                <pre className="whitespace-pre-wrap break-words text-code text-text-primary">{markdown}</pre>
              )}
            </div>

            {result && (
              <div className="flex items-start gap-3 rounded-md border border-primary/40 bg-primary/5 p-4">
                <Database className="mt-0.5 h-5 w-5 text-primary" />
                <div className="text-body-sm text-text-primary">
                  <div className="font-medium">已沉淀进「个人知识库」</div>
                  <div className="mt-1 text-caption text-text-tertiary">
                    文档：{result.title} · 字符数：{result.charCount} · 知识库 ID：{result.kbId}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    onClick={() => navigate(ROUTES.KB_LIST)}
                  >
                    查看知识库列表
                  </Button>
                </div>
              </div>
            )}

            <div className="flex justify-between">
              <Button size="sm" variant="ghost" onClick={() => setStep(2)} disabled={importing}>
                上一步
              </Button>
              <Button size="sm" onClick={handleImport} isLoading={importing} disabled={!!result}>
                <Database className="mr-1 h-4 w-4" /> 沉淀进个人知识库
              </Button>
            </div>
          </section>
        )}
      </div>
    </MainLayout>
  );
}

PersonalDistillPage.displayName = 'PersonalDistillPage';

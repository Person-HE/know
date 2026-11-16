import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, FileDiff, Clock3, ArrowRight, GitCompareArrows } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/app/layout/AppShell';
import {
  Button, EmptyState, Badge, Spinner, Tabs, Input,
  PageHeader, Panel, ListLayout, StatusPill, Toolbar, FormLayout,
} from '@/ui';
import { useKbStore } from '@/shared/stores';
import { draftApi } from '@/shared/api';
import { draftKeys } from '@/shared/api/queryKeys';
import { ROUTES } from '@/shared/constants/routes';
import { cn } from '@/shared/utils/cn';
import type { AIDraft } from '@/shared/types';

const STATUS_LABELS: Record<string, string> = {
  pending: '待确认',
  confirmed: '已确认',
  confirmed_sidecar: '已确认（旁存）',
  rejected: '已拒绝',
};

const STATUS_TONE: Record<string, 'idle' | 'running' | 'done' | 'error' | 'neutral'> = {
  pending: 'running',
  confirmed: 'done',
  confirmed_sidecar: 'done',
  rejected: 'error',
};

/** 人类可读标题：优先真实改写指令，其次原文档名，最后才退到技术路径。 */
function draftTitle(d: AIDraft): string {
  const instruction = (d.instruction ?? '').trim();
  if (instruction) return instruction.length > 56 ? `${instruction.slice(0, 56)}…` : instruction;
  const original = (d.originalPath ?? '').split(/[\\/]/).pop();
  if (original) return `改写 · ${original}`;
  return (d.draftPath ?? '').split(/[\\/]/).pop() || d.id;
}

function formatTime(s?: string | null): string {
  if (!s) return '—';
  const t = new Date(s);
  return Number.isNaN(t.getTime()) ? '—' : t.toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

export function DraftListPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentKbId } = useKbStore();
  const [keyword, setKeyword] = useState('');
  const [debounced, setDebounced] = useState('');
  const [tab, setTab] = useState(searchParams.get('status') ?? 'pending');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    const t = setTimeout(() => setDebounced(keyword), 250);
    return () => clearTimeout(t);
  }, [keyword]);

  useEffect(() => {
    setSearchParams({ status: tab }, { replace: true });
  }, [tab, setSearchParams]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: draftKeys.list({ status: tab, kbId: currentKbId }),
    queryFn: () => draftApi.list({ status: tab, kbId: currentKbId ?? undefined, pageSize: 50 }),
    refetchInterval: 5000,
  });

  const items = useMemo(
    () =>
      (data?.items ?? []).filter((d) =>
        !debounced
          ? true
          : `${d.instruction ?? ''} ${d.draftPath ?? ''} ${d.originalPath ?? ''}`
              .toLowerCase()
              .includes(debounced.toLowerCase()),
      ),
    [data, debounced],
  );

  const bulk = useMutation({
    mutationFn: async (ids: string[]) => {
      await Promise.all(ids.map((id) => draftApi.reject(id)));
      return ids.length;
    },
    onSuccess: (n) => {
      toast.success(`已驳回 ${n} 条草稿`);
      setSelected(new Set());
      queryClient.invalidateQueries({ queryKey: draftKeys.all });
      void refetch();
    },
    onError: (e: Error) => toast.error(e.message || '批量驳回失败'),
  });

  const pendingIds = items.filter((d) => d.status === 'pending').map((d) => d.id);

  return (
    <AppShell
      header={
        <Button size="sm" variant="ghost" onClick={() => void refetch()}>
          <RefreshCw className="mr-1 h-3.5 w-3.5" />
          刷新
        </Button>
      }
    >
      <ListLayout
        maxWidth="1280px"
        header={
          <PageHeader
            eyebrow="改写审阅"
            title="草稿"
            description="AI 改写会先生成草稿，确认后才会写回原文；每条草稿都能看到改写要求与差异。"
            metrics={[
              { label: '当前视图', value: STATUS_LABELS[tab] ?? tab },
              { label: '草稿数', value: items.length },
              { label: '已勾选', value: selected.size },
            ]}
          />
        }
        toolbar={
          <Toolbar
            left={
              <>
                <Tabs
                  tabs={[
                    { id: 'pending', label: '待确认' },
                    { id: 'confirmed', label: '已确认' },
                    { id: 'rejected', label: '已拒绝' },
                  ]}
                  value={tab}
                  onChange={(v) => { setTab(v); setSelected(new Set()); }}
                  className="border-b-0"
                />
                <Input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="过滤草稿…"
                  wrapperClassName="h-9 w-56"
                  className="text-body-sm"
                />
              </>
            }
            right={
              <>
                {pendingIds.length > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      setSelected((s) =>
                        s.size === pendingIds.length ? new Set() : new Set(pendingIds),
                      )
                    }
                  >
                    全选
                  </Button>
                )}
                {selected.size > 0 && (
                  <Button
                    size="sm"
                    variant="danger"
                    isLoading={bulk.isPending}
                    onClick={() => bulk.mutate([...selected])}
                  >
                    批量驳回（{selected.size}）
                  </Button>
                )}
              </>
            }
          />
        }
        listClassName="p-4"
        list={
          isLoading ? (
            <div className="flex h-40 items-center justify-center"><Spinner /></div>
          ) : isError ? (
            <EmptyState
              title="草稿列表加载失败"
              description="与本地后端通信异常，可重试。"
              action={<Button size="sm" variant="secondary" onClick={() => void refetch()}>重试</Button>}
            />
          ) : items.length === 0 ? (
            <EmptyState
              eyebrow="改写审阅"
              icon={<FileDiff />}
              title="这里还没有草稿"
              description="在工作台对文档发起 AI 改写后，生成的草稿会出现在这里等待确认。"
              steps={[
                { label: '打开工作台并选中一篇文档', hint: '支持 Markdown / PDF / Docx 导入的内容' },
                { label: '发起一次改写', hint: '写明希望补充或调整的章节' },
                { label: '回到这里审阅差异', hint: '确认覆盖前原文不会被改动' },
              ]}
            />
          ) : (
            /* e2e 依赖：main 内的 <li><button>，文本内容含「目标：」或 .md，
               且保留 d.draftPath（含本次创建的真实草稿 ID）用于精确匹配 */
            <ul className="flex flex-col gap-2.5">
              {items.map((d) => (
                <li key={d.id} className="flex items-start gap-2">
                  {d.status === 'pending' && (
                    <input
                      type="checkbox"
                      className="mt-5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
                      checked={selected.has(d.id)}
                      onChange={(e) =>
                        setSelected((s) => {
                          const next = new Set(s);
                          if (e.target.checked) next.add(d.id); else next.delete(d.id);
                          return next;
                        })
                      }
                      aria-label={`勾选草稿 ${d.id}`}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => navigate(ROUTES.DRAFT_DETAIL.replace(':draftId', d.id))}
                    className="hover-lift paper-card group flex w-full items-start gap-3 rounded-xl px-4 py-3.5 text-left"
                  >
                    <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-700">
                      <FileDiff className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-body font-medium leading-snug text-text">
                        {draftTitle(d)}
                      </span>
                      <span className="mt-1 block text-caption text-text-tertiary">
                        目标：{d.originalPath || d.targetDocId}
                      </span>
                      <span className="mt-2 flex flex-wrap items-center gap-2 text-caption text-text-muted">
                        <span className="inline-flex items-center gap-1">
                          <Clock3 className="h-3 w-3" /> {formatTime(d.createdAt)}
                        </span>
                        <span className="font-mono text-[11px]">{d.draftPath || d.id}</span>
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-2">
                      <StatusPill tone={STATUS_TONE[d.status] ?? 'neutral'}>
                        {STATUS_LABELS[d.status] ?? d.status}
                      </StatusPill>
                      <ArrowRight className="h-4 w-4 text-text-muted transition-transform duration-fast group-hover:translate-x-0.5 group-hover:text-primary" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      />
    </AppShell>
  );
}

export function DraftDiffPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const draftId = window.location.hash.split('/').pop()?.split('?')[0] ?? '';
  const id = draftId || searchParams.get('draftId') || '';

  const { data: draft, isLoading } = useQuery({
    queryKey: draftKeys.detail(id),
    queryFn: () => draftApi.get(id),
    enabled: !!id,
  });

  const { data: diff } = useQuery({
    queryKey: [...draftKeys.detail(id), 'diff'],
    queryFn: () => draftApi.getDiff(id),
    enabled: !!id,
  });

  return (
    <AppShell
      header={
        <Button size="sm" variant="secondary" onClick={() => navigate(ROUTES.DRAFTS)}>
          返回列表
        </Button>
      }
    >
      <FormLayout
        maxWidth="1100px"
        header={
          <PageHeader
            eyebrow="改写审阅"
            title="融前 / 融后对照"
            description={draft?.draftPath ?? '逐行查看 AI 改写与原文的差异，确认后才会写回。'}
            metrics={[
              { label: '状态', value: draft ? (STATUS_LABELS[draft.status] ?? draft.status) : '—' },
              { label: '差异块', value: diff?.hunks?.length ?? 0 },
            ]}
          />
        }
        form={
          isLoading ? (
            <Panel title="正在读取草稿"><div className="flex h-32 items-center justify-center"><Spinner /></div></Panel>
          ) : !draft ? (
            <Panel><EmptyState title="草稿不存在" description="可能已被确认、拒绝或删除" /></Panel>
          ) : (
            <>
              <Panel
                eyebrow="改写要求"
                title="本次要做什么"
                accent
              >
                <div className="flex flex-col gap-3">
                  <p className="text-body leading-relaxed text-text">{draft.instruction || '（未填写改写要求）'}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={draft.status === 'pending' ? 'warning' : 'neutral'}>
                      {STATUS_LABELS[draft.status] ?? draft.status}
                    </Badge>
                    <span className="text-caption text-text-tertiary">
                      目标：{draft.originalPath || draft.targetDocId}
                    </span>
                  </div>
                </div>
              </Panel>

              <Panel
                eyebrow="逐行差异"
                title="融前 / 融后对照"
                toolbar={<GitCompareArrows className="h-4 w-4 text-text-tertiary" />}
                flush
              >
                <div className="font-mono text-code leading-relaxed">
                  {(diff?.hunks ?? []).flatMap((h) =>
                    h.lines.map((line, i) => (
                      <div
                        key={`${h.oldStart}-${i}`}
                        className={cn(
                          'flex whitespace-pre-wrap px-3 py-0.5',
                          line.type === 'add' && 'bg-success-50 text-success-800',
                          line.type === 'remove' && 'bg-error-50 text-error-700',
                          line.type !== 'add' && line.type !== 'remove' && 'text-text-secondary',
                        )}
                      >
                        <span className="mr-3 w-4 shrink-0 select-none opacity-60">
                          {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                        </span>
                        <span className="min-w-0 flex-1">{line.content}</span>
                      </div>
                    )),
                  )}
                  {(!diff?.hunks || diff.hunks.length === 0) && (
                    <p className="px-3 py-4 text-body-sm text-text-tertiary">无差异内容</p>
                  )}
                </div>
              </Panel>
            </>
          )
        }
        aside={
          <Panel eyebrow="操作说明" title="确认前请留意" elevated>
            <p className="text-body-sm leading-relaxed text-text-secondary">
              确认覆盖会把草稿写回原文档并重建向量索引；拒绝只丢弃草稿，原文不变。
            </p>
          </Panel>
        }
        actions={
          draft?.status === 'pending' && (
            <>
              <Button
                variant="danger"
                onClick={() => {
                  void draftApi.reject(draft.id).then(() => navigate(ROUTES.DRAFTS));
                }}
              >
                拒绝
              </Button>
              <Button
                onClick={() => {
                  void draftApi.confirm(draft.id).then(() => navigate(ROUTES.DRAFTS));
                }}
              >
                确认覆盖
              </Button>
            </>
          )
        }
      />
    </AppShell>
  );
}

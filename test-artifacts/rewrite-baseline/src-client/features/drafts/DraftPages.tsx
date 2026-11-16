import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, FileDiff } from 'lucide-react';
import { AppShell } from '@/app/layout/AppShell';
import { Button, EmptyState, Badge, Spinner, Tabs } from '@/ui';
import { useKbStore } from '@/shared/stores';
import { draftApi } from '@/shared/api';
import { draftKeys } from '@/shared/api/queryKeys';
import { ROUTES } from '@/shared/constants/routes';
import { cn } from '@/shared/utils/cn';

const STATUS_LABELS: Record<string, string> = {
  pending: '待确认',
  confirmed: '已确认',
  rejected: '已拒绝',
};

export function DraftListPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentKbId } = useKbStore();
  const [keyword, setKeyword] = useState('');
  const [debounced, setDebounced] = useState('');
  const [tab, setTab] = useState(searchParams.get('status') ?? 'pending');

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

  const items = (data?.items ?? []).filter((d) =>
    !debounced ? true : (d.draftPath ?? '').toLowerCase().includes(debounced.toLowerCase())
  );

  return (
    <AppShell
      header={
        <Button size="sm" variant="ghost" onClick={() => void refetch()}>
          <RefreshCw className="mr-1 h-3.5 w-3.5" />
          刷新
        </Button>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-border px-4">
          <Tabs
            tabs={[
              { id: 'pending', label: '待确认' },
              { id: 'confirmed', label: '已确认' },
              { id: 'rejected', label: '已拒绝' },
            ]}
            value={tab}
            onChange={setTab}
            className="flex-1 border-b-0"
          />
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="过滤草稿…"
            className="my-2 h-8 w-48 rounded-md border border-border bg-bg px-2 text-body-sm outline-none focus:border-melt-400"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {isLoading ? (
            <div className="flex h-32 items-center justify-center">
              <Spinner />
            </div>
          ) : isError ? (
            <EmptyState
              title="草稿列表加载失败"
              action={
                <Button size="sm" variant="secondary" onClick={() => void refetch()}>
                  重试
                </Button>
              }
            />
          ) : items.length === 0 ? (
            <EmptyState
              title="暂无半融样品"
              description="AI 改写产生的草稿会出现在这里，确认后才会覆盖原文"
            />
          ) : (
            <ul className="space-y-2">
              {items.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => navigate(ROUTES.DRAFT_DETAIL.replace(':draftId', d.id))}
                    className="flex w-full items-center gap-3 rounded-md border border-border bg-surface px-3 py-3 text-left transition-colors hover:border-melt-300 hover:bg-surface-hover"
                  >
                    <FileDiff className="h-4 w-4 shrink-0 text-melt-600" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-body-sm text-text">
                        {d.draftPath || d.id}
                      </div>
                      <div className="text-caption text-text-tertiary">
                        目标：{d.targetDocId}
                      </div>
                    </div>
                    <Badge
                      tone={
                        d.status === 'pending' ? 'warning' : d.status === 'confirmed' ? 'success' : 'error'
                      }
                    >
                      {STATUS_LABELS[d.status] ?? d.status}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </AppShell>
  );
}

export function DraftDiffPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // route param via path — use location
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
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
        {isLoading ? (
          <div className="flex h-32 items-center justify-center">
            <Spinner />
          </div>
        ) : !draft ? (
          <EmptyState title="草稿不存在" description="可能已被确认或删除" />
        ) : (
          <>
            <div className="mb-4 flex items-center gap-3">
              <h1 className="text-h3 text-text">融前 / 融后对照</h1>
              <Badge tone={draft.status === 'pending' ? 'warning' : 'neutral'}>{draft.status}</Badge>
            </div>
            <p className="mb-4 text-body-sm text-text-secondary">{draft.draftPath}</p>
            <div className="flex-1 rounded-md border border-border bg-surface p-4 font-mono text-code">
              {(diff?.hunks ?? []).flatMap((h) =>
                h.lines.map((line, i) => (
                  <div
                    key={`${h.oldStart}-${i}`}
                    className={cn(
                      'whitespace-pre-wrap',
                      line.type === 'add' && 'bg-success-50 text-success-800',
                      line.type === 'remove' && 'bg-error-50 text-error-700'
                    )}
                  >
                    {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                    {line.content}
                  </div>
                ))
              )}
              {(!diff?.hunks || diff.hunks.length === 0) && (
                <p className="text-text-tertiary">无差异内容</p>
              )}
            </div>
            {draft.status === 'pending' && (
              <div className="mt-4 flex justify-end gap-2">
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
              </div>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}

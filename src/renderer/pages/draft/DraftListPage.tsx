import { useState, useEffect, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ROUTES } from '@/constants/routes';
import { useKbStore } from '@/stores';
import { draftApi } from '@/api/draft';
import { draftKeys } from '@/api/queryKeys';
import type { AIDraft } from '@/types';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { FileDiff, RefreshCw, Search, AlertCircle } from 'lucide-react';
import { cn } from '@/utils/cn';

type DraftStatus = 'pending' | 'confirmed' | 'rejected';

const STATUS_LABELS: Record<DraftStatus, string> = {
  pending: '待确认',
  confirmed: '已确认',
  rejected: '已拒绝',
};

const STATUS_BADGE_COLORS: Record<DraftStatus, string> = {
  pending: 'bg-warning-100 text-warning-700',
  confirmed: 'bg-success-100 text-success-700',
  rejected: 'bg-error-100 text-error-700',
};

export function DraftListPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentKbId, currentKbName } = useKbStore();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');

  // 默认 status
  const initialStatus = (searchParams.get('status') as DraftStatus) ?? 'pending';
  const [activeTab, setActiveTab] = useState<DraftStatus>(initialStatus);

  // 防抖搜索
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKeyword(keyword), 250);
    return () => clearTimeout(timer);
  }, [keyword]);

  // 同步 URL
  useEffect(() => {
    setSearchParams({ status: activeTab }, { replace: true });
  }, [activeTab, setSearchParams]);

  // 查询草稿列表
  const {
    data: draftList,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: draftKeys.list({ status: activeTab, kbId: String(currentKbId) }),
    queryFn: async () => {
      if (!currentKbId) return { items: [], total: 0 };
      return await draftApi.list({
        status: activeTab,
        kbId: String(currentKbId),
        pageSize: 50,
      });
    },
    enabled: !!currentKbId,
  });

  // 筛选
  const filteredDrafts = (draftList?.items ?? [])
    .filter((d) =>
      d.targetDocId.includes(debouncedKeyword) ||
      d.instruction.includes(debouncedKeyword) ||
      d.originalPath.includes(debouncedKeyword)
    )
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const handleNavigateToDraft = useCallback((draftId: string) => {
    // 必须先替换路由参数再拼接，否则会把字面 :draftId 带进 URL 导致 404（缺陷 P0-2）
    navigate(ROUTES.DRAFT_DETAIL.replace(':draftId', draftId));
  }, [navigate]);

  const handleReject = useCallback(async (draftId: string) => {
    await draftApi.reject(draftId);
    queryClient.invalidateQueries({ queryKey: draftKeys.list({ status: activeTab }) });
  }, [activeTab, queryClient]);

  if (!currentKbId) {
    return (
      <MainLayout
        header={
          <div className="flex items-center gap-4">
            <span className="text-body font-medium text-text-primary">草稿确认</span>
          </div>
        }
      >
        <EmptyState
          icon={<FileDiff size={32} className="text-text-tertiary" />}
          title="请选择知识库"
          description="返回知识库管理页面选择一个知识库"
          action={
            <Button onClick={() => navigate(ROUTES.KB_LIST)}>
              前往知识库管理
            </Button>
          }
        />
      </MainLayout>
    );
  }

  return (
    <MainLayout
      header={
        <div className="flex items-center gap-4">
          <span className="text-body font-medium text-text-primary">草稿确认</span>
          <span className="text-caption text-text-tertiary">{currentKbName}</span>
        </div>
      }
      aside={undefined}
      statusbar={
        <span className="flex items-center gap-4">
          <span>{currentKbName}</span>
          <span>草稿 {draftList?.total ?? 0} 条</span>
        </span>
      }
    >
      <div className="flex h-full flex-col overflow-hidden">
        {/* 顶部筛选栏 */}
        <div className="shrink-0 border-b border-border bg-surface px-6 py-3">
          <div className="flex items-center gap-4">
            {/* 状态 Tabs */}
            <div className="flex gap-1 rounded-lg bg-bg-secondary p-1">
              {(['pending', 'confirmed', 'rejected'] as const).map((tab) => (
                <button
                  key={tab}
                  className={cn(
                    'rounded px-3 py-1.5 text-body-sm font-medium transition-colors',
                    activeTab === tab
                      ? 'bg-surface shadow-sm text-text-primary'
                      : 'text-text-tertiary hover:text-text-primary'
                  )}
                  onClick={() => setActiveTab(tab)}
                >
                  {STATUS_LABELS[tab]}
                  {tab === 'pending' && draftList?.total != null && draftList.total > 0 && (
                    <span className={cn(
                      'ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-caption font-bold',
                      STATUS_BADGE_COLORS[tab]
                    )}>
                      {draftList.total}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {/* 搜索框 */}
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索草稿…"
                className="h-9 w-full rounded-md border border-border bg-bg pl-9 pr-3 text-body-sm text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            {/* 刷新 */}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => refetch()}
              disabled={isLoading}
              leadingIcon={<RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />}
            >
              刷新
            </Button>
          </div>
        </div>

        {/* 草稿列表 */}
        <div className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex h-full items-center justify-center">
              <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
              </svg>
            </div>
          ) : isError ? (
            <EmptyState
              icon={<AlertCircle size={32} className="text-error" />}
              title="加载失败"
              description="草稿列表加载失败，请检查网络连接或刷新重试"
              action={
                <Button onClick={() => refetch()}>
                  <RefreshCw size={14} className="shrink-0" />
                  重试
                </Button>
              }
            />
          ) : filteredDrafts.length === 0 ? (
            <EmptyState
              icon={<FileDiff size={32} className="text-text-tertiary" />}
              // 区分「真的没有草稿」与「搜索无命中」（缺陷 #22）
              title={
                debouncedKeyword
                  ? '未找到匹配的草稿'
                  : activeTab === 'pending'
                    ? '暂无待确认草稿'
                    : `暂无${STATUS_LABELS[activeTab]}草稿`
              }
              description={
                debouncedKeyword
                  ? `没有匹配「${debouncedKeyword}」的草稿，换个关键字试试`
                  : activeTab === 'pending'
                    ? 'AI 分析文档后，修改建议将在此显示'
                    : '没有符合条件的草稿记录'
              }
            />
          ) : (
            <div className="space-y-3">
              {filteredDrafts.map((draft) => (
                <DraftListItem
                  key={draft.id}
                  draft={draft}
                  onNavigate={() => handleNavigateToDraft(draft.id)}
                  onReject={handleReject}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </MainLayout>
  );
}

interface DraftListItemProps {
  draft: AIDraft;
  onNavigate: () => void;
  onReject: (draftId: string) => Promise<void>;
}

function DraftListItem({ draft, onNavigate, onReject }: DraftListItemProps) {
  const statusColors: Record<string, string> = {
    pending: 'bg-warning-100 text-warning-700',
    confirmed: 'bg-success-100 text-success-700',
    rejected: 'bg-error-100 text-error-700',
    confirmed_sidecar: 'bg-info-100 text-info-700',
  };

  const timeAgo = (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return `${mins} 分钟前`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} 小时前`;
    const days = Math.floor(hrs / 24);
    return `${days} 天前`;
  };

  return (
    <div className="rounded-lg border border-border bg-surface p-4 transition-shadow hover:shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-body font-medium text-text-primary">
              {draft.originalPath.split('/').pop() ?? draft.targetDocId}
            </span>
            <span className={cn(
              'shrink-0 rounded-full px-2 py-0.5 text-caption font-medium',
              statusColors[draft.status] ?? 'bg-neutral-100 text-neutral-700'
            )}>
              {draft.status === 'pending' ? '待确认' :
               draft.status === 'confirmed' ? '已确认' :
               draft.status === 'rejected' ? '已拒绝' : '侧栏已确认'}
            </span>
          </div>
          <p className="mt-1 truncate text-body-sm text-text-secondary">
            {draft.instruction}
          </p>
          <div className="mt-2 flex items-center gap-4 text-caption text-text-tertiary">
            <span>来源：{draft.originalPath}</span>
            <span>格式：.{draft.draftFormat}</span>
            <span>{timeAgo(draft.createdAt)}</span>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {draft.status === 'pending' && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => onReject(draft.id)}
              >
                拒绝
              </Button>
              <Button
                size="sm"
                onClick={onNavigate}
              >
                查看差异
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

DraftListPage.displayName = 'DraftListPage';

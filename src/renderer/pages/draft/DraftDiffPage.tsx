import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ROUTES } from '@/constants/routes';
import { useKbStore } from '@/stores';
import { draftApi, type DiffDto } from '@/api/draft';
import { draftKeys } from '@/api/queryKeys';
import type { AIDraft } from '@/types';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { ReadonlyGuard } from '@/components/business/ReadonlyGuard/ReadonlyGuard';
import { ArrowLeft, FileDiff, RefreshCw, AlertCircle, DatabaseBackup } from 'lucide-react';
import { cn } from '@/utils/cn';
import { errorMessage } from '@/utils/errorMessage';

export function DraftDiffPage() {
  const { draftId } = useParams<{ draftId: string }>();
  const navigate = useNavigate();
  const { currentKbId, currentKbName } = useKbStore();
  const queryClient = useQueryClient();
  const [diffData, setDiffData] = useState<DiffDto | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // 查询草稿详情
  const {
    data: draft,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: draftKeys.detail(draftId!),
    queryFn: async () => {
      if (!draftId) return null;
      return await draftApi.get(draftId);
    },
    enabled: !!draftId,
  });

  // 查询差异内容
  const { data: diffContent } = useQuery({
    queryKey: ['draft', draftId, 'diff'],
    queryFn: async () => {
      if (!draftId) return null;
      // 后端返回结构化 DiffDto（hunks），此前按 string 处理导致 .split 崩溃
      return await draftApi.getDiff(draftId);
    },
    enabled: !!draftId && !!draft,
  });

  // Saga 确认覆盖
  const confirmMutation = useMutation({
    mutationFn: async () => {
      if (!draftId) throw new Error('缺少草稿 ID');
      return draftApi.confirm(draftId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: draftKeys.detail(draftId!) });
      queryClient.invalidateQueries({ queryKey: draftKeys.list({ status: 'pending' }) });
      navigate(ROUTES.DRAFTS);
    },
  });

  // Saga 拒绝
  const rejectMutation = useMutation({
    mutationFn: async () => {
      if (!draftId) throw new Error('缺少草稿 ID');
      return draftApi.reject(draftId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: draftKeys.detail(draftId!) });
      queryClient.invalidateQueries({ queryKey: draftKeys.list({ status: 'pending' }) });
      navigate(ROUTES.DRAFTS);
    },
  });

  // 加载差异文本
  useEffect(() => {
    if (diffContent != null) {
      setDiffData(diffContent);
    }
  }, [diffContent]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const res = await draftApi.getDiff(draftId!);
      setDiffData(res);
      await refetch();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleBack = () => {
    navigate(ROUTES.DRAFTS);
  };

  const handleConfirm = () => {
    confirmMutation.mutate();
  };

  const handleReject = () => {
    rejectMutation.mutate();
  };

  if (!currentKbId) {
    return (
      <MainLayout
        header={
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="sm" onClick={handleBack}>
              <ArrowLeft size={16} />
            </Button>
            <span className="text-body font-medium text-text-primary">草稿差异对比</span>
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
          <Button variant="ghost" size="sm" onClick={handleBack}>
            <ArrowLeft size={16} />
          </Button>
          <div className="flex items-center gap-2">
            <span className="text-body font-medium text-text-primary">草稿差异对比</span>
            {draft && (
              <span className="rounded bg-primary-100 px-2 py-0.5 text-caption text-primary">
                {draft.status === 'pending' ? '待确认' :
                 draft.status === 'confirmed' ? '已确认' : '已拒绝'}
              </span>
            )}
          </div>
          <span className="text-caption text-text-tertiary">{currentKbName}</span>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleRefresh}
              disabled={isRefreshing}
              leadingIcon={<RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />}
            >
              刷新
            </Button>
          </div>
        </div>
      }
      aside={
        draft ? (
          <div className="flex h-full flex-col overflow-hidden p-4">
            <div className="text-body font-medium text-text-primary">草稿信息</div>
            <div className="mt-4 space-y-3 text-caption">
              <div>
                <div className="text-text-tertiary">目标文档</div>
                <div className="mt-1 text-text-primary">{draft.targetDocId}</div>
              </div>
              <div>
                <div className="text-text-tertiary">原始路径</div>
                <div className="mt-1 text-text-primary">{draft.originalPath}</div>
              </div>
              <div>
                <div className="text-text-tertiary">草稿格式</div>
                <div className="mt-1 text-text-primary">.{draft.draftFormat}</div>
              </div>
              <div>
                <div className="text-text-tertiary">修改指令</div>
                <div className="mt-1 rounded bg-bg-secondary p-2 text-text-secondary">
                  {draft.instruction}
                </div>
              </div>
              <div className="flex items-center gap-2 rounded bg-warning-50 p-3 text-warning-700">
                <DatabaseBackup size={16} className="shrink-0" />
                <span className="text-caption">确认前将自动备份原文件</span>
              </div>
            </div>
          </div>
        ) : undefined
      }
      statusbar={
        <span className="flex items-center gap-4">
          <span>{currentKbName}</span>
          <span className="text-text-tertiary">草稿 ID: {draftId}</span>
        </span>
      }
    >
      <div className="flex h-full flex-col overflow-hidden">
        {isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
            </svg>
          </div>
        ) : error || !draft ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<AlertCircle size={32} className="text-error" />}
              title="草稿不存在"
              description={error ? errorMessage(String(error)) : '该草稿可能已被删除'}
              action={
                <Button onClick={handleBack}>
                  <ArrowLeft size={14} className="shrink-0" />
                  返回草稿列表
                </Button>
              }
            />
          </div>
        ) : (
          <>
            {/* Diff 视图 */}
            <div className="flex flex-1 overflow-hidden">
              {/* 原文（左侧） */}
              <div className="flex-1 overflow-auto border-r border-border p-4">
                <div className="mb-3 text-body-sm font-medium text-text-tertiary">原文</div>
                <pre className="font-mono text-caption text-text-secondary whitespace-pre-wrap break-words">
                  {diffData ? (
                    diffData.hunks.flatMap((h) => h.lines)
                      .filter((line) => line.type !== 'add')
                      .map((line, i) => (
                        <div key={i} className={cn(
                          'py-0.5',
                          line.type === 'remove' && 'bg-error-50 text-error',
                          line.type === 'context' && 'text-text-secondary'
                        )}>
                          {line.type === 'remove' ? '− ' : '  '}{line.content}
                        </div>
                      ))
                  ) : (
                    <div className="flex items-center justify-center py-12 text-text-tertiary">
                      差异内容加载中…
                    </div>
                  )}
                </pre>
              </div>

              {/* 草稿（右侧） */}
              <div className="flex-1 overflow-auto p-4">
                <div className="mb-3 text-body-sm font-medium text-text-tertiary">草稿</div>
                <pre className="font-mono text-caption text-text-secondary whitespace-pre-wrap break-words">
                  {diffData ? (
                    diffData.hunks.flatMap((h) => h.lines)
                      .filter((line) => line.type !== 'remove')
                      .map((line, i) => (
                        <div key={i} className={cn(
                          'py-0.5',
                          line.type === 'add' && 'bg-success-50 text-success',
                          line.type === 'context' && 'text-text-secondary'
                        )}>
                          {line.type === 'add' ? '+ ' : '  '}{line.content}
                        </div>
                      ))
                  ) : (
                    <div className="flex items-center justify-center py-12 text-text-tertiary">
                      差异内容加载中…
                    </div>
                  )}
                </pre>
              </div>
            </div>

            {/* 底部操作栏 */}
            <div className="shrink-0 border-t border-border bg-surface px-6 py-4">
              <div className="flex items-center justify-between">
                <div className="text-caption text-text-tertiary">
                  确认后将覆盖原文件，系统会自动创建备份
                </div>
                <div className="flex items-center gap-3">
                  <ReadonlyGuard disabled={draft.status !== 'pending'} reason="该草稿已处理">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleReject}
                      disabled={rejectMutation.isPending}
                    >
                      拒绝
                    </Button>
                  </ReadonlyGuard>
                  <ReadonlyGuard
                    disabled={false} // 草稿页是 kb-required，非 kb-writable
                    reason={draft.status !== 'pending' ? '该草稿已处理' : undefined}
                  >
                    <Button
                      variant="solid"
                      size="sm"
                      onClick={handleConfirm}
                      disabled={confirmMutation.isPending || draft.status !== 'pending'}
                      isLoading={confirmMutation.isPending}
                    >
                      确认覆盖
                    </Button>
                  </ReadonlyGuard>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </MainLayout>
  );
}

DraftDiffPage.displayName = 'DraftDiffPage';

import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Database, FileText, Lock, Settings, FolderOpen } from 'lucide-react';
import { toast } from 'sonner';
import { kbApi } from '@/api/kb';
import { kbKeys } from '@/api/queryKeys';
import { useKbStore } from '@/stores';
import { Spinner } from '@/components/ui/Spinner/Spinner';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { Button } from '@/components/ui/Button/Button';
import { Badge } from '@/components/ui/Badge/Badge';
import { formatBytes } from '@/utils/formatBytes';
import { formatDate } from '@/utils/formatDate';
import type { KnowledgeBase } from '@/types';

interface CreateKbModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string, description: string) => void;
  isSubmitting: boolean;
}

function CreateKbModal({ open, onClose, onSubmit, isSubmitting }: CreateKbModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('请输入知识库名称');
      return;
    }
    if (trimmed.length > 100) {
      setError('知识库名称不能超过 100 个字符');
      return;
    }
    onSubmit(trimmed, description.trim() || '');
  };

  return (
    <div className="fixed inset-0 z-modal flex items-center justify-center bg-black/40" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-lg bg-surface shadow-xl p-6 mx-4">
        <h2 className="text-lg font-semibold text-text-primary mb-4">新建知识库</h2>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-1">
              名称 <span className="text-error-500">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => { setName(e.target.value); setError(null); }}
              placeholder="输入知识库名称（1-100 字符）"
              autoFocus
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
            />
            {error && <p className="mt-1 text-xs text-error-500">{error}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-1">
              描述
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="可选，简要描述知识库用途"
              rows={3}
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 resize-none"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
          <Button size="sm" isLoading={isSubmitting} onClick={handleSubmit}>创建</Button>
        </div>
      </div>
    </div>
  );
}

interface DeleteKbDialogProps {
  kbName: string;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  isDeleting: boolean;
}

function DeleteKbDialog({ kbName, open, onClose, onConfirm, isDeleting }: DeleteKbDialogProps) {
  const [inputValue, setInputValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setInputValue('');
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const isMatch = inputValue.trim() === kbName;

  const handleConfirm = () => {
    if (!isMatch) {
      setError('请输入的知识库名称以确认删除');
      return;
    }
    onConfirm();
  };

  return (
    <div className="fixed inset-0 z-modal flex items-center justify-center bg-black/40" role="dialog" aria-modal="true">
      <div className="w-full max-w-sm rounded-lg bg-surface shadow-xl p-6 mx-4">
        <h2 className="text-base font-semibold text-text-primary mb-2">删除知识库</h2>
        <p className="text-sm text-text-secondary mb-4">
          此操作不可恢复。请输入 <strong className="text-text-primary">{kbName}</strong> 以确认删除。
        </p>
        <div className="space-y-3">
          <input
            type="text"
            value={inputValue}
            onChange={(e) => { setInputValue(e.target.value); setError(null); }}
            placeholder="输入知识库名称确认"
            autoFocus
            className="w-full rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-error-500 focus:outline-none focus:ring-2 focus:ring-error-500/20"
            onKeyDown={(e) => e.key === 'Enter' && handleConfirm()}
          />
          {error && <p className="text-xs text-error-500">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
          <Button variant="danger" size="sm" isLoading={isDeleting} disabled={!isMatch} onClick={handleConfirm}>确认删除</Button>
        </div>
      </div>
    </div>
  );
}

export default function KbListPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { currentKbId, setCurrentKb, setCurrentKbId } = useKbStore();
  const [showCreate, setShowCreate] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);
  const [keyword, setKeyword] = useState('');

  // 检查是否有 returnUrl 参数需要跳转
  useEffect(() => {
    const returnUrl = searchParams.get('returnUrl');
    if (returnUrl) {
      const decoded = decodeURIComponent(returnUrl);
      setSearchParams({}, { replace: true });
      navigate(decoded, { replace: true });
    }
  }, [searchParams, navigate, setSearchParams]);

  const { data: kbList, isLoading, isError, error } = useQuery({
    queryKey: kbKeys.list(),
    queryFn: kbApi.list,
  });

  const createMutation = useMutation({
    mutationFn: kbApi.create,
    onSuccess: (kb) => {
      toast.success('知识库创建成功');
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
      queryClient.invalidateQueries({ queryKey: kbKeys.detail(kb.id) });
      setCurrentKb(kb.id, kb.name, kb.isReadonly);
      setShowCreate(false);
      navigate(`/workspace`);
    },
    onError: (err: any) => {
      const msg = err?.message || '创建失败';
      toast.error(msg);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: kbApi.delete,
    onSuccess: (_data, deletedId) => {
      toast.success('知识库已删除');
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
      if (deletedId === currentKbId) {
        // 删掉的正是当前库：清空选中，否则会持续查询一个已不存在的库
        setCurrentKbId(null);
      } else if (currentKbId) {
        queryClient.invalidateQueries({ queryKey: kbKeys.detail(currentKbId) });
      }
      setDeleteTarget(null);
    },
    onError: (err: any) => {
      toast.error(err?.message || '删除失败');
    },
  });

  const handleDelete = (id: number, name: string) => {
    setDeleteTarget({ id, name });
  };

  const handleConfirmDelete = () => {
    if (!deleteTarget) return;
    deleteMutation.mutate(deleteTarget.id);
  };

  const filteredList = kbList?.filter((kb) =>
    kb.name.toLowerCase().includes(keyword.toLowerCase())
  ) ?? [];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="border-b border-border bg-surface px-6 py-4">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="text-xl font-bold text-text-primary">知识库管理</h1>
            <p className="text-sm text-text-tertiary mt-0.5">管理您的本地知识库</p>
          </div>
          <div className="flex-1" />
          <Button
            leadingIcon={<Plus className="h-4 w-4" />}
            onClick={() => setShowCreate(true)}
          >
            新建知识库
          </Button>
        </div>
      </div>

      {/* Search bar */}
      <div className="border-b border-border bg-surface px-6 py-3">
        <div className="flex items-center gap-3">
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索知识库…"
            className="h-9 flex-1 rounded-md border border-border bg-surface px-3 text-body-sm text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto p-6">
        <div className="mx-auto w-full max-w-5xl">
          {isLoading ? (
            <div className="flex items-center justify-center py-20">
              <Spinner className="h-6 w-6 text-primary-500" />
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center justify-center py-20">
              <p className="text-sm text-error-500 mb-3">加载失败：{error?.message || '未知错误'}</p>
              <Button variant="outline" size="sm" onClick={() => queryClient.invalidateQueries({ queryKey: kbKeys.list() })}>
                重试
              </Button>
            </div>
          ) : filteredList.length === 0 ? (
            <EmptyState
              icon={<Database className="h-12 w-12 text-text-tertiary" />}
              title={keyword ? '未找到匹配的知识库' : '暂无知识库'}
              description={keyword ? '尝试更换搜索关键词' : '创建您的第一个知识库，开始管理文档和智能问答'}
              action={
                <Button leadingIcon={<Plus className="h-4 w-4" />} onClick={() => setShowCreate(true)}>
                  新建知识库
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredList.map((kb) => (
                <KbCard
                  key={kb.id}
                  kb={kb}
                  isActive={kb.id === currentKbId}
                  onOpen={() => {
                    setCurrentKb(kb.id, kb.name, kb.isReadonly);
                    navigate('/workspace');
                  }}
                  onSettings={() => navigate(`/kb/${kb.id}/settings`)}
                  onDelete={() => handleDelete(kb.id, kb.name)}
                  isDeleting={deleteMutation.isPending}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <CreateKbModal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        onSubmit={(name, desc) => createMutation.mutate({ name, description: desc })}
        isSubmitting={createMutation.isPending}
      />

      <DeleteKbDialog
        kbName={deleteTarget?.name ?? ''}
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        isDeleting={deleteMutation.isPending}
      />
    </div>
  );
}

function KbCard({
  kb,
  isActive,
  onOpen,
  onSettings,
  onDelete,
  isDeleting,
}: {
  kb: KnowledgeBase;
  isActive: boolean;
  onOpen: () => void;
  onSettings: () => void;
  onDelete: () => void;
  isDeleting: boolean;
}) {
  return (
    <div
      className={`group relative flex flex-col rounded-lg border p-5 transition-all hover:shadow-md ${
        isActive
          ? 'border-primary shadow-sm'
          : 'border-border bg-surface hover:border-primary-300'
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex-1 text-left focus:outline-none"
        aria-label={`进入知识库 ${kb.name}`}
      >
        <div className="flex items-start justify-between mb-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-600">
              <Database className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-text-primary truncate" title={kb.name}>
              {kb.name}
            </h3>
          </div>
          {kb.isReadonly && (
            <Badge variant="warning" size="sm">
              <Lock className="h-3 w-3 mr-0.5" />
              只读
            </Badge>
          )}
        </div>
        {kb.description && (
          <p className="text-xs text-text-tertiary mb-3 line-clamp-2 ml-10">
            {kb.description}
          </p>
        )}
        <div className="flex items-center gap-4 text-xs text-text-tertiary ml-10">
          <span className="inline-flex items-center gap-1">
            <FileText className="h-3 w-3" />
            {kb.docCount} 篇文档
          </span>
          <span>{formatBytes(kb.totalSizeBytes)}</span>
        </div>
      </button>
      <div className="flex items-center justify-between mt-3 pt-3 border-t border-divider">
        <span className="text-[11px] text-text-tertiary">{formatDate(kb.updatedAt)}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onSettings(); }}
            className="rounded p-1.5 text-text-tertiary transition-colors hover:bg-primary-50 hover:text-primary-600 focus:outline-none"
            title="设置"
            aria-label="知识库设置"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            disabled={isDeleting}
            className="rounded p-1.5 text-text-tertiary transition-colors hover:bg-error-50 hover:text-error-500 focus:outline-none disabled:opacity-50"
            title="删除"
            aria-label="删除知识库"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

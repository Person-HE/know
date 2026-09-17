import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Library, Lock, Unlock, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/app/layout/AppShell';
import { Button, EmptyState, Badge, Modal, Input, Spinner, Toggle } from '@/ui';
import { useKbStore } from '@/shared/stores';
import { kbApi } from '@/shared/api';
import { kbKeys } from '@/shared/api/queryKeys';
import { ROUTES } from '@/shared/constants/routes';
import { formatBytes } from '@/shared/utils/format';

export function LibraryListPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnUrl = searchParams.get('returnUrl');
  const { setCurrentKb, setCurrentKbId } = useKbStore();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);

  const { data: list, isLoading } = useQuery({
    queryKey: kbKeys.list(),
    queryFn: () => kbApi.list(),
  });

  const createMutation = useMutation({
    mutationFn: () => kbApi.create({ name: name.trim(), description: desc.trim() || undefined }),
    onSuccess: (kb) => {
      toast.success(`样方「${kb.name}」已创建`);
      setCreateOpen(false);
      setName('');
      setDesc('');
      setCurrentKbId(kb.id);
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
      navigate(returnUrl ? decodeURIComponent(returnUrl) : ROUTES.WORKSPACE);
    },
    onError: (e: Error) => toast.error(e.message || '创建失败'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => kbApi.delete(id),
    onSuccess: () => {
      toast.success('样方已删除');
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
    },
    onError: (e: Error) => toast.error(e.message || '删除失败'),
  });

  return (
    <AppShell
      header={
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="mr-1 h-3.5 w-3.5" />
          新建样方
        </Button>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-6">
        <div className="mb-6">
          <h1 className="text-h2 text-text">冻土样方</h1>
          <p className="mt-1 text-body text-text-secondary">
            每个样方是一块独立冻土：文档、裂隙与任务彼此隔离。
          </p>
        </div>
        {isLoading ? (
          <div className="flex h-32 items-center justify-center">
            <Spinner />
          </div>
        ) : !list || list.length === 0 ? (
          <EmptyState
            title="还没有样方"
            description="创建第一个样方，开始导入文件并解冻"
            action={<Button onClick={() => setCreateOpen(true)}>新建样方</Button>}
          />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {list.map((kb) => (
              <li
                key={kb.id}
                className="group relative rounded-md border border-border bg-surface p-4 transition-colors hover:border-melt-300"
              >
                <button
                  type="button"
                  className="block w-full text-left"
                  onClick={() => {
                    setCurrentKb(kb.id, kb.name, kb.isReadonly);
                    navigate(returnUrl ? decodeURIComponent(returnUrl) : ROUTES.WORKSPACE);
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Library className="h-4 w-4 text-melt-600" />
                      <h2 className="text-h4 text-text">{kb.name}</h2>
                    </div>
                    {kb.isReadonly ? (
                      <Badge tone="neutral">
                        <Lock className="mr-1 inline h-3 w-3" />
                        封冻
                      </Badge>
                    ) : (
                      <Badge tone="melt">
                        <Unlock className="mr-1 inline h-3 w-3" />
                        活土
                      </Badge>
                    )}
                  </div>
                  {kb.description && (
                    <p className="mt-2 line-clamp-2 text-body-sm text-text-tertiary">
                      {kb.description}
                    </p>
                  )}
                  <div className="mt-3 flex gap-3 font-mono text-[10px] text-text-muted">
                    <span>{kb.docCount} 文件</span>
                    <span>{formatBytes(kb.totalSizeBytes)}</span>
                  </div>
                </button>
                <div className="absolute right-3 top-3 hidden gap-1 group-hover:flex">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => navigate(`/libraries/${kb.id}/settings`)}
                  >
                    设置
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDeleteTarget({ id: kb.id, name: kb.name })}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-error" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建冻土样方"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!name.trim() || createMutation.isPending}
              isLoading={createMutation.isPending}
              onClick={() => createMutation.mutate()}
            >
              创建
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-body-sm text-text-secondary">名称</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：研究笔记" />
          </label>
          <label className="block">
            <span className="mb-1 block text-body-sm text-text-secondary">描述（可选）</span>
            <Input value={desc} onChange={(e) => setDesc(e.target.value)} />
          </label>
        </div>
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="删除样方"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              isLoading={deleteMutation.isPending}
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
            >
              确认删除
            </Button>
          </>
        }
      >
        <p className="text-body-sm text-text-secondary">
          将删除「{deleteTarget?.name}」及其目录（tombstone 保留）。此操作不可撤销。
        </p>
      </Modal>
    </AppShell>
  );
}

export function LibrarySettingsPage() {
  const { kbId } = useParams();
  const id = Number(kbId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setCurrentKb } = useKbStore();
  const [name, setName] = useState('');
  const [loaded, setLoaded] = useState(false);

  const { data: kb } = useQuery({
    queryKey: kbKeys.detail(id),
    queryFn: () => kbApi.get(id),
    enabled: Number.isFinite(id),
  });

  if (kb && !loaded) {
    setName(kb.name);
    setLoaded(true);
  }

  const updateMutation = useMutation({
    mutationFn: () => kbApi.update(id, { name: name.trim() }),
    onSuccess: (updated) => {
      toast.success('已保存');
      setCurrentKb(updated.id, updated.name, updated.isReadonly);
      queryClient.invalidateQueries({ queryKey: kbKeys.detail(id) });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const readonlyMutation = useMutation({
    mutationFn: (v: boolean) => kbApi.setReadonly(id, { isReadonly: v }),
    onSuccess: (updated) => {
      toast.success(updated.isReadonly ? '已封冻' : '已解冻为活土层');
      setCurrentKb(updated.id, updated.name, updated.isReadonly);
      queryClient.invalidateQueries({ queryKey: kbKeys.detail(id) });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <AppShell
      header={
        <Button size="sm" variant="secondary" onClick={() => navigate(ROUTES.KB_LIST)}>
          返回列表
        </Button>
      }
    >
      <div className="mx-auto max-w-2xl space-y-6 p-6">
        <h1 className="text-h2 text-text">样方参数</h1>
        <section className="space-y-3 rounded-md border border-border bg-surface p-4">
          <h2 className="text-h4 text-text">基本信息</h2>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
          <Button
            size="sm"
            disabled={!name.trim() || updateMutation.isPending}
            onClick={() => updateMutation.mutate()}
          >
            保存名称
          </Button>
        </section>
        <section className="space-y-3 rounded-md border border-border bg-surface p-4">
          <h2 className="text-h4 text-text">封冻开关</h2>
          <p className="text-body-sm text-text-secondary">
            封冻后 AI 问答仍可用，但所有改写、导入、蒸馏写入将被拒绝。
          </p>
          <Toggle
            checked={!!kb?.isReadonly}
            disabled={readonlyMutation.isPending}
            onChange={(v) => readonlyMutation.mutate(v)}
            label={kb?.isReadonly ? '当前：封冻' : '当前：活土层'}
          />
        </section>
      </div>
    </AppShell>
  );
}

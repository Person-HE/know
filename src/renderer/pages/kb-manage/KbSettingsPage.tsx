import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useKbStore } from '@/stores';
import { kbApi } from '@/api/kb';
import { kbKeys } from '@/api/queryKeys';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { Button } from '@/components/ui/Button/Button';
import { toast } from 'sonner';

export function KbSettingsPage() {
  const { kbId } = useParams<{ kbId: string }>();
  const navigate = useNavigate();
  const { currentKbId, currentKbName, isReadonly: storeReadonly } = useKbStore();
  const queryClient = useQueryClient();

  const kbIdNum = Number(kbId);

  // 名称/只读以「路由 kbId 对应的后端详情」为唯一权威源。
  // 旧实现读 store（按 currentKbId 缓存），两者错位时名称恒为空（缺陷 #23）。
  const { data: kbDetail } = useQuery({
    queryKey: kbKeys.detail(kbIdNum),
    queryFn: () => kbApi.get(kbIdNum),
    enabled: !!kbId && Number.isFinite(kbIdNum),
    staleTime: 30_000,
  });

  // store 仅在「设置页正是当前知识库」时兜底，避免串显其他库的名称
  const isCurrentKb = currentKbId === kbIdNum;
  const effectiveName = kbDetail?.name ?? (isCurrentKb ? currentKbName : null) ?? '';
  const effectiveReadonly = kbDetail?.isReadonly ?? (isCurrentKb ? storeReadonly : false);

  // null = 用户未编辑 → 直接显示权威值，避免 effect 回填冲掉正在输入的内容
  const [nameInput, setNameInput] = useState<string | null>(null);
  const [readonlyOverride, setReadonlyOverride] = useState<boolean | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const displayName = nameInput ?? effectiveName;
  const readonlyMode = readonlyOverride ?? effectiveReadonly;

  // 更新名称的 mutation
  const updateNameMutation = useMutation({
    mutationFn: async (name: string) => {
      if (!kbId) throw new Error('缺少 kbId');
      return await kbApi.update(Number(kbId), { name });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
      // 失效详情 → App 层订阅者自动把新名称回写 store（缺陷 #9 闭环）
      queryClient.invalidateQueries({ queryKey: kbKeys.detail(kbIdNum) });
      setNameInput(null);
      toast.success('名称已更新');
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || '保存失败');
    },
  });

  // 更新只读状态的 mutation
  const setReadonlyMutation = useMutation({
    mutationFn: async (isReadonly: boolean) => {
      if (!kbId) throw new Error('缺少 kbId');
      return await kbApi.setReadonly(Number(kbId), { isReadonly });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
      queryClient.invalidateQueries({ queryKey: kbKeys.detail(kbIdNum) });
      setReadonlyOverride(null);
      toast.success('权限设置已更新');
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || '保存失败');
    },
  });

  const handleSave = async () => {
    const trimmedName = displayName.trim();
    const nameChanged = !!trimmedName && trimmedName !== effectiveName;
    setIsSaving(true);
    try {
      await Promise.all([
        nameChanged ? updateNameMutation.mutateAsync(trimmedName) : Promise.resolve(),
        readonlyMode !== effectiveReadonly
          ? setReadonlyMutation.mutateAsync(readonlyMode)
          : Promise.resolve(),
      ]);
      navigate(-1);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    setNameInput(null);
    setReadonlyOverride(null);
    navigate(-1);
  };

  const handleToggleReadonly = () => {
    setReadonlyOverride(!readonlyMode);
  };

  return (
    <MainLayout
      header={
        <div className="flex items-center gap-4">
          <span className="text-body font-medium text-text-primary">知识库设置</span>
          <span className="text-caption text-text-tertiary">{effectiveName || '—'}</span>
        </div>
      }
      aside={undefined}
      statusbar={
        <span>{effectiveName || '—'} | {readonlyMode ? '只读' : '可写'}</span>
      }
    >
      <div className="mx-auto max-w-[800px] flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-8">
        <h1 className="text-h2 font-semibold text-text-primary mb-8">知识库设置</h1>

        <section className="mb-8">
          <h2 className="text-h4 font-semibold text-text-primary mb-4">基本信息</h2>
          <div className="space-y-4 rounded-lg border border-border bg-surface p-4">
            <div>
              <label
                htmlFor="kb-settings-name"
                className="mb-2 block text-body-sm font-medium text-text-secondary"
              >
                知识库名称
              </label>
              <input
                id="kb-settings-name"
                name="kbName"
                type="text"
                value={displayName}
                onChange={(e) => setNameInput(e.target.value)}
                className="h-10 w-full rounded-md border border-border bg-surface px-3 text-body text-text-primary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-h4 font-semibold text-text-primary mb-4">权限设置</h2>
          <div className="rounded-lg border border-border bg-surface p-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-body font-medium text-text-primary">只读模式</div>
                <div className="text-body-sm text-text-secondary">
                  开启后禁止写操作，但仍可查看内容和使用 AI 问答
                </div>
              </div>
              <button
                onClick={handleToggleReadonly}
                className={`rounded px-3 py-1.5 text-body-sm font-medium transition-colors ${
                  readonlyMode
                    ? 'bg-error-500 text-white hover:bg-error-600'
                    : 'bg-success-500 text-white hover:bg-success-600'
                }`}
              >
                {readonlyMode ? '已开启' : '已关闭'}
              </button>
            </div>
          </div>
        </section>

        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={handleCancel}>
            取消
          </Button>
          <Button size="sm" onClick={handleSave} disabled={isSaving}>
            {isSaving ? '保存中...' : '保存设置'}
          </Button>
        </div>
      </div>
    </MainLayout>
  );
}

KbSettingsPage.displayName = 'KbSettingsPage';

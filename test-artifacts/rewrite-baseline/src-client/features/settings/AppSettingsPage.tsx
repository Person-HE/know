import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppShell } from '@/app/layout/AppShell';
import { Button, Input, Spinner, Tabs, Badge, EmptyState } from '@/ui';
import { systemApi } from '@/shared/api';
import type { AppSettingItem } from '@/shared/api';

const TABS = [
  { id: 'ai', label: 'AI 模型' },
  { id: 'app', label: '应用' },
];

export function AppSettingsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState('ai');
  const [draft, setDraft] = useState<Record<string, string | number | boolean>>({});

  const { data: settings, isLoading } = useQuery({
    queryKey: ['system', 'settings'],
    queryFn: () => systemApi.getSettings(),
  });

  const saveMutation = useMutation({
    mutationFn: () => {
      const items: AppSettingItem[] = Object.entries(draft).map(([key, value]) => ({
        key,
        value,
      }));
      return systemApi.updateSettings(items);
    },
    onSuccess: () => {
      toast.success('监测站已校准');
      setDraft({});
      queryClient.invalidateQueries({ queryKey: ['system', 'settings'] });
    },
    onError: (e: Error) => toast.error(e.message || '保存失败'),
  });

  const getValue = (key: string, fallback: string = '') => {
    if (key in draft) return String(draft[key]);
    const s = settings?.find((x) => x.key === key);
    return s?.value ?? fallback;
  };

  const setValue = (key: string, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const aiKeys = [
    { key: 'ai.baseUrl', label: 'Base URL', placeholder: 'https://api.openai.com/v1' },
    { key: 'ai.chatModel', label: '对话模型', placeholder: 'gpt-4o-mini' },
    { key: 'ai.embeddingModel', label: '嵌入模型', placeholder: 'text-embedding-3-small' },
  ];

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl space-y-4 p-6">
        <div>
          <h1 className="text-h2 text-text">监测站校准</h1>
          <p className="mt-1 text-body text-text-secondary">
            配置本地 AI 供应商。密钥加密存储，界面只显示脱敏状态。
          </p>
        </div>
        <Tabs tabs={TABS} value={tab} onChange={setTab} />
        {isLoading ? (
          <div className="flex h-32 items-center justify-center">
            <Spinner />
          </div>
        ) : tab === 'ai' ? (
          <div className="space-y-4 rounded-md border border-border bg-surface p-4">
            {aiKeys.map((f) => (
              <label key={f.key} className="block">
                <span className="mb-1 block text-body-sm text-text-secondary">{f.label}</span>
                <Input
                  value={getValue(f.key)}
                  placeholder={f.placeholder}
                  onChange={(e) => setValue(f.key, e.target.value)}
                />
                <span className="mt-0.5 block font-mono text-[10px] text-text-muted">{f.key}</span>
              </label>
            ))}
            <label className="block">
              <span className="mb-1 block text-body-sm text-text-secondary">API Key</span>
              <Input
                type="password"
                placeholder={settings?.find((s) => s.key === 'ai.apiKey')?.isConfigured ? '已配置（不回显）' : '未配置'}
                onChange={(e) => setValue('ai.apiKey', e.target.value)}
              />
            </label>
            <Button
              disabled={Object.keys(draft).length === 0 || saveMutation.isPending}
              isLoading={saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
            >
              保存
            </Button>
          </div>
        ) : (
          <div className="space-y-3 rounded-md border border-border bg-surface p-4">
            <p className="text-body-sm text-text-secondary">
              应用级参数（并发任务数、磁盘阈值等）可在后端设置表中调整。
            </p>
            <ul className="space-y-1 font-mono text-caption text-text-tertiary">
              {(settings ?? [])
                .filter((s) => s.key.startsWith('app.') || s.key.startsWith('profile.'))
                .map((s) => (
                  <li key={s.key} className="flex justify-between border-b border-divider py-1">
                    <span>{s.key}</span>
                    <span className="text-text-secondary">{s.value ?? '—'}</span>
                  </li>
                ))}
            </ul>
          </div>
        )}
      </div>
    </AppShell>
  );
}

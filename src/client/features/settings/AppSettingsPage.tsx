import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Cpu, KeyRound, SlidersHorizontal, Info, Save } from 'lucide-react';
import { AppShell } from '@/app/layout/AppShell';
import {
  Button, Input, Spinner, Tabs, Badge,
  PageHeader, FormLayout, FormSection, FieldRow, Panel,
} from '@/ui';
import { systemApi } from '@/shared/api';
import type { AppSettingItem } from '@/shared/api';

const TABS = [
  { id: 'ai', label: 'AI 模型' },
  { id: 'app', label: '应用' },
];

/** 技术键不再直接暴露在标签旁；只在「高级」里按需查看。 */
const AI_FIELDS = [
  {
    key: 'ai.baseUrl',
    label: '服务地址',
    placeholder: 'https://api.openai.com/v1',
    hint: '本地 Ollama 可填 http://127.0.0.1:11434',
  },
  {
    key: 'ai.chatModel',
    label: '对话模型',
    placeholder: '模型名称',
    hint: '用于问答生成；需与本地已拉取的模型一致',
  },
  {
    key: 'ai.embeddingModel',
    label: '嵌入模型',
    placeholder: '模型名称',
    hint: '用于向量检索；更换后需要重建索引',
  },
];

export function AppSettingsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState('ai');
  const [showKeys, setShowKeys] = useState(false);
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
      toast.success('设置已保存');
      setDraft({});
      queryClient.invalidateQueries({ queryKey: ['system', 'settings'] });
    },
    onError: (e: Error) => toast.error(e.message || '保存失败'),
  });

  const getValue = (key: string, fallback = '') => {
    if (key in draft) return String(draft[key]);
    const s = settings?.find((x) => x.key === key);
    return s?.value ?? fallback;
  };

  const setValue = (key: string, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const dirty = Object.keys(draft).length > 0;

  return (
    <AppShell>
      <FormLayout
        maxWidth="1100px"
        header={
          <PageHeader
            eyebrow="系统"
            title="设置"
            description="配置本地 AI 供应商与应用参数。密钥加密存储，界面只显示脱敏状态。"
            metrics={[
              { label: '已配置项', value: settings?.length ?? 0 },
              { label: '未保存改动', value: Object.keys(draft).length },
              { label: '存储', value: '本地' },
            ]}
          />
        }
        form={
          <>
            <Tabs tabs={TABS} value={tab} onChange={setTab} />

            {isLoading ? (
              <Panel title="正在读取配置">
                <div className="flex h-32 items-center justify-center">
                  <Spinner />
                </div>
              </Panel>
            ) : tab === 'ai' ? (
              <>
                <FormSection
                  eyebrow="模型接入"
                  title="AI 服务"
                  description="这些值会写入后端配置，保存后立即对新的问答生效。"
                >
                  {AI_FIELDS.map((f) => (
                    <FieldRow key={f.key} label={f.label} htmlFor={f.key} hint={f.hint}>
                      <Input
                        id={f.key}
                        value={getValue(f.key)}
                        placeholder={f.placeholder}
                        onChange={(e) => setValue(f.key, e.target.value)}
                      />
                    </FieldRow>
                  ))}

                  <FieldRow
                    label="访问密钥"
                    htmlFor="ai.apiKey"
                    hint="仅在本机加密保存，页面不会回显已配置的密钥。"
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        id="ai.apiKey"
                        type="password"
                        placeholder={
                          settings?.find((s) => s.key === 'ai.apiKey')?.isConfigured
                            ? '已配置（不回显）'
                            : '未配置'
                        }
                        onChange={(e) => setValue('ai.apiKey', e.target.value)}
                      />
                      <Badge tone={settings?.find((s) => s.key === 'ai.apiKey')?.isConfigured ? 'success' : 'neutral'}>
                        {settings?.find((s) => s.key === 'ai.apiKey')?.isConfigured ? '已配置' : '未配置'}
                      </Badge>
                    </div>
                  </FieldRow>
                </FormSection>

                <FormSection
                  eyebrow="高级"
                  title="配置项标识"
                  description="排查问题或对接脚本时才需要查看，日常使用无需关心。"
                >
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setShowKeys((v) => !v)}
                    leadingIcon={<KeyRound className="h-3.5 w-3.5" />}
                  >
                    {showKeys ? '收起技术键' : '查看技术键'}
                  </Button>
                  {showKeys && (
                    <div className="paper-inset rounded-lg px-3 py-2.5">
                      <ul className="flex flex-col gap-1.5">
                        {AI_FIELDS.map((f) => (
                          <li key={f.key} className="flex items-center justify-between gap-3 text-caption">
                            <span className="font-mono text-text-tertiary">{f.key}</span>
                            <span className="truncate text-text-secondary">{f.label}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </FormSection>
              </>
            ) : (
              <FormSection
                eyebrow="运行参数"
                title="应用级配置"
                description="并发任务数、磁盘阈值等参数由后端设置表管理，这里只读展示当前值。"
              >
                {(settings ?? []).filter(
                  (s) => s.key.startsWith('app.') || s.key.startsWith('profile.'),
                ).length === 0 ? (
                  <p className="text-body-sm text-text-secondary">当前没有应用级配置项。</p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {(settings ?? [])
                      .filter((s) => s.key.startsWith('app.') || s.key.startsWith('profile.'))
                      .map((s) => (
                        <div
                          key={s.key}
                          className="paper-inset flex items-center justify-between gap-3 rounded-lg px-3 py-2"
                        >
                          <span className="min-w-0 truncate font-mono text-caption text-text-secondary">
                            {s.key}
                          </span>
                          <span className="shrink-0 text-body-sm tabular-nums text-text">
                            {s.value ?? '—'}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </FormSection>
            )}
          </>
        }
        aside={
          <>
            <Panel title="编辑室提示" eyebrow="说明" elevated>
              <div className="flex flex-col gap-3 text-body-sm leading-relaxed text-text-secondary">
                <p className="flex items-start gap-2">
                  <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  更换嵌入模型后，已有向量索引与新模型维度不一致，需要重建索引。
                </p>
                <p className="flex items-start gap-2">
                  <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  密钥在本机加密落盘，不会随页面回显。
                </p>
                <p className="flex items-start gap-2">
                  <SlidersHorizontal className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  改动只有在点击「保存」后才会写入后端。
                </p>
              </div>
            </Panel>
            <Panel eyebrow="状态" title="当前改动">
              <div className="flex items-center justify-between gap-2">
                <span className="text-body-sm text-text-secondary">待保存字段</span>
                <Badge tone={dirty ? 'warning' : 'neutral'}>{Object.keys(draft).length}</Badge>
              </div>
              <p className="mt-2 flex items-start gap-1.5 text-caption leading-relaxed text-text-tertiary">
                <Info className="mt-0.5 h-3 w-3 shrink-0" />
                留空的输入框不会覆盖后端已有值。
              </p>
            </Panel>
          </>
        }
        actions={
          <>
            {dirty && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDraft({})}
              >
                放弃改动
              </Button>
            )}
            <Button
              disabled={!dirty || saveMutation.isPending}
              isLoading={saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
              leadingIcon={<Save className="h-4 w-4" />}
            >
              保存
            </Button>
          </>
        }
      />
    </AppShell>
  );
}

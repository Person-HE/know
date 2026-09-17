import { useState, useEffect } from 'react';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { Button } from '@/components/ui/Button/Button';
import { Settings, Key, Database, Terminal, Info } from 'lucide-react';
import { systemApi, type MaskedSetting } from '@/api/system';
import { notifyError, notifySuccess } from '@/utils/notify';

type SettingsTab = 'ai' | 'storage' | 'cli' | 'about';

const tabs: { key: SettingsTab; label: string; icon: React.ReactNode }[] = [
  { key: 'ai', label: 'AI 设置', icon: <Key className="h-4 w-4" /> },
  { key: 'storage', label: '存储设置', icon: <Database className="h-4 w-4" /> },
  { key: 'cli', label: 'CLI 说明', icon: <Terminal className="h-4 w-4" /> },
  { key: 'about', label: '关于', icon: <Info className="h-4 w-4" /> },
];

/** 向量化供应商：local=Ollama 本地嵌入模型（默认）；api=远端 OpenAI 兼容 /v1/embeddings */
const EMBEDDING_PROVIDERS: { value: string; label: string; hint: string }[] = [
  { value: 'local', label: 'Ollama 本地模型（推荐）', hint: '通过 Ollama 调用 nomic-embed-text（768 维），应用启动时自动拉起 Ollama 服务，GPU 加速，内存隔离' },
  { value: 'api', label: '远端 API', hint: '复用下方 AIAPI 或独立向量化地址，需服务端支持 /v1/embeddings' },
];

export function AppSettingsPage() {
  const [activeTab, setActiveTab] = useState<SettingsTab>('ai');
  const [baseUrl, setBaseUrl] = useState('');
  const [embeddingProvider, setEmbeddingProvider] = useState('local');
  const [chatModel, setChatModel] = useState('');
  const [embeddingModel, setEmbeddingModel] = useState('');
  const [embeddingBaseUrl, setEmbeddingBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [maskedKey, setMaskedKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  // 加载已存配置并回填
  useEffect(() => {
    let cancelled = false;
    systemApi
      .getSettings()
      .then((list: MaskedSetting[]) => {
        if (cancelled) return;
        const map = new Map(list.map((s) => [s.key, s]));
        setBaseUrl(map.get('ai.baseUrl')?.value ?? '');
        setChatModel(map.get('ai.chatModel')?.value ?? '');
        setEmbeddingProvider(map.get('ai.embeddingProvider')?.value ?? 'local');
        setEmbeddingModel(map.get('ai.embeddingModel')?.value ?? '');
        setEmbeddingBaseUrl(map.get('ai.embeddingBaseUrl')?.value ?? '');
        const keySetting = map.get('ai.apiKey');
        setMaskedKey(keySetting?.isConfigured ? keySetting.value : null);
      })
      .catch((err) => {
        if (!cancelled) notifyError(err, '加载设置失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    if (!baseUrl.trim() || !chatModel.trim()) {
      notifyError({ message: 'API Base URL 与模型名称为必填项' });
      return;
    }
    const items: { key: string; value: string | number | boolean | null }[] = [
      { key: 'ai.provider', value: 'openai-compat' },
      { key: 'ai.baseUrl', value: baseUrl.trim() },
      { key: 'ai.chatModel', value: chatModel.trim() },
      { key: 'ai.embeddingProvider', value: embeddingProvider },
    ];
    if (embeddingModel.trim()) items.push({ key: 'ai.embeddingModel', value: embeddingModel.trim() });
    if (embeddingBaseUrl.trim()) items.push({ key: 'ai.embeddingBaseUrl', value: embeddingBaseUrl.trim() });
    // apiKey 留空则保留原值（后端密钥不可回读明文，禁止把脱敏串当明文回写）
    if (apiKey.trim()) items.push({ key: 'ai.apiKey', value: apiKey.trim() });

    setSaving(true);
    try {
      await systemApi.updateSettings(items);
      notifySuccess('AI 设置已保存');
      setMaskedKey(apiKey.trim() ? `sk-****${apiKey.trim().slice(-4)}` : maskedKey);
      setApiKey('');
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      notifyError(err, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <MainLayout
      header={
        <div className="flex items-center gap-4">
          <Settings className="h-5 w-5 text-text-secondary" />
          <span className="text-body font-medium text-text-primary">应用设置</span>
        </div>
      }
      aside={undefined}
      statusbar={
        <span>应用设置</span>
      }
    >
      <div className="mx-auto max-w-[800px] flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-8">
        {/* Tab 导航 */}
        <div className="flex gap-1 border-b border-border mb-8">
          {tabs.map((tab) => (
            <Button
              key={tab.key}
              variant={activeTab === tab.key ? 'solid' : 'ghost'}
              size="sm"
              leadingIcon={tab.icon}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        {/* AI 设置 */}
        {activeTab === 'ai' && (
          <div className="space-y-6">
            <section>
              <h2 className="text-h4 font-semibold text-text-primary mb-4">AI 服务配置</h2>
              <div className="space-y-4 rounded-lg border border-border bg-surface p-4">
                <div className="rounded-md border border-border bg-surface px-3 py-2 text-caption text-text-tertiary">
                  对话与生成统一由远端 AIAPI 提供（OpenAI 兼容，agnes / OpenAI / Azure 等）。以下为向量化来源配置。
                </div>
                <div>
                  <label htmlFor="ai-base-url" className="mb-2 block text-body-sm font-medium text-text-secondary">
                    API Base URL <span className="text-error-500">*</span>
                  </label>
                  <input
                    id="ai-base-url"
                    type="text"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.agnes-ai.cn/v1"
                    className="h-10 w-full rounded-md border border-border bg-surface px-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <div>
                  <label htmlFor="ai-chat-model" className="mb-2 block text-body-sm font-medium text-text-secondary">
                    对话模型名称 <span className="text-error-500">*</span>
                  </label>
                  <input
                    id="ai-chat-model"
                    type="text"
                    value={chatModel}
                    onChange={(e) => setChatModel(e.target.value)}
                    placeholder="agnes-2.5-flash"
                    className="h-10 w-full rounded-md border border-border bg-surface px-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <div>
                  <label className="mb-2 block text-body-sm font-medium text-text-secondary">
                    向量化来源
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {EMBEDDING_PROVIDERS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        onClick={() => setEmbeddingProvider(p.value)}
                        className={
                          'rounded-md border px-3 py-2 text-left text-body-sm transition-colors ' +
                          (embeddingProvider === p.value
                            ? 'border-primary bg-primary/10 text-text-primary'
                            : 'border-border bg-surface text-text-secondary hover:border-primary/50')
                        }
                      >
                        <div className="font-medium">{p.label}</div>
                        <div className="mt-1 text-caption text-text-tertiary">{p.hint}</div>
                      </button>
                    ))}
                  </div>
                </div>
                {embeddingProvider === 'api' && (
                  <div>
                    <label htmlFor="ai-embed-model" className="mb-2 block text-body-sm font-medium text-text-secondary">
                      向量化模型（api 模式，可选）
                    </label>
                    <input
                      id="ai-embed-model"
                      type="text"
                      value={embeddingModel}
                      onChange={(e) => setEmbeddingModel(e.target.value)}
                      placeholder="远端向量化模型名，留空则问答降级为无检索模式"
                      className="h-10 w-full rounded-md border border-border bg-surface px-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                )}
                {embeddingProvider === 'local' && (
                  <p className="text-caption text-text-tertiary">
                    本地模型通过 Ollama 调用 nomic-embed-text（768 维），与历史数据兼容。应用启动时会自动拉起 Ollama 服务并检查模型；如模型缺失会自动下载（约 80MB）。
                  </p>
                )}
                <div>
                  <label htmlFor="ai-embed-base-url" className="mb-2 block text-body-sm font-medium text-text-secondary">
                    向量化服务地址（可选）
                  </label>
                  <input
                    id="ai-embed-base-url"
                    type="text"
                    value={embeddingBaseUrl}
                    onChange={(e) => setEmbeddingBaseUrl(e.target.value)}
                    placeholder="远端向量化地址（api 模式可选，留空复用上方 Base URL，需支持 /v1/embeddings）"
                    className="h-10 w-full rounded-md border border-border bg-surface px-3 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <div>
                  <label htmlFor="ai-api-key" className="mb-2 block text-body-sm font-medium text-text-secondary">
                    API Key
                  </label>
                  <div className="relative">
                    <input
                      id="ai-api-key"
                      type={showKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={maskedKey ? '已配置，留空保持不变' : 'sk-****'}
                      className="h-10 w-full rounded-md border border-border bg-surface px-3 pr-10 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
                      onClick={() => setShowKey(!showKey)}
                    >
                      {showKey ? (
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
                          <line x1="1" y1="1" x2="23" y2="23"/>
                        </svg>
                      ) : (
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                          <circle cx="12" cy="12" r="3"/>
                        </svg>
                      )}
                    </button>
                  </div>
                  {maskedKey && !apiKey && (
                    <p className="mt-1 text-caption text-text-tertiary">当前：{maskedKey}</p>
                  )}
                </div>
              </div>
            </section>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setApiKey('')} disabled={saving}>
                重置 Key
              </Button>
              <Button size="sm" onClick={handleSave} isLoading={saving || loading}>
                {saved ? '已保存' : '保存设置'}
              </Button>
            </div>
          </div>
        )}

        {/* 存储设置 */}
        {activeTab === 'storage' && (
          <div className="space-y-6">
            <section>
              <h2 className="text-h4 font-semibold text-text-primary mb-4">存储设置</h2>
              <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-body font-medium text-text-primary">磁盘预警阈值</div>
                    <div className="text-caption text-text-tertiary">磁盘剩余低于此值时显示预警</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      defaultValue={500}
                      className="h-10 w-24 rounded-md border border-border bg-surface px-3 text-body text-text-primary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    <span className="text-body-sm text-text-tertiary">MB</span>
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-body font-medium text-text-primary">草稿自动备份</div>
                    <div className="text-caption text-text-tertiary">确认覆盖前自动创建原文件备份</div>
                  </div>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input type="checkbox" defaultChecked className="sr-only peer" />
                    <div className="peer h-6 w-11 rounded-full bg-neutral-200 peer-checked:bg-primary after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:after:translate-x-full" />
                  </label>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* CLI 说明 */}
        {activeTab === 'cli' && (
          <div className="space-y-6">
            <section>
              <h2 className="text-h4 font-semibold text-text-primary mb-4">CLI 命令参考</h2>
              <div className="rounded-lg border border-border bg-surface p-4">
                <pre className="font-mono text-code text-text-primary whitespace-pre-wrap">
{`# 查看帮助
kb-tool --help

# 知识库操作
kb-tool kb list                    # 列出所有知识库
kb-tool kb create <name>           # 创建新知识库
kb-tool kb import <kbId> <path>    # 导入文件夹
kb-tool kb readonly <kbId> <bool>  # 设置只读模式

# 任务管理
kb-tool task list                  # 列出任务
kb-tool task pause <id>            # 暂停任务
kb-tool task resume <id>            # 恢复任务
kb-tool task cancel <id>           # 取消任务`}
                </pre>
              </div>
            </section>
          </div>
        )}

        {/* 关于 */}
        {activeTab === 'about' && (
          <div className="space-y-6">
            <section>
              <h2 className="text-h4 font-semibold text-text-primary mb-4">关于</h2>
              <div className="rounded-lg border border-border bg-surface p-6 text-center">
                <div className="text-2xl font-bold text-text-primary">KB Tool</div>
                <div className="mt-2 text-body-sm text-text-secondary">本地知识库桌面工具</div>
                <div className="mt-4 text-caption text-text-tertiary">版本 1.0.0</div>
                <div className="mt-2 text-caption text-text-tertiary">
                  Electron + React 18 + TypeScript + SQLite
                </div>
                <div className="mt-6 flex justify-center gap-4 text-caption text-text-tertiary">
                  <span>隐私优先 · 数据本地</span>
                  <span>·</span>
                  <span>拒绝套壳 · 真实提效</span>
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </MainLayout>
  );
}

AppSettingsPage.displayName = 'AppSettingsPage';

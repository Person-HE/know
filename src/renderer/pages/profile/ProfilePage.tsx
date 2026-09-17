import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { profileApi } from '@/api/profile';
import { profileKeys } from '@/api/queryKeys';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { toast } from 'sonner';
import { UserRound, Tag, Brain, Plus, Trash2, Edit2, Save, X, Send, MessageSquare, LayoutGrid, FolderArchive } from 'lucide-react';
import { cn } from '@/utils/cn';
import { CoverageMap } from '@/components/business/CoverageMap';
import { CaptureComposer, type CaptureHit } from '@/components/business/CaptureComposer';
import { RefineChat } from '@/components/business/RefineChat';
import { TopicCard } from '@/components/business/TopicCard';
import { CognitionLayersPanel, parseCognitionLayers, hasAnyLayer } from '@/components/business/CognitionLayers';
import { CATEGORY_LABELS, DOMAIN_LABELS } from '@/components/business/cognitionLabels';
import type { CognitionLog, CognitionFollowUp, CognitionDomain, CognitionCategory } from '@/types';

type ProfileTab = 'tags' | 'cognitions' | 'coverage' | 'topics';

interface TagItem {
  id: string;
  name: string;
  createdAt: string;
}

export function ProfilePage() {
  const [activeTab, setActiveTab] = useState<ProfileTab>('tags');
  const [editingTag, setEditingTag] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [newTagName, setNewTagName] = useState('');
  const queryClient = useQueryClient();

  // 查询用户画像
  const { data: profile, isLoading: isProfileLoading } = useQuery({
    queryKey: profileKeys.current(),
    queryFn: async () => {
      const res = await profileApi.get();
      return res;
    },
  });

  // 查询认知记录
  const { data: cognitionsData, isLoading: isCogLoading } = useQuery({
    queryKey: profileKeys.cognitionList(),
    queryFn: async () => {
      const res = await profileApi.listCognitions({ pageSize: 20 });
      return res.items;
    },
  });

  // 覆盖矩阵 + 主题册（M9）
  const coverageQuery = useQuery({
    queryKey: profileKeys.coverage(),
    queryFn: () => profileApi.getCoverage(),
  });
  const topicsQuery = useQuery({
    queryKey: profileKeys.topics({ page: 1, pageSize: 50 }),
    queryFn: () => profileApi.listTopics({ page: 1, pageSize: 50 }),
  });

  // 线索唤醒会话（coverage tab）：hint 指向空白格
  const [activeRefine, setActiveRefine] = useState<CaptureHit | null>(null);
  const [hintTarget, setHintTarget] = useState<{ category: string; domain: string } | null>(null);
  const [newTopicTitle, setNewTopicTitle] = useState('');

  const requestCapture = (category: string, domain: string) => {
    setHintTarget({ category, domain });
    setActiveRefine(null);
  };

  // 认知录入相关状态（缺陷 #39：此前该页无任何录入入口）
  const [newCognition, setNewCognition] = useState('');
  const [pendingFollowUp, setPendingFollowUp] = useState<CognitionFollowUp | null>(null);
  const [answerText, setAnswerText] = useState('');
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});

  // 新增认知记录
  const createCognitionMutation = useMutation({
    mutationFn: async (content: string) => profileApi.createCognition({ content }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: profileKeys.cognitions() });
      setNewCognition('');
      setAnswerText('');
      setPendingFollowUp(res.followUp);
      toast.success(res.followUp ? '已记录，AI 生成了追问' : '认知记录已添加');
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || '记录失败');
    },
  });

  // 回答 AI 追问
  const answerFollowUpMutation = useMutation({
    mutationFn: async ({ cogId, answer }: { cogId: string; answer: string }) =>
      profileApi.answerFollowUp(cogId, { answer }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: profileKeys.cognitions() });
      setAnswerText('');
      setPendingFollowUp(res.followUp);
      toast.success(res.followUp ? '已回答，AI 继续追问' : '已回答，本轮追问结束');
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || '提交失败');
    },
  });

  // 删除认知记录
  const deleteCognitionMutation = useMutation({
    mutationFn: async (cogId: string) => {
      await profileApi.deleteCognition(cogId);
      return cogId;
    },
    onSuccess: (cogId) => {
      queryClient.invalidateQueries({ queryKey: profileKeys.cognitions() });
      setPendingFollowUp((cur) => (cur?.cogId === cogId ? null : cur));
      toast.success('认知记录已删除');
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || '删除失败');
    },
  });

  const handleAddCognition = () => {
    const content = newCognition.trim();
    if (!content) return;
    createCognitionMutation.mutate(content);
  };

  const handleAnswerFollowUp = () => {
    const answer = answerText.trim();
    if (!answer || !pendingFollowUp) return;
    answerFollowUpMutation.mutate({ cogId: pendingFollowUp.cogId, answer });
  };

  // 添加标签
  const addTagMutation = useMutation({
    mutationFn: async (name: string) => {
      const tags = profile?.tags ?? [];
      await profileApi.updateTags({ tags: [...tags, name] });
      return { id: `tag-${Date.now()}`, name, createdAt: new Date().toISOString() };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.current() });
      setNewTagName('');
    },
  });

  // 删除标签
  const deleteTagMutation = useMutation({
    mutationFn: async (tagName: string) => {
      const tags = (profile?.tags ?? []).filter((t) => t !== tagName);
      await profileApi.updateTags({ tags });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.current() });
    },
  });

  const handleAddTag = () => {
    if (!newTagName.trim()) return;
    addTagMutation.mutate(newTagName.trim());
  };

  // 新建主题册（M9）
  const createTopicMutation = useMutation({
    mutationFn: async (title: string) => profileApi.createTopic(title),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.topics() });
      setNewTopicTitle('');
      toast.success('主题册已创建');
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '创建主题册失败'),
  });

  const timeAgo = (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return `${mins} 分钟前`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} 小时前`;
    return `${Math.floor(hrs / 24)} 天前`;
  };

  return (
    <MainLayout
      header={
        <div className="flex items-center gap-4">
          <UserRound className="h-5 w-5 text-text-secondary" />
          <span className="text-body font-medium text-text-primary">用户画像</span>
        </div>
      }
      aside={undefined}
      statusbar={
        <span>画像 · 全局单例</span>
      }
    >
      <div className="flex h-full flex-col">
        {/* Tab 切换 */}
        <div className="shrink-0 border-b border-border bg-surface px-6 py-3">
          <div className="flex gap-2">
            <Button
              variant={activeTab === 'tags' ? 'solid' : 'ghost'}
              size="sm"
              leadingIcon={<Tag size={14} />}
              onClick={() => setActiveTab('tags')}
            >
              标签管理
            </Button>
            <Button
              variant={activeTab === 'cognitions' ? 'solid' : 'ghost'}
              size="sm"
              leadingIcon={<Brain size={14} />}
              onClick={() => setActiveTab('cognitions')}
            >
              沉淀记录
            </Button>
            <Button
              variant={activeTab === 'coverage' ? 'solid' : 'ghost'}
              size="sm"
              leadingIcon={<LayoutGrid size={14} />}
              onClick={() => setActiveTab('coverage')}
            >
              认知全景
            </Button>
            <Button
              variant={activeTab === 'topics' ? 'solid' : 'ghost'}
              size="sm"
              leadingIcon={<FolderArchive size={14} />}
              onClick={() => setActiveTab('topics')}
            >
              主题册
            </Button>
          </div>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'tags' && (
            <TagsView
              tags={profile?.tags ?? []}
              newTagName={newTagName}
              setNewTagName={setNewTagName}
              onAdd={handleAddTag}
              isAdding={addTagMutation.isPending}
              onDelete={(tagName) => deleteTagMutation.mutate(tagName)}
              isDeleting={deleteTagMutation.isPending}
            />
          )}

          {activeTab === 'cognitions' && (
            <CognitionsView
              cognitions={cognitionsData ?? []}
              timeAgo={timeAgo}
              isLoading={isCogLoading}
              newCognition={newCognition}
              setNewCognition={setNewCognition}
              onAdd={handleAddCognition}
              isAdding={createCognitionMutation.isPending}
              pendingFollowUp={pendingFollowUp}
              answerText={answerText}
              setAnswerText={setAnswerText}
              onAnswer={handleAnswerFollowUp}
              isAnswering={answerFollowUpMutation.isPending}
              onDelete={(cogId) => deleteCognitionMutation.mutate(cogId)}
              isDeleting={deleteCognitionMutation.isPending}
              expandedLogs={expandedLogs}
              toggleExpanded={(id) =>
                setExpandedLogs((prev) => ({ ...prev, [id]: !prev[id] }))
              }
            />
          )}

          {activeTab === 'coverage' && (
            <div className="max-w-4xl space-y-5">
              <CaptureComposer
                hint={hintTarget}
                disabled={coverageQuery.isLoading}
                onHinted={(hit) => {
                  setActiveRefine(hit);
                  setHintTarget(null);
                }}
              />
              {activeRefine && (
                <RefineChat
                  cogId={activeRefine.cogId}
                  initialQuestion={activeRefine.question}
                  category={activeRefine.category}
                  domain={activeRefine.domain}
                  onClose={() => setActiveRefine(null)}
                  onSettled={() => setActiveRefine(null)}
                />
              )}
              <CoverageMap
                data={coverageQuery.data}
                isLoading={coverageQuery.isLoading}
                isError={coverageQuery.isError}
                onRequestCapture={requestCapture}
              />
            </div>
          )}

          {activeTab === 'topics' && (
            <TopicsView
              topics={topicsQuery.data?.items ?? []}
              isLoading={topicsQuery.isLoading}
              cognitions={cognitionsData ?? []}
              newTitle={newTopicTitle}
              setNewTitle={setNewTopicTitle}
              onCreateTitle={() => createTopicMutation.mutate(newTopicTitle.trim())}
              isCreating={createTopicMutation.isPending}
              onTopicChanged={() => {
                queryClient.invalidateQueries({ queryKey: profileKeys.topics() });
              }}
            />
          )}
        </div>
      </div>
    </MainLayout>
  );
}

function TagsView({
  tags,
  newTagName,
  setNewTagName,
  onAdd,
  isAdding,
  onDelete,
  isDeleting,
}: {
  tags: string[];
  newTagName: string;
  setNewTagName: (v: string) => void;
  onAdd: () => void;
  isAdding: boolean;
  onDelete: (name: string) => void;
  isDeleting: boolean;
}) {
  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h2 className="text-h4 font-semibold text-text-primary">兴趣标签</h2>
        <p className="mt-1 text-body-sm text-text-secondary">
          标签用于个性化推荐和认知匹配
        </p>
      </div>

      {/* 添加标签 */}
      <div className="mb-6 flex gap-2">
        <input
          type="text"
          value={newTagName}
          onChange={(e) => setNewTagName(e.target.value)}
          placeholder="输入新标签…"
          onKeyDown={(e) => e.key === 'Enter' && onAdd()}
          className="flex-1 rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
        <Button
          variant="outline"
          size="sm"
          onClick={onAdd}
          disabled={isAdding || !newTagName.trim()}
          leadingIcon={<Plus size={14} />}
        >
          添加
        </Button>
      </div>

      {/* 标签列表 */}
      {tags.length === 0 ? (
        <EmptyState
          icon={<Tag size={32} className="text-text-tertiary" />}
          title="暂无标签"
          description="添加您的兴趣标签，帮助系统更好地理解您"
        />
      ) : (
        <div className="space-y-2">
          {tags.map((tag) => (
            <div
              key={tag}
              className="flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3"
            >
              <span className="rounded bg-primary-100 px-3 py-1 text-body-sm font-medium text-primary">
                {tag}
              </span>
              <div className="ml-auto flex gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onDelete(tag)}
                  disabled={isDeleting}
                  leadingIcon={<Trash2 size={12} className="text-error" />}
                >
                  删除
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CognitionsView({
  cognitions,
  timeAgo,
  isLoading,
  newCognition,
  setNewCognition,
  onAdd,
  isAdding,
  pendingFollowUp,
  answerText,
  setAnswerText,
  onAnswer,
  isAnswering,
  onDelete,
  isDeleting,
  expandedLogs,
  toggleExpanded,
}: {
  cognitions: CognitionLog[];
  timeAgo: (dateStr: string) => string;
  isLoading: boolean;
  newCognition: string;
  setNewCognition: (v: string) => void;
  onAdd: () => void;
  isAdding: boolean;
  pendingFollowUp: CognitionFollowUp | null;
  answerText: string;
  setAnswerText: (v: string) => void;
  onAnswer: () => void;
  isAnswering: boolean;
  onDelete: (cogId: string) => void;
  isDeleting: boolean;
  expandedLogs: Record<string, boolean>;
  toggleExpanded: (id: string) => void;
}) {
  if (isLoading) {
    return (
      <div className="flex h-40 items-center justify-center">
        <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <polyline points="23 4 23 10 17 10" />
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
        </svg>
      </div>
    );
  }

  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h2 className="text-h4 font-semibold text-text-primary">沉淀记录</h2>
        <p className="mt-1 text-body-sm text-text-secondary">
          一次沉淀同时留下过程、经历、经验与认知——不只是蒸馏成观点。AI 追问会帮你把碎片逼成可复用结构。
        </p>
      </div>

      {/* 录入区（缺陷 #39：此前无任何录入入口） */}
      <div className="mb-6 rounded-lg border border-border bg-surface p-4">
        <label
          htmlFor="cognition-input"
          className="mb-2 block text-body-sm font-medium text-text-secondary"
        >
          新增认知记录
        </label>
        <textarea
          id="cognition-input"
          value={newCognition}
          onChange={(e) => setNewCognition(e.target.value)}
          placeholder="写下一段经历、过程、方法或观点——四层都会被保留…"
          rows={4}
          maxLength={10000}
          className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <span className="text-caption text-text-tertiary">
            {newCognition.length}/10000（后端限制 1–10000 字）
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={onAdd}
            disabled={isAdding || !newCognition.trim()}
            isLoading={isAdding}
            leadingIcon={<Plus size={14} />}
          >
            记录
          </Button>
        </div>
      </div>

      {/* AI 追问：创建或回答后由后端下发 */}
      {pendingFollowUp && (
        <div className="mb-6 rounded-lg border border-border bg-primary-50 p-4">
          <div className="mb-2 flex items-center gap-2 text-body-sm font-medium text-text-primary">
            <MessageSquare size={14} className="text-primary" />
            AI 追问（{pendingFollowUp.roundsUsed}/{pendingFollowUp.maxRounds}）
          </div>
          <p className="mb-3 text-body-sm text-text-secondary">{pendingFollowUp.question}</p>
          <div className="flex gap-2">
            <input
              type="text"
              value={answerText}
              onChange={(e) => setAnswerText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && onAnswer()}
              placeholder="回答追问…"
              maxLength={2000}
              className="flex-1 rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <Button
              variant="solid"
              size="sm"
              onClick={onAnswer}
              disabled={isAnswering || !answerText.trim()}
              isLoading={isAnswering}
              leadingIcon={<Send size={14} />}
            >
              提交
            </Button>
          </div>
        </div>
      )}

      {cognitions.length === 0 ? (
        <EmptyState
          icon={<Brain size={32} className="text-text-tertiary" />}
          title="暂无认知记录"
          description="在上方写下第一条认知，AI 会生成追问帮你深入"
        />
      ) : (
        <div className="space-y-4">
          {cognitions.map((log) => {
            const rounds = log.followUpTranscript ?? [];
            const isExpanded = !!expandedLogs[log.id];
            const layers = parseCognitionLayers(log.aiExtra);
            const showLayers = hasAnyLayer(layers);
            return (
              <div
                key={log.id}
                className="rounded-lg border border-border bg-surface p-4"
              >
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="rounded bg-primary-100 px-2 py-0.5 text-caption text-primary">
                    {CATEGORY_LABELS[log.category] ?? log.category}
                  </span>
                  <span className="rounded bg-surface-hover px-2 py-0.5 text-caption text-text-secondary">
                    {DOMAIN_LABELS[log.domain] ?? log.domain}
                  </span>
                  {log.confirmedAt ? (
                    <span className="rounded bg-success-50 px-2 py-0.5 text-caption text-success">已确认</span>
                  ) : (
                    <span className="rounded bg-warning-50 px-2 py-0.5 text-caption text-warning-700">待确认</span>
                  )}
                  <span className="rounded bg-info-100 px-2 py-0.5 text-caption text-info-700">
                    {log.followUpRounds} 追问
                  </span>
                  <div className="ml-auto">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => onDelete(log.id)}
                      disabled={isDeleting}
                      leadingIcon={<Trash2 size={12} className="text-error" />}
                    >
                      删除
                    </Button>
                  </div>
                </div>

                <p className="whitespace-pre-wrap text-body-sm text-text-secondary">{log.content}</p>

                {showLayers && (
                  <div className="mt-3 border-t border-border pt-3">
                    <CognitionLayersPanel layers={layers} category={log.category} compact />
                  </div>
                )}

                <div className="mt-2 flex items-center gap-3 text-caption text-text-tertiary">
                  <span>{timeAgo(log.createdAt)}</span>
                  {log.vectorId && <span>已向量化</span>}
                  {rounds.length > 0 && (
                    <button
                      className="text-primary hover:underline"
                      onClick={() => toggleExpanded(log.id)}
                    >
                      {isExpanded ? '收起过程对话' : `展开过程对话（${rounds.length}）`}
                    </button>
                  )}
                </div>

                {isExpanded && rounds.length > 0 && (
                  <div className="mt-3 space-y-2 border-t border-border pt-3">
                    <p className="text-caption font-medium text-text-tertiary">过程 · 追问记录</p>
                    {rounds.map((round, idx) => (
                      <div
                        key={`${log.id}-${idx}`}
                        className={cn(
                          'rounded px-3 py-2 text-body-sm',
                          round.role === 'assistant'
                            ? 'bg-primary-50 text-text-primary'
                            : 'bg-surface-hover text-text-secondary'
                        )}
                      >
                        <span className="mr-2 text-caption text-text-tertiary">
                          {round.role === 'assistant' ? 'AI' : '我'}
                        </span>
                        {round.content}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TopicsView({
  topics,
  isLoading,
  cognitions,
  newTitle,
  setNewTitle,
  onCreateTitle,
  isCreating,
  onTopicChanged,
}: {
  topics: import('@/types').CognitionTopic[];
  isLoading: boolean;
  cognitions: CognitionLog[];
  newTitle: string;
  setNewTitle: (v: string) => void;
  onCreateTitle: () => void;
  isCreating: boolean;
  onTopicChanged: () => void;
}) {
  if (isLoading) {
    return (
      <div className="flex h-40 items-center justify-center">
        <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <polyline points="23 4 23 10 17 10" />
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
        </svg>
      </div>
    );
  }

  return (
    <div className="max-w-4xl">
      <div className="mb-6 flex items-end justify-between gap-3">
        <div>
          <h2 className="text-h4 font-semibold text-text-primary">主题册</h2>
          <p className="mt-1 text-body-sm text-text-secondary">
            把零散认知碎片归并成有序结构，碎片 ≥ 3 即自动标记为"已成型"。
          </p>
        </div>
        <div className="flex w-full max-w-sm gap-2">
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && newTitle.trim() && onCreateTitle()}
            placeholder="新主题名，如：我对 AI 无法替代人类的看法"
            maxLength={120}
            className="flex-1 rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          <Button
            variant="outline"
            size="sm"
            leadingIcon={<Plus size={14} />}
            isLoading={isCreating}
            disabled={!newTitle.trim()}
            onClick={onCreateTitle}
          >
            新建
          </Button>
        </div>
      </div>

      {topics.length === 0 ? (
        <EmptyState
          icon={<FolderArchive size={32} className="text-text-tertiary" />}
          title="暂无主题册"
          description="先新建一个主题，再把认知碎片归并进去"
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {topics.map((topic) => (
            <TopicCard key={topic.id} topic={topic} cognitions={cognitions} onMerged={onTopicChanged} />
          ))}
        </div>
      )}
    </div>
  );
}

ProfilePage.displayName = 'ProfilePage';

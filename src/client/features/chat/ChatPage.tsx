import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, Plus, ExternalLink, MessageSquareText, FileText, BookMarked } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/app/layout/AppShell';
import { Button, EmptyState, Spinner, Badge, PageHeader, Panel, ConversationLayout } from '@/ui';
import { useKbStore } from '@/shared/stores';
import { chatApi, costApi, kbApi } from '@/shared/api';
import { chatKeys, kbKeys } from '@/shared/api/queryKeys';
import { ROUTES } from '@/shared/constants/routes';
import { cn } from '@/shared/utils/cn';
import type { ChatMessage } from '@/shared/types';
import { CostConfirmDialog } from '@/shared/components';

function Bubble({
  message,
  onSource,
}: {
  message: ChatMessage;
  onSource?: (s: NonNullable<ChatMessage['sources']>[number]) => void;
}) {
  const isUser = message.role === 'user';
  return (
    <article className={cn('flex gap-3', isUser && 'flex-row-reverse')}>
      <div
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-caption font-semibold shadow-paper-1',
          isUser ? 'bg-primary text-fg-on-solid' : 'bg-surface-raised border border-border text-text-secondary',
        )}
        aria-hidden="true"
      >
        {isUser ? '你' : 'AI'}
      </div>
      <div
        className={cn(
          'max-w-[78%] rounded-xl border px-4 py-3 shadow-paper-1',
          isUser
            ? 'border-primary/25 bg-primary text-fg-on-solid'
            : 'paper-card border-border text-text',
        )}
      >
        <div className="whitespace-pre-wrap text-body-sm leading-relaxed">{message.content}</div>
        {message.sources && message.sources.length > 0 && (
          <div className="mt-3 border-t border-divider pt-2.5">
            <div className="mb-1.5 text-caption font-medium text-text-tertiary">
              引用来源（{message.sources.length}）
            </div>
            <div className="flex flex-col gap-1">
              {message.sources.map((s, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onSource?.(s)}
                  className="pressable flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-caption text-text-secondary hover:bg-surface-hover"
                >
                  <span className="rounded bg-primary-50 px-1.5 font-medium text-primary-800 tabular-nums">
                    [{i + 1}]
                  </span>
                  <span className="min-w-0 flex-1 truncate">{s.relPath}</span>
                  <span className="font-mono text-[10px] text-text-muted tabular-nums">
                    {s.score.toFixed(3)}
                  </span>
                  <ExternalLink className="h-3 w-3 shrink-0 text-text-muted" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

export function ChatPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { currentKbId, currentKbName } = useKbStore();
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [sessionId, setSessionId] = useState(searchParams.get('session') ?? '');
  const [showCost, setShowCost] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const sessionLock = useRef(false);

  const { data: kbDetail } = useQuery({
    queryKey: kbKeys.detail(currentKbId!),
    queryFn: () => kbApi.get(currentKbId!),
    enabled: !!currentKbId,
  });

  useEffect(() => {
    if (!currentKbId || sessionId || sessionLock.current) return;
    sessionLock.current = true;
    void chatApi
      .createSession(currentKbId, {})
      .then((r) => {
        setSessionId(r.sessionId);
        setSearchParams({ session: r.sessionId }, { replace: true });
      })
      .catch(() => {
        sessionLock.current = false;
      });
  }, [currentKbId, sessionId, setSearchParams]);

  const { data: history, isLoading } = useQuery({
    queryKey: chatKeys.history(currentKbId!, sessionId),
    queryFn: () => chatApi.getHistory(currentKbId!, sessionId),
    enabled: !!currentKbId && !!sessionId,
  });

  const messages = useMemo(() => history ?? [], [history]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  const askMutation = useMutation({
    mutationFn: async (question: string) => {
      if (!currentKbId) throw new Error('未选择知识库');
      return chatApi.ask(currentKbId, { question, sessionId });
    },
    onSuccess: () => {
      setInput('');
      queryClient.invalidateQueries({ queryKey: chatKeys.history(currentKbId!, sessionId) });
    },
    onError: (e: Error) => toast.error(e.message || '提问失败'),
  });

  const send = () => {
    const q = input.trim();
    if (!q || askMutation.isPending) return;
    void costApi
      .estimate({ text: q })
      .then((est) => {
        if (est.estimatedTotalTokens > 2000) setShowCost(true);
        else askMutation.mutate(q);
      })
      .catch(() => askMutation.mutate(q));
  };

  // 引用侧栏只消费真实检索结果，不造占位数据
  const lastSources = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m?.role === 'assistant' && m.sources?.length) return m.sources;
    }
    return [];
  }, [messages]);

  const kbLabel = currentKbName ?? kbDetail?.name ?? '当前知识库';

  return (
    <AppShell
      header={
        <>
          <span className="text-body-sm text-text-secondary">{kbLabel}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              sessionLock.current = false;
              setSessionId('');
              setSearchParams({}, { replace: true });
            }}
            leadingIcon={<Plus className="h-3.5 w-3.5" />}
          >
            新会话
          </Button>
        </>
      }
      statusReadings={{ monitoring: askMutation.isPending ? 1 : 0 }}
    >
      <ConversationLayout
        header={
          <PageHeader
            eyebrow="检索问答"
            title="向知识库提问"
            description={`基于「${kbLabel}」做向量检索，回答附带真实引用；检索不到会明确说明。`}
            metrics={[
              { label: '本轮消息', value: messages.length },
              { label: '引用块', value: lastSources.length },
              { label: '会话状态', value: sessionId ? '已连接' : '准备中' },
            ]}
          />
        }
        messages={
          <div ref={listRef} className="flex flex-col gap-5">
            {isLoading ? (
              <div className="flex h-32 items-center justify-center">
                <Spinner />
              </div>
            ) : messages.length === 0 ? (
              <EmptyState
                eyebrow="检索问答"
                icon={<MessageSquareText />}
                title="向知识库提问"
                description="问题会被切分、向量检索并拼装上下文，回答里会标注引用了哪些文档。"
                steps={[
                  { label: '输入一个问题', hint: '例如：这份材料里关于架构的决策是什么？' },
                  { label: '查看带引用的回答', hint: '点击引用可跳到工作台对应文档' },
                  { label: '继续追问', hint: '多轮上下文会真实进入模型，不会丢历史' },
                ]}
              />
            ) : (
              messages.map((m) => (
                <Bubble
                  key={m.id}
                  message={m}
                  onSource={(s) => {
                    if (s.docId) navigate(`${ROUTES.WORKSPACE}?path=${encodeURIComponent(s.relPath)}`);
                  }}
                />
              ))
            )}
            {askMutation.isPending && (
              <div className="paper-inset flex items-center gap-2 rounded-lg px-3 py-2 text-body-sm text-text-secondary">
                <Spinner className="h-4 w-4" /> 正在检索材料并生成回答…
              </div>
            )}
          </div>
        }
        composer={
          /* e2e 依赖：textarea 的直接父元素内必须有可点击的发送 button */
          <div className="flex items-end gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={2}
              placeholder="输入问题…"
              className="min-h-[56px] flex-1 resize-none rounded-lg border border-border bg-surface px-3.5 py-3 text-body-sm leading-relaxed text-text shadow-paper-1 outline-none placeholder:text-text-muted focus:border-primary focus:shadow-focus"
            />
            <Button
              onClick={send}
              disabled={!input.trim() || askMutation.isPending || !sessionId}
              isLoading={askMutation.isPending}
              className="h-[56px] w-[56px] shrink-0"
              aria-label="发送问题"
            >
              {!askMutation.isPending && <Send className="h-4 w-4" />}
            </Button>
          </div>
        }
        citationsRail={
          <div className="flex h-full flex-col gap-3 p-4">
            <div className="editorial-label text-caption">本轮引用</div>
            {lastSources.length === 0 ? (
              <EmptyState
                compact
                icon={<BookMarked />}
                title="暂无引用"
                description="发起一次提问后，命中的文档块会列在这里。"
              />
            ) : (
              <div className="flex flex-col gap-2">
                {lastSources.map((s, i) => (
                  <Panel key={i} flush className="rounded-lg">
                    <button
                      type="button"
                      onClick={() => {
                        if (s.docId) navigate(`${ROUTES.WORKSPACE}?path=${encodeURIComponent(s.relPath)}`);
                      }}
                      className="pressable flex w-full items-start gap-2 px-3 py-2.5 text-left"
                    >
                      <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body-sm text-text">{s.relPath}</span>
                        <span className="mt-1 flex items-center gap-2">
                          <Badge tone="melt">[{i + 1}]</Badge>
                          <span className="font-mono text-caption text-text-tertiary tabular-nums">
                            {s.score.toFixed(3)}
                          </span>
                        </span>
                      </span>
                    </button>
                  </Panel>
                ))}
              </div>
            )}
          </div>
        }
      />

      {showCost && (
        <CostConfirmDialog
          targetType="chat"
          estimatedCost="预估 token 较高"
          onConfirm={() => {
            setShowCost(false);
            askMutation.mutate(input.trim());
          }}
          onCancel={() => setShowCost(false)}
          isLoading={askMutation.isPending}
        />
      )}
    </AppShell>
  );
}

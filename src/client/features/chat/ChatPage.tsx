import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, Plus, Trash2, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/app/layout/AppShell';
import { Button, EmptyState, Spinner } from '@/ui';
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
    <div className={cn('flex gap-3', isUser && 'flex-row-reverse')}>
      <div
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-caption font-medium text-fg-on-solid',
          isUser ? 'bg-melt-600' : 'bg-ice-700'
        )}
      >
        {isUser ? '你' : 'AI'}
      </div>
      <div
        className={cn(
          'max-w-[75%] rounded-md border px-4 py-3',
          isUser
            ? 'border-melt-600/30 bg-melt-500 text-fg-on-solid'
            : 'border-border bg-surface-raised text-text'
        )}
      >
        <div className="whitespace-pre-wrap text-body-sm">{message.content}</div>
        {message.sources && message.sources.length > 0 && (
          <div className="mt-3 border-t border-border/60 pt-2">
            <div className="mb-1.5 text-caption text-text-tertiary">
              引用来源（{message.sources.length}）
            </div>
            <div className="space-y-1">
              {message.sources.map((s, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onSource?.(s)}
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-caption text-text-secondary hover:bg-surface-hover"
                >
                  <span className="rounded bg-melt-100 px-1 font-medium text-melt-800">
                    [{i + 1}]
                  </span>
                  <span className="flex-1 truncate">{s.relPath}</span>
                  <span className="font-mono text-[10px] text-text-muted">
                    {s.score.toFixed(3)}
                  </span>
                  <ExternalLink className="h-3 w-3 shrink-0 text-text-muted" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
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
      if (!currentKbId) throw new Error('未选择样方');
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

  return (
    <AppShell
      header={
        <>
          <span className="text-body-sm text-text-secondary">
            监测站 · {currentKbName ?? kbDetail?.name}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              sessionLock.current = false;
              setSessionId('');
              setSearchParams({}, { replace: true });
            }}
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            新会话
          </Button>
        </>
      }
      statusReadings={{ monitoring: askMutation.isPending ? 1 : 0 }}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div ref={listRef} className="min-h-0 flex-1 space-y-4 overflow-auto px-6 py-4">
          {isLoading ? (
            <div className="flex h-32 items-center justify-center">
              <Spinner />
            </div>
          ) : messages.length === 0 ? (
            <EmptyState
              title="向样方提问"
              description={`基于「${currentKbName ?? '当前样方'}」检索并给出带引用的回答；无答案会诚实拒答。`}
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
            <div className="flex items-center gap-2 text-body-sm text-text-tertiary">
              <Spinner className="h-4 w-4" /> 正在读取冻土样本…
            </div>
          )}
        </div>
        <div className="shrink-0 border-t border-border bg-surface p-3">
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
              className="min-h-[52px] flex-1 resize-none rounded-md border border-border bg-bg px-3 py-2 text-body-sm text-text outline-none focus:border-melt-400"
            />
            <Button
              onClick={send}
              disabled={!input.trim() || askMutation.isPending || !sessionId}
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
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

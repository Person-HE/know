import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ROUTES } from '@/constants/routes';
import { useKbStore } from '@/stores';
import { chatApi } from '@/api/chat';
import type { ChatMessage, ChatSession } from '@/types';
import { kbKeys, chatKeys } from '@/api/queryKeys';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { ReadonlyGuard } from '@/components/business/ReadonlyGuard/ReadonlyGuard';
import { CostConfirmDialog } from '@/components/business/CostConfirmDialog/CostConfirmDialog';
import { MessageSquareText, Plus, Send, StopCircle, Trash2, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import { cn } from '@/utils/cn';
import { notifyError } from '@/utils/notify';

interface MessageBubbleProps {
  message: ChatMessage;
  onSourceClick?: (source: NonNullable<ChatMessage['sources']>[number]) => void;
}

function MessageBubble({ message, onSourceClick }: MessageBubbleProps) {
  const isUser = message.role === 'user';

  return (
    <div className={cn(
      'flex gap-3',
      isUser && 'flex-row-reverse'
    )}>
      {/* 头像 */}
      <div className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white text-caption font-medium',
        isUser ? 'bg-primary' : 'bg-success'
      )}>
        {isUser ? '你' : 'AI'}
      </div>

      {/* 气泡 */}
      <div className={cn(
        'max-w-[70%] rounded-lg px-4 py-3',
        isUser
          ? 'bg-primary text-fg-on-solid'
          : 'bg-surface-raised border border-border text-text-primary'
      )}>
        {/* 消息内容 */}
        <div className={cn(
          'text-body-sm whitespace-pre-wrap',
          !isUser && 'prose prose-sm max-w-none'
        )}>
          {message.content}
        </div>

        {/* 引用来源 */}
        {message.sources && message.sources.length > 0 && (
          <div className="mt-3 border-t border-border/50 pt-3">
            <div className="mb-2 text-caption font-medium text-text-tertiary">
              引用来源（{message.sources.length}）
            </div>
            <div className="space-y-1.5">
              {message.sources.map((source, idx) => (
                <button
                  key={idx}
                  className={cn(
                    'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-caption transition-colors',
                    'hover:bg-surface-hover text-text-secondary'
                  )}
                  onClick={() => onSourceClick?.(source)}
                >
                  <span className="shrink-0 rounded bg-primary-100 px-1.5 py-0.5 text-caption text-primary font-medium">
                    [{idx + 1}]
                  </span>
                  <span className="flex-1 truncate">{source.relPath}</span>
                  <span className="shrink-0 text-text-tertiary">
                    相似度 {source.score.toFixed(3)}
                  </span>
                  <ExternalLink size={12} className="shrink-0 text-text-tertiary" />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Token 用量 */}
        {message.usage && (
          <div className="mt-2 text-caption text-text-tertiary">
            消耗 {message.usage.totalTokens} tokens
            {message.usage.costUsd != null && ` (¥${(message.usage.costUsd * 7).toFixed(4)})`}
          </div>
        )}
      </div>
    </div>
  );
}

/** 与后端 askSchema 的 query.max(4000) 对齐（此前计数器显示 2000 且不拦截，缺陷 #17） */
const MAX_QUERY_LEN = 4000;

export function ChatPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { currentKbId, currentKbName, isReadonly } = useKbStore();
  const queryClient = useQueryClient();

  // 名称兜底：后端详情未回写前不渲染字面量 null（缺陷 #15）
  const kbLabel = currentKbName ?? (currentKbId ? '当前知识库' : '未选择知识库');

  // 状态
  const [sessionId, setSessionId] = useState<string | null>(
    searchParams.get('session') ?? null
  );
  const [inputValue, setInputValue] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [showCostConfirm, setShowCostConfirm] = useState(false);
  const [estimatedCost, setEstimatedCost] = useState<string>('');
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  /** 引用详情面板当前选中的引用（缺陷 P3-2：原为静态占位，现接入真实内容渲染） */
  type SourceRef = NonNullable<ChatMessage['sources']>[number];
  const [activeCitation, setActiveCitation] = useState<SourceRef | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** 提交暂存的原文：handleSubmit 会立即清空 inputValue，成本确认后需用它重新发送 */
  const pendingTextRef = useRef<string>('');
  /** 同步去重锁：防止 estimate→confirm 链路中重复触发发送（避免双 POST /ask） */
  const submittingRef = useRef(false);
  /** 会话初始化去重：避免 StrictMode 下重复 createSession 产生孤儿会话 */
  const sessionInitRef = useRef(false);

  // 创建或复用会话
  useEffect(() => {
    if (!currentKbId || sessionInitRef.current) return;
    if (!sessionId) {
      sessionInitRef.current = true;
      // 创建新会话
      chatApi.createSession(currentKbId).then((data) => {
        setSessionId(data.sessionId);
        navigate(`${ROUTES.CHAT}?session=${data.sessionId}`, { replace: true });
      }).catch(() => {
        sessionInitRef.current = false; // 失败后允许重试
      });
    }
  }, [currentKbId, sessionId]); // 依赖 sessionId：清空会话（sessionId→null）后重建新会话

  // 查询会话历史
  const { data: messages = [], isLoading, refetch } = useQuery({
    // 注意：queryKey 必须用 String(currentKbId)，与 setQueryData / getHistory 保持一致，
    // 否则 number 与 string 键不一致会导致 onSuccess 注入的消息写进另一个缓存槽、UI 读不到。
    queryKey: chatKeys.history(String(currentKbId), sessionId!),
    queryFn: async () => {
      if (!currentKbId || !sessionId) return [];
      return await chatApi.getHistory(String(currentKbId), sessionId!);
    },
    enabled: !!currentKbId && !!sessionId,
  });

  // 查询会话列表（真实后端接口）
  const { data: sessionListData, isLoading: sessionsLoading } = useQuery({
    queryKey: chatKeys.sessionsList(String(currentKbId)),
    queryFn: () => chatApi.listSessions(String(currentKbId), { page: 1, pageSize: 100 }),
    enabled: !!currentKbId,
  });
  // 兼容旧 key，避免已缓存数据导致 UI 抖动
  const { data: _sessionsStub } = useQuery<ChatSession[]>({
    queryKey: chatKeys.sessions(String(currentKbId)),
    queryFn: async () => {
      if (!currentKbId) return [];
      return [];
    },
    enabled: false, // 不自动执行，仅保留 key 一致性
  });
  const sessions: ChatSession[] = sessionListData?.items ?? [];

  // 滚动到底部
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // 自动调整 textarea 高度
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 160)}px`;
    }
  }, [inputValue]);

  // 成本预估
  const estimateMutation = useMutation({
    mutationFn: async (text: string) => {
      const res = await chatApi.costEstimate({ text });
      return res;
    },
  });

  // 发送消息
  const sendMutation = useMutation({
    mutationFn: async (text: string) => {
      if (!currentKbId || !sessionId) throw new Error('缺少参数');
      // 必须透传 sessionId，否则后端为本次问答生成随机 sessionId，消息无法按会话加载
      return chatApi.ask(currentKbId, { question: text, sessionId });
    },
    onSuccess: (data) => {
      // 添加消息到本地状态
      const assistantMessage: ChatMessage = {
        id: `msg-${Date.now()}`,
        sessionId: sessionId ?? '',
        role: 'assistant',
        content: data.answer,
        createdAt: new Date().toISOString(),
        sources: data.sources,
        usage: data.usage,
      };
      queryClient.setQueryData(
        chatKeys.history(String(currentKbId), sessionId!),
        (old: ChatMessage[] = []) => [...old, assistantMessage]
      );
      setInputValue('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    },
    onError: (err) => {
      // 至少给出失败反馈，避免 504/超时等场景下用户只见弹窗消失、毫无提示
      notifyError(err, 'AI 问答失败，请稍后重试');
    },
    onSettled: () => {
      setIsGenerating(false);
      submittingRef.current = false;
    },
  });

  const handleSubmit = useCallback(() => {
    if (!inputValue.trim() || isGenerating || submittingRef.current || !currentKbId) return;
    submittingRef.current = true;
    setIsGenerating(true);

    const text = inputValue.trim();
    pendingTextRef.current = text;
    setInputValue('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }

    // 先添加用户消息
    const userMessage: ChatMessage = {
      id: `msg-${Date.now()}`,
      sessionId: sessionId ?? '',
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    queryClient.setQueryData(
      chatKeys.history(String(currentKbId), sessionId!),
      (old: ChatMessage[] = []) => [...old, userMessage]
    );

    // 预估成本
    estimateMutation.mutate(text, {
      onSuccess: (data) => {
        const costStr = data.estimatedTotalTokens > 1000
          ? `${(data.estimatedTotalTokens / 1000).toFixed(1)}K tokens`
          : `${data.estimatedTotalTokens} tokens`;
        setEstimatedCost(costStr);
        setShowCostConfirm(true);
      },
      onError: () => {
        // 直接发送
        sendMutation.mutate(text);
      },
    });
  }, [inputValue, isGenerating, currentKbId, sessionId, queryClient, sendMutation, estimateMutation]);

  const handleConfirmSend = useCallback(() => {
    setShowCostConfirm(false);
    // inputValue 已在 handleSubmit 中清空，必须使用提交时暂存的原文
    if (sendMutation.isPending) return;
    sendMutation.mutate(pendingTextRef.current);
  }, [sendMutation]);

  const handleClearSession = useCallback((e: React.MouseEvent, sid: string) => {
    e.stopPropagation();
    if (!currentKbId || !sid) return;
    chatApi.clearSession(currentKbId, sid).then(() => {
      queryClient.invalidateQueries({ queryKey: chatKeys.history(String(currentKbId), sid) });
      queryClient.invalidateQueries({ queryKey: chatKeys.sessionsList(String(currentKbId)) });
      if (sessionId === sid) {
        setSessionId(null);
        sessionInitRef.current = false; // 允许会话创建 effect 为当前会话重建新会话
        navigate(ROUTES.CHAT, { replace: true });
      }
    }).catch(() => notifyError(new Error('清空会话失败，请稍后重试'), '清空会话失败'));
  }, [currentKbId, sessionId, navigate, queryClient]);

  const handleNewSession = useCallback(() => {
    if (!currentKbId) return;
    chatApi.createSession(currentKbId).then((data) => {
      setSessionId(data.sessionId);
      navigate(`${ROUTES.CHAT}?session=${data.sessionId}`, { replace: true });
      queryClient.invalidateQueries({ queryKey: chatKeys.sessionsList(String(currentKbId)) });
    });
  }, [currentKbId, navigate, queryClient]);

  const handleSourceClick = useCallback((source: { docId: string; relPath: string }) => {
    // 从引用详情面板跳转到 workspace 并定位到文件
    navigate(`${ROUTES.WORKSPACE}?path=${encodeURIComponent(source.relPath)}`);
  }, [navigate]);

  /** 点击消息中的引用来源 → 在右侧详情面板展示片段详情 */
  const handleSelectSource = useCallback((source: NonNullable<ChatMessage['sources']>[number]) => {
    setActiveCitation(source);
  }, []);

  const handleStop = useCallback(() => {
    setIsGenerating(false);
    sendMutation.reset();
  }, [sendMutation]);

  if (!currentKbId) {
    return (
      <MainLayout
        header={
          <div className="flex items-center gap-4">
            <span className="text-body font-medium text-text-primary">AI 问答</span>
          </div>
        }
      >
        <EmptyState
          icon={<MessageSquareText size={32} className="text-text-tertiary" />}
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
        <div className="flex h-full items-center gap-4">
          <span className="text-body font-medium text-text-primary">AI 问答</span>
          <span className="text-caption text-text-tertiary">{kbLabel}</span>
        </div>
      }
      sidebar={
        <div className="flex h-full flex-col">
          <div className="border-b border-border p-3">
            <ReadonlyGuard disabled={isReadonly}>
              <Button
                variant="outline"
                size="sm"
                isFullWidth
                onClick={handleNewSession}
                leadingIcon={<Plus size={14} />}
              >
                新建会话
              </Button>
            </ReadonlyGuard>
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            {sessionsLoading ? (
              <div className="py-8 text-center">
                <svg className="mx-auto h-5 w-5 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <polyline points="23 4 23 10 17 10" />
                  <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
                </svg>
              </div>
            ) : sessions.length === 0 ? (
              <div className="py-8 text-center text-caption text-text-tertiary">
                暂无会话记录
              </div>
            ) : (
              <div className="space-y-0.5">
                {sessions.map((session) => {
                  const isActive = session.id === sessionId;
                  const title = session.title?.trim()
                    ? session.title.slice(0, 60)
                    : `会话 ${new Date(session.updatedAt).toLocaleDateString()}`;
                  return (
                    <div
                      key={session.id}
                      className={cn(
                        'group flex items-center gap-1.5 rounded px-2 py-2 text-left transition-colors',
                        isActive ? 'bg-primary-50 text-primary font-medium' : 'hover:bg-surface-hover text-text-secondary',
                      )}
                      onClick={() => {
                        setSessionId(session.id);
                        // 切换会话时同步 URL，避免刷新/分享丢失当前上下文（缺陷 P2-2）
                        navigate(`${ROUTES.CHAT}?session=${session.id}`, { replace: true });
                      }}
                    >
                      <MessageSquareText size={14} className="shrink-0 opacity-60" />
                      <span className="flex-1 truncate text-body-sm">{title}</span>
                      <span className="shrink-0 text-[10px] text-text-tertiary">{session.messageCount} 条</span>
                      <button
                        type="button"
                        className={cn(
                          'shrink-0 rounded p-0.5 opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive',
                          'group-hover:opacity-100',
                          isActive && 'opacity-60',
                        )}
                        title="清空此会话"
                        onClick={(e) => handleClearSession(e, session.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      }
      aside={
        <div className="flex h-full flex-col overflow-hidden p-4">
          <div className="text-body font-medium text-text-primary">引用详情</div>
          {activeCitation ? (
            <div className="mt-3 flex flex-1 flex-col gap-3 overflow-y-auto">
              <div className="rounded-md border border-border bg-surface p-3">
                <div className="truncate text-caption font-medium text-text-primary">
                  {activeCitation.relPath}
                </div>
                <div className="mt-1 text-caption text-text-tertiary">
                  相似度 {activeCitation.score.toFixed(3)}
                </div>
              </div>
              <blockquote className="rounded-md border-l-2 border-primary bg-surface-raised p-3 text-body-sm text-text-secondary">
                {activeCitation.chunk?.trim() ? (
                  activeCitation.chunk
                ) : (
                  <span className="text-text-tertiary">（历史消息未保存引用片段，可在知识库中打开原文查看）</span>
                )}
              </blockquote>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSourceClick(activeCitation)}
              >
                <ExternalLink size={14} className="shrink-0" />
                在知识库中打开
              </Button>
            </div>
          ) : (
            <div className="mt-3 text-caption text-text-tertiary">
              点击消息中的引用来源后，此处将显示详细内容
            </div>
          )}
        </div>
      }
      statusbar={
        <div className="flex h-full items-center gap-4 text-caption text-text-tertiary">
          <span className="text-text-secondary">{kbLabel}</span>
          <span>{messages.length} 条消息</span>
          {/* 主轴节拍：生成中 ⇢ 运转 */} 
          <span className="hidden items-center gap-1.5 font-mono text-[10px] sm:flex">
            <span
              className={cn(
                'inline-block h-2 w-2 rounded-full border border-chip',
                isGenerating && 'animate-pulse bg-chip'
              )}
              style={{ animationDuration: isGenerating ? '0.7s' : undefined }}
            />
            <span className="tabular-nums">
              {isGenerating ? 'SPINDLE RUN · FEED' : 'SPINDLE IDLE'}
            </span>
          </span>
        </div>
      }
    >
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* 消息列表 */}
        <div className="flex-1 overflow-y-auto p-4">
          {isLoading ? (
            <div className="flex h-full items-center justify-center">
              <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
              </svg>
            </div>
          ) : messages.length === 0 ? (
            <EmptyState
              icon={<MessageSquareText size={32} className="text-text-tertiary" />}
              title={`开始向《${kbLabel}》提问`}
              description="提出关于知识库内容的问题，AI 将为您检索并回答"
              className="py-20"
            />
          ) : (
            <div className="space-y-4">
              {messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  onSourceClick={handleSelectSource}
                />
              ))}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* 输入框 */}
        <div className="shrink-0 border-t border-border bg-surface p-4">
          <div className="flex items-end gap-3">
            <div className="flex-1 rounded-md border border-border bg-bg p-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
              <textarea
                ref={textareaRef}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder="向当前知识库提问…"
                className="h-full w-full resize-none border-0 bg-transparent text-body text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-0"
                rows={2}
                maxLength={MAX_QUERY_LEN}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                disabled={isGenerating}
              />
              <div className="mt-1 flex items-center justify-end text-caption text-text-tertiary">
                <span>{inputValue.length}/{MAX_QUERY_LEN}</span>
              </div>
            </div>
            <div className="flex shrink-0 flex-col gap-2">
              {isGenerating ? (
                <Button
                  variant="outline"
                  size="md"
                  onClick={handleStop}
                  aria-label="停止生成"
                >
                  <StopCircle size={16} className="shrink-0" />
                </Button>
              ) : (
                <Button
                  variant="solid"
                  size="md"
                  onClick={handleSubmit}
                  disabled={!inputValue.trim() || isGenerating || isReadonly}
                  aria-label="发送"
                >
                  <Send size={16} className="shrink-0" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 成本确认对话框 */}
      {showCostConfirm && (
        <CostConfirmDialog
          targetType="chat"
          estimatedCost={estimatedCost}
          onConfirm={handleConfirmSend}
          onCancel={() => setShowCostConfirm(false)}
          isLoading={false}
        />
      )}
    </MainLayout>
  );
}

ChatPage.displayName = 'ChatPage';

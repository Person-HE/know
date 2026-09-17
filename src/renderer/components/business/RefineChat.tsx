import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Send, Wand2, X } from 'lucide-react';
import { profileApi } from '@/api/profile';
import { profileKeys } from '@/api/queryKeys';
import { Button } from '@/components/ui/Button/Button';
import { CognitionPrelude } from './CognitionPrelude';
import { CATEGORY_LABELS, DOMAIN_LABELS } from './cognitionLabels';
import type { CognitionGoal, CognitionDraft } from '@/types';

interface Msg {
  role: 'assistant' | 'user';
  content: string;
}

/**
 * 追问器对话（M9）：对一条已唤醒的认知（cogId）逐轮 refine。
 * 分步逼 boundary/evidence/phrasing，可中途"直接收拢"产出草稿 → CognitionPrelude。
 */
export function RefineChat({
  cogId,
  initialQuestion,
  category,
  domain,
  onClose,
  onSettled,
}: {
  cogId: string;
  initialQuestion: string;
  category?: string;
  domain?: string;
  onClose?: () => void;
  onSettled?: () => void;
}) {
  const [messages, setMessages] = useState<Msg[]>([{ role: 'assistant', content: initialQuestion }]);
  const [answer, setAnswer] = useState('');
  const [goal, setGoal] = useState<Exclude<CognitionGoal, 'done'>>('boundary');
  const [draft, setDraft] = useState<CognitionDraft | null>(null);
  const queryClient = useQueryClient();

  const refineMutation = useMutation({
    mutationFn: async () =>
      profileApi.refine({ cogId, answer, goal }),
    onSuccess: (r) => {
      setAnswer('');
      if (r.draft) {
        setDraft(r.draft);
      } else if (r.nextQuestion) {
        setMessages((cur) => [
          ...cur,
          { role: 'user', content: answer },
          { role: 'assistant', content: r.nextQuestion! },
        ]);
      } else {
        // 既无草稿也无下一问：保留用户消息结束
        setMessages((cur) => [...cur, { role: 'user', content: answer }]);
      }
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '追问失败'),
  });

  const finishMutation = useMutation({
    mutationFn: async () => profileApi.refine({ cogId, answer: '(直接收拢)', goal: 'done' }),
    onSuccess: (r) => {
      if (r.draft) setDraft(r.draft);
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '收拢失败'),
  });

  const handleSettled = () => {
    queryClient.invalidateQueries({ queryKey: profileKeys.cognitions() });
    queryClient.invalidateQueries({ queryKey: profileKeys.coverage() });
    onSettled?.();
  };

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="text-body-sm font-semibold text-text-primary">沉淀追问（逼出过程/经历/经验与观点边界）</p>
          {category && domain && (
            <p className="mt-0.5 text-caption text-text-tertiary">
              {CATEGORY_LABELS[category as keyof typeof CATEGORY_LABELS] ?? category} ·{' '}
              {DOMAIN_LABELS[domain as keyof typeof DOMAIN_LABELS] ?? domain}
            </p>
          )}
        </div>
        {onClose && (
          <Button variant="ghost" size="xs" leadingIcon={<X size={12} />} onClick={onClose}>
            关闭
          </Button>
        )}
      </div>

      {/* 对话流 */}
      <div className="mb-3 max-h-64 space-y-2 overflow-y-auto">
        {messages.map((m, i) => (
          <div
            key={i}
            className={`rounded px-3 py-2 text-body-sm ${
              m.role === 'assistant' ? 'bg-primary-50 text-text-primary' : 'bg-surface-hover text-text-secondary'
            }`}
          >
            <span className="mr-2 text-caption text-text-tertiary">
              {m.role === 'assistant' ? 'AI' : '我'}
            </span>
            {m.content}
          </div>
        ))}
      </div>

      {draft ? (
        <CognitionPrelude draft={draft} onSettled={handleSettled} />
      ) : (
        <div className="space-y-2">
          <div className="flex gap-1.5">
            {(['boundary', 'evidence', 'phrasing'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGoal(g)}
                className={`rounded-full border px-3 py-1 text-caption transition-colors ${
                  goal === g
                    ? 'border-primary bg-primary text-fg-on-solid'
                    : 'border-border bg-surface text-text-secondary hover:border-primary/50'
                }`}
              >
                {g === 'boundary' ? '追边界' : g === 'evidence' ? '追依据' : '追表达'}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && answer.trim() && !refineMutation.isPending && refineMutation.mutate()}
              placeholder="回答上一条提问…"
              maxLength={2000}
              className="flex-1 rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <Button
              variant="solid"
              size="sm"
              leadingIcon={<Send size={14} />}
              isLoading={refineMutation.isPending}
              disabled={!answer.trim()}
              onClick={() => refineMutation.mutate()}
            >
              提交
            </Button>
            <Button
              variant="outline"
              size="sm"
              leadingIcon={<Wand2 size={14} />}
              isLoading={finishMutation.isPending}
              onClick={() => finishMutation.mutate()}
              title="跳过剩余追问，直接提炼成草稿"
            >
              直接收拢
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
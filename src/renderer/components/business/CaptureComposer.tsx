import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Sparkles } from 'lucide-react';
import { profileApi } from '@/api/profile';
import { profileKeys } from '@/api/queryKeys';
import { Button } from '@/components/ui/Button/Button';
import { CATEGORY_LABELS, DOMAIN_LABELS } from './cognitionLabels';
import type { CognitionCategory, CognitionDomain } from '@/types';

export interface CaptureHit {
  cogId: string;
  question: string;
  category: CognitionCategory;
  domain: CognitionDomain;
}

/**
 * 线索唤醒入口（M9）：贴一段经历/痕迹 → capture → 进入追问对话。
 * 命中后把 traceId 与引导问题上报给宿主（进入 RefineChat）。
 */
export function CaptureComposer({
  hint,
  onHinted,
  disabled,
}: {
  hint?: { category: string; domain: string } | null;
  onHinted: (hit: CaptureHit) => void;
  disabled?: boolean;
}) {
  const [clue, setClue] = useState('');
  const queryClient = useQueryClient();

  const captureMutation = useMutation({
    mutationFn: async () => profileApi.capture({ clue }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: profileKeys.coverage() });
      setClue('');
      onHinted({ cogId: r.traceId, question: r.question, category: r.category, domain: r.domain });
      toast.success('已唤醒引导问题');
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '唤醒失败'),
  });

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="mb-2 flex items-center gap-2 text-body-sm font-medium text-text-primary">
        <Sparkles size={14} className="text-primary" />
        {hint ? (
          <span>
            发现空白 · {CATEGORY_LABELS[hint.category as CognitionCategory] ?? hint.category} /{' '}
            {DOMAIN_LABELS[hint.domain as CognitionDomain] ?? hint.domain} —— 贴一段相关经历开始沉淀：
          </span>
        ) : (
          <span>从一段经历/痕迹开始沉淀你的认知</span>
        )}
      </div>
      <textarea
        value={clue}
        onChange={(e) => setClue(e.target.value)}
        placeholder="例如：上个月我带团队把接口吞吐提升了 3 倍，我当时是怎么判断瓶颈的…"
        rows={3}
        maxLength={4000}
        className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-body text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
      />
      <div className="mt-2 flex items-center justify-end gap-3">
        <span className="text-caption text-text-tertiary">{clue.length}/4000</span>
        <Button
          variant="solid"
          size="sm"
          isLoading={captureMutation.isPending}
          disabled={disabled || !clue.trim()}
          onClick={() => captureMutation.mutate()}
        >
          唤醒引导
        </Button>
      </div>
    </div>
  );
}
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, FileWarning, Trash2 } from 'lucide-react';
import { profileApi } from '@/api/profile';
import { profileKeys } from '@/api/queryKeys';
import { Button } from '@/components/ui/Button/Button';
import { CognitionLayersPanel } from './CognitionLayers';
import type { CognitionDraft } from '@/types';

/**
 * 候选认知确认卡：四层并列（过程/经历/经验/认知），确认入库或拒绝。
 */
export function CognitionPrelude({
  draft,
  onSettled,
}: {
  draft: CognitionDraft;
  onSettled?: () => void;
}) {
  const queryClient = useQueryClient();

  const confirmMutation = useMutation({
    mutationFn: async () => profileApi.confirmDraft(draft.cogId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.cognitions() });
      queryClient.invalidateQueries({ queryKey: profileKeys.coverage() });
      toast.success('沉淀已确认入库');
      onSettled?.();
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '确认失败'),
  });

  const rejectMutation = useMutation({
    mutationFn: async () => profileApi.rejectDraft(draft.cogId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.cognitions() });
      toast.success('已拒绝该候选');
      onSettled?.();
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '拒绝失败'),
  });

  return (
    <div className="rounded-lg border border-primary/40 bg-primary-50/40 p-4">
      <div className="mb-2 flex items-center gap-2 text-body-sm font-semibold text-text-primary">
        <FileWarning size={14} className="text-primary" />
        提炼完成 · 四层并列 · 请确认是否入库
      </div>

      <CognitionLayersPanel
        layers={{
          process: draft.process,
          experience_narrative: draft.experience_narrative ?? undefined,
          reusable_method: draft.reusable_method,
          claim: draft.claim ?? undefined,
          evidence: draft.evidence,
          boundary: draft.boundary ?? undefined,
          persona_phrasing: draft.persona_phrasing ?? undefined,
          summary: draft.summary ?? undefined,
        }}
        className="text-text-primary"
      />

      {draft.summary && (
        <p className="mt-3 text-caption text-text-tertiary">一句话总结：{draft.summary}</p>
      )}

      <div className="mt-4 flex gap-2">
        <Button
          variant="solid"
          size="sm"
          leadingIcon={<CheckCircle2 size={14} />}
          isLoading={confirmMutation.isPending}
          onClick={() => confirmMutation.mutate()}
        >
          确认入库
        </Button>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Trash2 size={14} className="text-error" />}
          isLoading={rejectMutation.isPending}
          onClick={() => rejectMutation.mutate()}
        >
          拒绝
        </Button>
      </div>
    </div>
  );
}

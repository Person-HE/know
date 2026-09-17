import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FolderArchive, ListOrdered, PlusCircle, FolderInput } from 'lucide-react';
import { profileApi } from '@/api/profile';
import { profileKeys } from '@/api/queryKeys';
import { Button } from '@/components/ui/Button/Button';
import { cn } from '@/utils/cn';
import { TOPIC_STATUS_LABELS } from './cognitionLabels';
import type { CognitionTopic, CognitionLog } from '@/types';

/**
 * 主题册卡片（M9）：展示有序结构与碎片数；支持把候选认知归并进主题册。
 */
export function TopicCard({
  topic,
  cognitions,
  onMerged,
}: {
  topic: CognitionTopic;
  cognitions: CognitionLog[];
  onMerged?: () => void;
}) {
  const [mergeOpen, setMergeOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const queryClient = useQueryClient();

  const mergeMutation = useMutation({
    mutationFn: async () => profileApi.mergeTopic(topic.id, { cogIds: selected }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.topics() });
      queryClient.invalidateQueries({ queryKey: profileKeys.cognitions() });
      toast.success('碎片已归并进主题册');
      setMergeOpen(false);
      setSelected([]);
      onMerged?.();
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '归并失败'),
  });

  const toggleSelect = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((i) => i !== id) : [...cur, id]));

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex gap-2">
          <FolderArchive size={16} className="mt-0.5 shrink-0 text-primary" />
          <div>
            <p className="text-body font-medium text-text-primary">{topic.title}</p>
            <p className="mt-0.5 flex items-center gap-2 text-caption text-text-tertiary">
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 text-caption',
                  topic.status === 'consolidated' ? 'bg-success-50 text-success' : 'bg-info-100 text-info-700'
                )}
              >
                {TOPIC_STATUS_LABELS[topic.status]}
              </span>
              {topic.pieceCount} 条碎片
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          size="xs"
          leadingIcon={mergeOpen ? undefined : <PlusCircle size={12} />}
          onClick={() => {
            setMergeOpen((v) => !v);
            setSelected([]);
          }}
        >
          {mergeOpen ? '收起' : '归并碎片'}
        </Button>
      </div>

      {/* 有序结构 */}
      {topic.sortOrder.length > 0 && (
        <div className="mt-3 space-y-1 border-t border-border pt-3">
          <p className="mb-1 flex items-center gap-1 text-caption font-medium text-text-tertiary">
            <ListOrdered size={12} /> 有序结构
          </p>
          <ol className="list-inside list-decimal space-y-1 text-body-sm text-text-secondary">
            {topic.sortOrder.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </div>
      )}

      {/* 归并面板 */}
      {mergeOpen && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="mb-2 flex items-center gap-1 text-caption font-medium text-text-tertiary">
            <FolderInput size={12} /> 选择要归并的认知碎片
          </p>
          {cognitions.length === 0 ? (
            <p className="text-caption text-text-tertiary">暂无可用认知碎片</p>
          ) : (
            <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
              {cognitions.map((cog) => (
                <label
                  key={cog.id}
                  className="flex cursor-pointer items-center gap-2 rounded-md border border-border bg-surface px-2 py-1.5 hover:bg-surface-hover"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(cog.id)}
                    onChange={() => toggleSelect(cog.id)}
                    className="accent-primary"
                  />
                  <span className="line-clamp-1 flex-1 text-caption text-text-secondary">{cog.content}</span>
                </label>
              ))}
            </div>
          )}
          <div className="mt-2 flex justify-end">
            <Button
              variant="solid"
              size="xs"
              isLoading={mergeMutation.isPending}
              disabled={selected.length === 0}
              onClick={() => mergeMutation.mutate()}
            >
              归并（{selected.length}）
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
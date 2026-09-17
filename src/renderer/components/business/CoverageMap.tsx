import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FolderPlus } from 'lucide-react';
import { profileApi } from '@/api/profile';
import { profileKeys } from '@/api/queryKeys';
import { Button } from '@/components/ui/Button/Button';
import { cn } from '@/utils/cn';
import { CATEGORY_ORDER, DOMAIN_ORDER, CATEGORY_LABELS, DOMAIN_LABELS } from './cognitionLabels';
import type { CoverageView } from '@/types';

/**
 * 覆盖矩阵全景（M9）：5 类层次 × 10 领域 热力网格。
 * - itemCount=0 的空白格 → 高亮待补，点击触发一轮 capture（onRequestCapture）。
 * - thinness 高的单薄格 → 次高亮。
 * 附带"缺口分析"按钮，聚焦待补推荐。
 */
export function CoverageMap({
  data,
  isLoading,
  isError,
  onRequestCapture,
  onCluster,
}: {
  data?: CoverageView;
  isLoading: boolean;
  isError: boolean;
  onRequestCapture: (category: string, domain: string) => void;
  onCluster?: () => void;
}) {
  const queryClient = useQueryClient();
  const clusterMutation = useMutation({
    mutationFn: async () => profileApi.cluster(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: profileKeys.coverage() });
      toast.success('缺口分析完成');
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || '缺口分析失败'),
  });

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

  if (isError || !data) {
    return null;
  }

  const entryKey = (c: string, d: string) => `${c}|${d}`;
  const map = new Map(data.entries.map((e) => [entryKey(e.category, e.domain), e]));
  const toFillSet = new Set(data.toFill.map((t) => entryKey(t.category, t.domain)));
  const thinSet = new Set(data.thin.map((t) => entryKey(t.category, t.domain)));

  const heat = (count: number): string => {
    if (count <= 0) return 'border-error/40 bg-error-50 text-error';
    if (count === 1) return 'border-primary/40 bg-primary-50 text-primary';
    if (count === 2) return 'border-primary/50 bg-primary-100 text-primary';
    return 'border-success/50 bg-success-50 text-success';
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-h4 font-semibold text-text-primary">认知全景 · 覆盖矩阵</h2>
          <p className="mt-1 text-body-sm text-text-secondary">
            5 类层次 × 10 领域。红框=空白待补，点击可发起一次沉淀；浅色=单薄偏弱。
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          leadingIcon={<FolderPlus size={14} />}
          isLoading={clusterMutation.isPending}
          onClick={() => (onCluster ? onCluster() : clusterMutation.mutate())}
        >
          缺口分析
        </Button>
      </div>

      {/* 热力网格 */}
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1">
          <thead>
            <tr>
              <th className="px-2 pb-1 text-left text-caption text-text-tertiary">层次 \\ 领域</th>
              {DOMAIN_ORDER.map((d) => (
                <th key={d} className="px-1 pb-1 text-center text-caption text-text-secondary">
                  {DOMAIN_LABELS[d]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CATEGORY_ORDER.map((c) => (
              <tr key={c}>
                <td className="whitespace-nowrap px-2 text-caption font-medium text-text-secondary">
                  {CATEGORY_LABELS[c]}
                </td>
                {DOMAIN_ORDER.map((d) => {
                  const e = map.get(entryKey(c, d));
                  const count = e?.itemCount ?? 0;
                  const thin = thinSet.has(entryKey(c, d));
                  return (
                    <td key={d} className="text-center">
                      <button
                        type="button"
                        title={`${CATEGORY_LABELS[c]} · ${DOMAIN_LABELS[d]} | ${count} 条${count === 0 ? '（空白待补）' : thin ? '（略单薄）' : ''}`}
                        onClick={() => count === 0 && onRequestCapture(c, d)}
                        className={cn("inline-flex h-10 w-10 items-center justify-center rounded-md border text-caption font-medium transition-all",
                          heat(count),
                          count === 0
                            ? 'cursor-pointer hover:scale-105 hover:ring-2 hover:ring-primary/30'
                            : 'cursor-default')}
                      >
                        {count}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 待补推荐 */}
      {(data.toFill.length > 0 || data.thin.length > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          {data.toFill.length > 0 && (
            <div className="rounded-lg border border-error/30 bg-error-50/40 p-3">
              <p className="mb-2 text-caption font-medium text-error">空白待补（{data.toFill.length}）</p>
              <div className="flex flex-wrap gap-1.5">
                {data.toFill.map((t) => (
                  <button
                    key={`${t.category}|${t.domain}`}
                    type="button"
                    onClick={() => onRequestCapture(t.category, t.domain)}
                    className="rounded-full border border-error/30 bg-surface px-2 py-0.5 text-caption text-text-secondary hover:border-error hover:text-error"
                  >
                    {CATEGORY_LABELS[t.category]}·{DOMAIN_LABELS[t.domain]}
                  </button>
                ))}
              </div>
            </div>
          )}
          {data.thin.length > 0 && (
            <div className="rounded-lg border border-primary/30 bg-primary-50/40 p-3">
              <p className="mb-2 text-caption font-medium text-primary">单薄偏弱（{data.thin.length}）</p>
              <div className="flex flex-wrap gap-1.5">
                {data.thin.map((t) => (
                  <span key={`${t.category}|${t.domain}`} className="rounded-full border border-primary/30 bg-surface px-2 py-0.5 text-caption text-text-secondary">
                    {CATEGORY_LABELS[t.category]}·{DOMAIN_LABELS[t.domain]}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
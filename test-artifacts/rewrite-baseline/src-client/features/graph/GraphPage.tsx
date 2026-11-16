import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppShell, emitTaskProgress, stampSeal } from '@/app/layout/AppShell';
import { Button, EmptyState } from '@/ui';
import { useKbStore } from '@/shared/stores';
import { useKbWritable } from '@/shared/hooks';
import { graphApi } from '@/shared/api';
import { graphKeys } from '@/shared/api/queryKeys';
import { GraphCanvas } from '@/shared/components';

export function GraphPage() {
  const [searchParams] = useSearchParams();
  const { currentKbId, currentKbName } = useKbStore();
  const { writable } = useKbWritable();
  const queryClient = useQueryClient();
  const focusDocId = searchParams.get('focus');

  const generateMutation = useMutation({
    mutationFn: () => graphApi.generate(currentKbId!),
    onSuccess: () => {
      toast.success('裂隙成网任务已提交');
      emitTaskProgress({ percent: 20, phase: '裂隙成网', state: 'running', message: null });
      queryClient.invalidateQueries({ queryKey: graphKeys.data(currentKbId!) });
    },
    onError: (e: Error) => toast.error(e.message || '图谱生成失败'),
  });

  if (!currentKbId) {
    return (
      <AppShell>
        <EmptyState title="请先选择样方" description="到「样方」页选择或创建一个知识库" />
      </AppShell>
    );
  }

  return (
    <AppShell
      header={
        <>
          <span className="text-body-sm text-text-secondary">{currentKbName}</span>
          <Button
            size="sm"
            disabled={!writable || generateMutation.isPending}
            title={writable ? undefined : '当前样方封冻，不可写'}
            onClick={() => generateMutation.mutate()}
            isLoading={generateMutation.isPending}
          >
            裂隙成网
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void graphApi
                .exportGraph(currentKbId, 'json')
                .then((blob) => {
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${currentKbName ?? 'graph'}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                  stampSeal('已导出');
                })
                .catch((e: Error) => toast.error(e.message));
            }}
          >
            导出
          </Button>
        </>
      }
      aside={
        <div className="flex h-full flex-col overflow-auto p-4">
          <h3 className="text-h4 text-text">裂隙说明</h3>
          <div className="mt-3 space-y-2 text-body-sm text-text-secondary">
            <p>节点 = 文档样本</p>
            <p>连线 = 冻融裂隙（语义关系）</p>
            <p>滚轮缩放 · 拖拽平移</p>
            {focusDocId && (
              <p className="rounded border border-info-200 bg-info-50 p-2 text-caption text-info-700">
                已聚焦：{focusDocId}
              </p>
            )}
          </div>
        </div>
      }
      statusReadings={{ crackEdges: 0, monitoring: generateMutation.isPending ? 1 : 0 }}
    >
      <GraphCanvas kbId={currentKbId} focusDocId={focusDocId} isReadonly={!writable} />
    </AppShell>
  );
}

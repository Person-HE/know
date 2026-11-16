import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Network, Download, Move, ZoomIn, MousePointer2 } from 'lucide-react';
import { AppShell, emitTaskProgress, stampSeal } from '@/app/layout/AppShell';
import {
  Button, EmptyState, Badge, PageHeader, Panel, CanvasLayout,
} from '@/ui';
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
      toast.success('关系抽取任务已提交');
      emitTaskProgress({ percent: 20, phase: '关系抽取', state: 'running', message: null });
      queryClient.invalidateQueries({ queryKey: graphKeys.data(currentKbId!) });
    },
    onError: (e: Error) => toast.error(e.message || '图谱生成失败'),
  });

  if (!currentKbId) {
    return (
      <AppShell>
        <EmptyState
          eyebrow="知识图谱"
          icon={<Network />}
          title="请先选择知识库"
          description="到「知识库」页选择或创建一个知识库后，再查看它的关系图谱。"
          steps={[
            { label: '打开知识库列表', hint: '左侧导航「知识资产 → 知识库」' },
            { label: '选中一个知识库', hint: '图谱基于该库内已索引的文档' },
            { label: '回到图谱页生成', hint: '关系抽取会调用本地模型，需要一点时间' },
          ]}
        />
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
            title={writable ? undefined : '当前知识库封冻，不可写'}
            onClick={() => generateMutation.mutate()}
            isLoading={generateMutation.isPending}
          >
            裂隙成网
          </Button>
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Download className="h-3.5 w-3.5" />}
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
        <div className="flex h-full flex-col gap-3 overflow-auto p-4">
          <div className="editorial-label text-caption">图谱说明</div>
          <Panel eyebrow="读图" title="节点与连线">
            <div className="flex flex-col gap-2.5 text-body-sm leading-relaxed text-text-secondary">
              <p>节点代表文档样本，连线代表语义关系。</p>
              <p>滚轮缩放，拖拽平移，点击节点查看详情。</p>
            </div>
          </Panel>
          {focusDocId && (
            <Panel eyebrow="当前聚焦" title="定位到的文档">
              <Badge tone="info" className="max-w-full truncate">{focusDocId}</Badge>
            </Panel>
          )}
          <Panel eyebrow="来源" title="数据说明">
            <p className="text-body-sm leading-relaxed text-text-secondary">
              图谱数据来自后端真实的两阶段关系抽取，不是预置示例。
            </p>
          </Panel>
        </div>
      }
      statusReadings={{ crackEdges: 0, monitoring: generateMutation.isPending ? 1 : 0 }}
    >
      <CanvasLayout
        header={
          <PageHeader
            eyebrow="知识资产"
            title="关系图谱"
            description={`「${currentKbName ?? '当前知识库'}」的文档节点与语义关系。`}
            dividerless
          />
        }
        canvas={<GraphCanvas kbId={currentKbId} focusDocId={focusDocId} isReadonly={!writable} />}
        floatingToolbar={
          <div className="flex flex-wrap items-center gap-2 text-caption text-text-secondary">
            <Badge tone="melt">知识图谱</Badge>
            <span className="flex items-center gap-1"><MousePointer2 className="h-3 w-3" /> 点击节点</span>
            <span className="flex items-center gap-1"><ZoomIn className="h-3 w-3" /> 滚轮缩放</span>
            <span className="flex items-center gap-1"><Move className="h-3 w-3" /> 拖拽平移</span>
          </div>
        }
        floatingLegend={
          <div className="flex items-center gap-2 text-caption text-text-tertiary">
            <span className="h-2 w-2 rounded-full bg-primary" aria-hidden="true" />
            节点 = 文档 · 连线 = 语义关系
          </div>
        }
      />
    </AppShell>
  );
}

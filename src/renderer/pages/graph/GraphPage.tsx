import { useSearchParams } from 'react-router-dom';
import { useKbStore } from '@/stores';
import { useKbWritable } from '@/hooks/useKbWritable';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';
import { GraphCanvas } from '@/components/business/GraphCanvas/GraphCanvas';

export function GraphPage() {
  const [searchParams] = useSearchParams();
  const { currentKbId, currentKbName } = useKbStore();
  const { writable } = useKbWritable();

  // 深链聚焦文档
  const focusDocId = searchParams.get('focus');

  return (
    <MainLayout
      header={
        <div className="flex items-center gap-4">
          <span className="text-body font-medium text-text-primary">知识图谱</span>
          <span className="text-caption text-text-tertiary">{currentKbName}</span>
        </div>
      }
      aside={
        currentKbId ? (
          <div className="flex h-full flex-col overflow-hidden p-4">
            <div className="text-body font-medium text-text-primary">图谱说明</div>
            <div className="mt-3 space-y-2 text-caption text-text-secondary">
              <p>点击节点查看文档关系</p>
              <p>拖拽可移动节点位置</p>
              <p>滚轮缩放画布</p>
            </div>
            {focusDocId && (
              <div className="mt-4 rounded bg-info-50 p-3 text-caption text-info-700">
                已定位到文档：{focusDocId}
              </div>
            )}
          </div>
        ) : undefined
      }
      statusbar={
        <span className="flex items-center gap-4 text-caption text-text-tertiary">
          <span className="text-text-secondary">{currentKbName}</span>
          <span>走刀路径 · 文档关系可视化</span>
          <span className="hidden items-center gap-1 font-mono text-[10px] sm:flex">
            <span className="h-1.5 w-1.5 rounded-full bg-chip" />
            <span className="tabular-nums">PATH-{currentKbId ?? '--'}</span>
          </span>
        </span>
      }
    >
      {currentKbId ? (
        <GraphCanvas
          kbId={currentKbId}
          focusDocId={focusDocId}
          isReadonly={!writable}
        />
      ) : (
        <div className="flex h-full items-center justify-center">
          <div className="text-center">
            <p className="text-body text-text-secondary">请先选择一个知识库</p>
            <p className="mt-2 text-caption text-text-tertiary">
              返回知识库管理页面选择或创建知识库
            </p>
          </div>
        </div>
      )}
    </MainLayout>
  );
}

GraphPage.displayName = 'GraphPage';

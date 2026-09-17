import { useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button/Button';
import { cn } from '@/utils/cn';

export interface CostConfirmDialogProps {
  targetType: 'file' | 'folder' | 'chat';
  estimatedCost: string;
  onConfirm: () => void;
  onCancel: () => void;
  isLoading?: boolean;
}

export function CostConfirmDialog({
  targetType,
  estimatedCost,
  onConfirm,
  onCancel,
  isLoading = false,
}: CostConfirmDialogProps) {
  const title =
    targetType === 'file' ? '智能蒸馏'
    : targetType === 'folder' ? '馆长寄语'
    : 'AI 问答';
  const [confirmed, setConfirmed] = useState(false);

  const handleConfirm = () => {
    setConfirmed(true);
    onConfirm();
  };

  return (
    <div
      className="fixed inset-0 z-modal flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cost-confirm-title"
    >
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/40"
        onClick={onCancel}
        aria-hidden="true"
      />

      {/* Dialog */}
      <div className="relative z-modal w-full max-w-sm rounded-lg border border-border bg-surface p-5 shadow-lg">
        <div className="mb-3 flex items-start gap-3">
          <div className="mt-0.5 shrink-0 text-warning">
            <AlertCircle size={20} />
          </div>
          <div>
            <h3
              id="cost-confirm-title"
              className="text-body font-medium text-text-primary"
            >
              确认{title}
            </h3>
            <p className="mt-1 text-body-sm text-text-secondary">
              该操作将消耗约{' '}
              <span className="font-semibold text-text-primary">{estimatedCost}</span>
              {' '}的 AI 成本，是否继续？
            </p>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onCancel}
            disabled={isLoading}
          >
            取消
          </Button>
          <Button
            variant="solid"
            size="sm"
            onClick={handleConfirm}
            isLoading={isLoading}
          >
            {confirmed ? (
              <>
                <RefreshCw size={14} className="shrink-0 animate-spin" />
                处理中…
              </>
            ) : (
              '确认'
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

CostConfirmDialog.displayName = 'CostConfirmDialog';

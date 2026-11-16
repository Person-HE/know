import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { X } from 'lucide-react';
import { cn } from '@/shared/utils/cn';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  eyebrow?: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: string;
  side?: 'left' | 'right';
  className?: string;
}

/** v2 · 侧边抽屉：从纸面滑入，ESC 关闭，带遮罩与焦点归还 */
export function Sheet({
  open,
  onClose,
  title,
  eyebrow,
  description,
  children,
  footer,
  width = 'min(460px, 92vw)',
  side = 'right',
  className,
}: SheetProps) {
  const reduce = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-modal" role="presentation">
          <motion.div
            className="absolute inset-0 bg-ice-950/40 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.2 }}
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label={typeof title === 'string' ? title : '详情面板'}
            initial={reduce ? false : { x: side === 'right' ? '100%' : '-100%' }}
            animate={{ x: 0 }}
            exit={reduce ? undefined : { x: side === 'right' ? '100%' : '-100%' }}
            transition={{ duration: reduce ? 0 : 0.32, ease: [0.25, 0.8, 0.25, 1] }}
            style={{ width }}
            className={cn(
              'paper-float absolute inset-y-0 flex max-w-full flex-col rounded-none',
              side === 'right' ? 'right-0 border-l' : 'left-0 border-r',
              className,
            )}
          >
            {(title || description || eyebrow) && (
              <div className="shrink-0 border-b border-divider px-5 py-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    {eyebrow && <div className="editorial-label mb-1 text-caption">{eyebrow}</div>}
                    {title && <h2 className="text-h3 font-semibold text-text">{title}</h2>}
                    {description && (
                      <p className="mt-1.5 text-body-sm leading-relaxed text-text-secondary">
                        {description}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="关闭"
                    className="pressable -mr-1 -mt-1 rounded-md p-1.5 text-text-tertiary hover:bg-surface-hover hover:text-text"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
            <div className="kb-scrollbar-thin min-h-0 flex-1 overflow-auto px-5 py-4">
              {children}
            </div>
            {footer && (
              <div className="shrink-0 border-t border-divider bg-bg-subtle px-5 py-3">
                {footer}
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

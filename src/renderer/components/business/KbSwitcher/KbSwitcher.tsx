import { useState, useEffect, useCallback, useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { kbApi } from '@/api/kb';
import { kbKeys } from '@/api/queryKeys';
import { useKbStore } from '@/stores';
import { Button } from '@/components/ui/Button/Button';
import { cn } from '@/utils/cn';

interface KbOption {
  id: number;
  name: string;
}

export interface KbSwitcherProps {
  currentKbId: number | null;
  onChange: (kbId: number) => void;
}

export function KbSwitcher({ currentKbId, onChange }: KbSwitcherProps) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // 获取知识库列表
  // kbApi.list() 直接返回知识库数组（后端 /knowledge-bases → data: [...]）
  const { data: kbs = [], isLoading: isListLoading } = useQuery({
    queryKey: kbKeys.list(),
    queryFn: () => kbApi.list(),
  });

  // 列表未回来时用「后端详情回写」的名称兜底，避免刷新瞬间闪成「选择知识库」（缺陷 #20）
  const storedKbName = useKbStore((state) => state.currentKbName);

  // 点击外部关闭下拉
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const currentKb = kbs.find((kb) => kb.id === currentKbId);

  return (
    <div className="relative" ref={dropdownRef}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setIsOpen((v) => !v)}
        className={cn(
          'gap-2 px-3',
          !currentKb && 'text-text-tertiary'
        )}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
      >
        <span className="truncate max-w-[160px]">
          {currentKb?.name ?? (isListLoading ? (storedKbName ?? '加载中…') : '选择知识库')}
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 transition-transform', isOpen && 'rotate-180')} />
      </Button>

      {isOpen && (
        <div
          className="absolute left-0 z-popover mt-1 w-56 rounded-md border border-border bg-surface shadow-lg"
          role="listbox"
        >
          <div className="max-h-80 overflow-y-auto py-1">
            {kbs.length === 0 ? (
              <div className="px-3 py-2 text-caption text-text-tertiary">
                暂无知识库
              </div>
            ) : (
              kbs.map((kb) => (
                <button
                  key={kb.id}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-2 text-left text-body-sm',
                    'hover:bg-surface-hover',
                    kb.id === currentKbId && 'bg-primary-50 text-primary font-medium'
                  )}
                  role="option"
                  aria-selected={kb.id === currentKbId}
                  onClick={() => {
                    onChange(kb.id);
                    setIsOpen(false);
                  }}
                >
                  <span className="flex-1 truncate">{kb.name}</span>
                  {kb.isReadonly && (
                    <span className="shrink-0 rounded bg-warning-100 px-1.5 py-0.5 text-caption text-warning-700">
                      只读
                    </span>
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

KbSwitcher.displayName = 'KbSwitcher';

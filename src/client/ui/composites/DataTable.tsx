import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { cn } from '@/shared/utils/cn';
import { EmptyState } from '../EmptyState';

export interface DataColumn<T> {
  key: string;
  header: ReactNode;
  /** 单元格渲染；不传则取 row[key] */
  render?: (row: T) => ReactNode;
  /** 排序取值 */
  sortValue?: (row: T) => string | number;
  width?: string;
  align?: 'left' | 'right' | 'center';
  className?: string;
}

export interface DataTableProps<T> {
  rows: T[];
  columns: Array<DataColumn<T>>;
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  /** 当前选中行 */
  activeKey?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  /** 初始排序列 */
  defaultSortKey?: string;
  className?: string;
  /** 紧凑行高 */
  dense?: boolean;
  /** 表头是否吸顶 */
  stickyHeader?: boolean;
}

/**
 * v2 · 通用数据表：列定义驱动、真实排序、空态引导、行选中与键盘可达。
 * 替换各屏手写的 <table> / <li> 散件。
 */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  onRowClick,
  activeKey,
  emptyTitle = '暂无数据',
  emptyDescription,
  emptyAction,
  defaultSortKey,
  className,
  dense = false,
  stickyHeader = true,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(
    defaultSortKey ? { key: defaultSortKey, dir: 'asc' } : null,
  );

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const out = [...rows].sort((a, b) => {
      const av = col.sortValue!(a);
      const bv = col.sortValue!(b);
      if (typeof av === 'number' && typeof bv === 'number') return av - bv;
      return String(av).localeCompare(String(bv), 'zh-Hans-CN');
    });
    return sort.dir === 'desc' ? out.reverse() : out;
  }, [rows, columns, sort]);

  const toggleSort = (key: string) => {
    setSort((prev) =>
      prev?.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' },
    );
  };

  if (rows.length === 0) {
    return (
      <EmptyState
        compact
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    );
  }

  return (
    <div className={cn('kb-scrollbar-thin min-h-0 w-full overflow-auto', className)}>
      <table className="w-full border-collapse text-body-sm">
        <thead className={cn(stickyHeader && 'sticky top-0 z-10')}>
          <tr className="bg-bg-secondary/95 backdrop-blur-sm">
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                style={{ width: col.width }}
                className={cn(
                  'border-b border-border px-3 py-2.5 text-caption font-semibold text-text-secondary',
                  col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left',
                  col.className,
                )}
              >
                {col.sortValue ? (
                  <button
                    type="button"
                    onClick={() => toggleSort(col.key)}
                    className="pressable inline-flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-surface-hover hover:text-text"
                    aria-label={`按 ${String(col.header)} 排序`}
                  >
                    {col.header}
                    {sort?.key === col.key ? (
                      sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />
                    ) : (
                      <ChevronsUpDown className="h-3 w-3 opacity-50" />
                    )}
                  </button>
                ) : (
                  col.header
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="stagger-in">
          {sorted.map((row) => {
            const key = rowKey(row);
            const active = activeKey === key;
            return (
              <tr
                key={key}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={
                  onRowClick
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onRowClick(row);
                        }
                      }
                    : undefined
                }
                className={cn(
                  'border-b border-divider transition-colors duration-fast',
                  onRowClick && 'cursor-pointer hover:bg-surface-hover focus-visible:shadow-focus',
                  active && 'bg-primary-50/60',
                )}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={cn(
                      dense ? 'px-3 py-2' : 'px-3 py-3',
                      'text-text align-middle',
                      col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left',
                      col.className,
                    )}
                  >
                    {col.render ? col.render(row) : String((row as Record<string, unknown>)[col.key] ?? '')}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

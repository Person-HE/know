import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { cn } from '@/utils/cn';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { FileIcon } from '@/components/business/FileIcon/FileIcon';
import type { TreeNode as TreeNodeType } from '@/types';

/**
 * TreeNode 扩展：包含展开状态，用于受控树
 */
export interface TreeNode extends Omit<TreeNodeType, 'children'> {
  isExpanded: boolean;
  /** 子节点同样携带展开态：领域模型的 children 是裸 TreeNode，缺 isExpanded */
  children: TreeNode[];
}

export interface FileTreeProps {
  /** 完整文件树数据 */
  treeData: TreeNode[];
  /** 当前选中节点的相对路径 */
  selectedPath?: string;
  /** 筛选关键字 */
  keywords?: string;
  /** 知识库是否只读 */
  isReadonly?: boolean;
  /** 点击节点时触发 */
  onSelectNode: (node: TreeNode) => void;
  /** 切换文件夹展开/折叠 */
  onToggleExpand: (nodeId: string) => void;
  /** 点击「导入文件夹」触发 */
  onImportFolder?: () => void;
  /** 拖拽文件/文件夹落入树区触发导入 */
  onDropImport?: (paths: string[]) => void;
  /** 右键节点弹出上下文菜单 */
  onContextMenu?: (node: TreeNode, position: { x: number; y: number }) => void;
  /** 在资源管理器中定位节点（文件→选中，文件夹→进入目录）；桌面端经 kbBridge 实现 */
  onReveal?: (node: TreeNode) => void;
  /** 用系统默认程序打开节点（文件→关联程序，文件夹→资源管理器） */
  onOpenExternally?: (node: TreeNode) => void;
  /** 加载状态 */
  isLoading?: boolean;
  /** 错误信息 */
  error?: string | null;
  /** 重试函数 */
  onRetry?: () => void;
}

/**
 * 领域模型 TreeNode 不含 ext 字段，按文件名后缀推导（小写、不含点）。
 * FileIcon 的图标表以 'md' / 'pdf' 这类无点小写键为索引。
 */
function extOf(name: string): string | null {
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return null;
  return name.slice(idx + 1).toLowerCase();
}

function TreeItem({
  node,
  depth,
  selectedPath,
  onSelectNode,
  onToggleExpand,
  onContextMenu,
  onToggleNode,
  keywords,
}: {
  node: TreeNode;
  depth: number;
  selectedPath?: string;
  onSelectNode: (node: TreeNode) => void;
  onToggleExpand: (nodeId: string) => void;
  onContextMenu?: (node: TreeNode, position: { x: number; y: number }) => void;
  onToggleNode?: (node: TreeNode, e: React.MouseEvent) => void;
  keywords?: string;
}) {
  const isSelected = selectedPath === node.relPath;
  const isFolder = node.type === 'dir';

  const handleClick = () => {
    if (isFolder) {
      // 目录 docId 为 null，relPath 才是稳定身份；领域模型没有 id 字段
      onToggleExpand(node.relPath);
    } else {
      onSelectNode(node);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    onContextMenu?.(node, { x: e.clientX, y: e.clientY });
  };

  // 点击折叠箭头只切换展开/收起，不触发选中（修复：点箭头误选节点导致预览区闪切）
  const handleChevronClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isFolder) onToggleExpand(node.relPath);
  };

  // 高亮匹配关键字
  const renderName = (name: string) => {
    if (!keywords) return name;
    const idx = name.toLowerCase().indexOf(keywords.toLowerCase());
    if (idx === -1) return name;
    return (
      <>
        {name.slice(0, idx)}
        <span className="font-semibold text-primary-700 dark:text-primary-300">
          {name.slice(idx, idx + keywords.length)}
        </span>
        {name.slice(idx + keywords.length)}
      </>
    );
  };

  return (
    <>
      <div
        className={cn(
          'group flex h-8 cursor-pointer items-center gap-1.5 transition-colors duration-fast ease-out',
          'hover:bg-surface-hover',
          isSelected && 'bg-surface-selected',
          node.parseStatus === 'parsing' && 'opacity-70'
        )}
        data-select-path={node.relPath}
        style={{ paddingLeft: depth * 16 + 12 }}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        role="treeitem"
        aria-selected={isSelected}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleClick();
          }
        }}
      >
        {isFolder && (
          <svg
            className={cn(
              'h-4 w-4 shrink-0 text-text-tertiary transition-transform duration-fast',
              node.isExpanded && 'rotate-90'
            )}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            onClick={handleChevronClick}
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
        )}
        {isFolder ? (
          node.isExpanded ? (
            <svg className="h-4 w-4 shrink-0 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
          ) : (
            <svg className="h-4 w-4 shrink-0 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
          )
        ) : (
          <FileIcon ext={extOf(node.name)} status={node.parseStatus} />
        )}
        {onToggleNode && (
          <button
            type="button"
            aria-label="节点操作菜单"
            title="展开 / 收起等操作"
            className="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-tertiary opacity-0 hover:bg-surface-hover hover:text-text-primary focus:opacity-100 group-hover:opacity-100"
            onClick={(e) => {
              e.stopPropagation();
              onToggleNode(node, e);
            }}
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <circle cx="12" cy="5" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="12" cy="19" r="1.6" />
            </svg>
          </button>
        )}
        <span className="flex-1 truncate text-body-sm text-text-primary">
          {renderName(node.name)}
        </span>
        {!isFolder && node.fileSize != null && (
          <span className="shrink-0 text-caption text-text-tertiary">
            {formatBytes(node.fileSize)}
          </span>
        )}
      </div>
      {isFolder &&
        node.isExpanded &&
        node.children?.map((child) => (
          <TreeItem
            key={child.relPath}
            node={child}
            depth={depth + 1}
            selectedPath={selectedPath}
            onSelectNode={onSelectNode}
            onToggleExpand={onToggleExpand}
            onContextMenu={onContextMenu}
            onToggleNode={onToggleNode}
            keywords={keywords}
          />
        ))}
    </>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function SkeletonRow({ depth }: { depth: number }) {
  return (
    <div
      className="flex h-8 items-center gap-2"
      style={{ paddingLeft: depth * 16 + 12 }}
    >
      <div className="h-4 w-4 rounded bg-skeleton-base animate-pulse" />
      <div className="h-4 w-32 rounded bg-skeleton-base animate-pulse" />
    </div>
  );
}

export function FileTree({
  treeData,
  selectedPath,
  keywords,
  isReadonly,
  onSelectNode,
  onToggleExpand,
  onImportFolder,
  onDropImport,
  onContextMenu,
  onReveal,
  onOpenExternally,
  isLoading = false,
  error = null,
  onRetry,
}: FileTreeProps) {
  const dropZoneRef = useRef<HTMLDivElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  /** 内置上下文菜单状态（node 为 null 时关闭） */
  const [menu, setMenu] = useState<{ node: TreeNode; x: number; y: number } | null>(null);

  // 右键/更多按钮统一入口：父级传了 onContextMenu 就交给父级，否则用内置菜单
  const openMenuFor = useCallback(
    (node: TreeNode, position: { x: number; y: number }) => {
      if (onContextMenu) {
        onContextMenu(node, position);
        return;
      }
      setMenu({ node, x: position.x, y: position.y });
    },
    [onContextMenu]
  );

  // 菜单溢出屏幕时向内收（以 220x132 估算菜单尺寸）
  const menuStyle = useMemo(() => {
    if (!menu) return undefined;
    const w = 220;
    const h = 132;
    return {
      left: Math.max(4, Math.min(menu.x, window.innerWidth - w - 8)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - h - 8)),
    };
  }, [menu]);

  // 菜单打开期间：点击任意处 / Esc / 窗口缩放时关闭
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const isDesktop = typeof window !== 'undefined' && !!window.kbBridge;

  const handleReveal = useCallback(
    (node: TreeNode) => {
      setMenu(null);
      onReveal?.(node);
    },
    [onReveal]
  );

  const handleOpenExternally = useCallback(
    (node: TreeNode) => {
      setMenu(null);
      onOpenExternally?.(node);
    },
    [onOpenExternally]
  );

  // 「更多」按钮回调：以按钮位置为锚点弹菜单
  const handleMenuToggle = useCallback((node: TreeNode, e: React.MouseEvent) => {
    setMenu((prev) =>
      prev?.node.relPath === node.relPath
        ? null
        : { node, x: e.clientX, y: e.clientY }
    );
  }, []);

  // 拖拽导入处理
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragOver(false);
      const paths: string[] = [];
      for (const item of e.dataTransfer.items) {
        if (item.kind === 'file') {
          const entry = item.webkitGetAsEntry?.();
          if (entry) {
            const walk = (entry: FileSystemEntry) => {
              if (entry.isFile) {
                (entry as FileSystemFileEntry).file((f) => {
                  // File.path 是 Electron/Chromium 扩展，标准 DOM 类型里没有；
                  // 缺失时跳过，避免把文件名当成磁盘路径传给后端
                  const p = (f as File & { path?: string }).path;
                  if (p) paths.push(p);
                });
              } else if (entry.isDirectory) {
                const reader = (entry as FileSystemDirectoryEntry).createReader();
                reader.readEntries((entries) => entries.forEach(walk));
              }
            };
            walk(entry);
          }
        }
      }
      if (paths.length > 0 && onDropImport) {
        onDropImport(paths);
      }
    },
    [onDropImport]
  );

  // 加载骨架屏
  if (isLoading) {
    return (
      <div className="flex h-full flex-col gap-1 p-2" role="tree" aria-label="文件树">
        {Array.from({ length: 8 }).map((_, i) => (
          <SkeletonRow key={i} depth={i % 3} />
        ))}
      </div>
    );
  }

  // 错误状态
  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-4" role="tree" aria-label="文件树">
        <EmptyState
          icon={<svg className="h-6 w-6 text-error" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>}
          title="加载失败"
          description={error}
          action={onRetry ? (
            <button
              onClick={onRetry}
              className="text-body-sm text-primary hover:underline"
            >
              重试
            </button>
          ) : undefined}
          className="py-4"
        />
      </div>
    );
  }

  // 空数据：区分「知识库本身为空」与「搜索无命中」（缺陷 #13）
  if (treeData.length === 0) {
    const kw = keywords?.trim();
    return (
      <div className="flex h-full flex-col" role="tree" aria-label="文件树">
        <EmptyState
          icon={
            <svg className="h-6 w-6 text-text-tertiary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
          }
          title={kw ? '未找到匹配的文件' : '知识库为空'}
          description={kw ? `没有匹配「${kw}」的文件，换个关键字试试` : '导入文件夹以开始使用'}
          action={
            !isReadonly && onImportFolder ? (
              <button
                onClick={onImportFolder}
                className="text-body-sm text-primary hover:underline"
              >
                导入文件夹
              </button>
            ) : undefined
          }
          className="flex-1 py-8"
        />
      </div>
    );
  }

  return (
    <div
      ref={dropZoneRef}
      className={cn(
        'flex h-full flex-col',
        isDragOver && 'bg-primary-50'
      )}
      role="tree"
      aria-label="文件树"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 导入提示条（拖拽时显示） */}
      {isDragOver && (
        <div className="sticky top-0 z-10 flex h-8 items-center justify-center bg-primary-100 text-body-sm text-primary-700">
          松开以上传文件
        </div>
      )}

      {/* 文件树内容 */}
      <div className="flex-1 overflow-y-auto kb-scrollbar-thin">
        {treeData.map((node) => (
          <TreeItem
            key={node.relPath}
            node={node}
            depth={0}
            selectedPath={selectedPath}
            onSelectNode={onSelectNode}
            onToggleExpand={onToggleExpand}
            onContextMenu={openMenuFor}
            onToggleNode={handleMenuToggle}
            keywords={keywords}
          />
        ))}
      </div>

      {/* 节点上下文菜单（内置实现；父级传 onContextMenu 时优先走父级） */}
      {menu && (
        <div
          role="menu"
          className="fixed z-50 w-[220px] overflow-hidden rounded-md border border-border bg-surface py-1 shadow-lg"
          style={menuStyle}
        >
          {menu.node.type === 'dir' && (
            <button
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-body-sm text-text-primary hover:bg-surface-hover"
              onClick={() => {
                onToggleExpand(menu.node.relPath);
                setMenu(null);
              }}
            >
              {menu.node.isExpanded ? '收起文件夹' : '展开文件夹'}
            </button>
          )}
          {isDesktop && onReveal && (
            <button
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-body-sm text-text-primary hover:bg-surface-hover"
              onClick={() => handleReveal(menu.node)}
            >
              打开所在位置
            </button>
          )}
          {isDesktop && onOpenExternally && (
            <button
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-body-sm text-text-primary hover:bg-surface-hover"
              onClick={() => handleOpenExternally(menu.node)}
            >
              用系统默认程序打开
            </button>
          )}
        </div>
      )}

      {/* 导入按钮（非空时使用） */}
      {!isReadonly && onImportFolder && (
        <div className="border-t border-border p-2">
          <button
            onClick={onImportFolder}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-body-sm text-text-secondary hover:bg-surface-hover transition-colors duration-fast"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            导入文件夹
          </button>
        </div>
      )}
    </div>
  );
}

FileTree.displayName = 'FileTree';

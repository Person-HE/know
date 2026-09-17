import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useCallback,
  type ReactNode,
  type KeyboardEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  FileText,
  Library,
  CornerDownLeft,
  ArrowUp,
  ArrowDown,
  Search,
  Map,
  MessageSquare,
  FileStack,
  Settings2,
  UserRound,
  LayoutGrid,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/utils/cn';
import { ROUTES } from '@/constants/routes';
import { useKbStore } from '@/stores';
import { documentApi } from '@/api/document';
import { kbApi } from '@/api/kb';
import { kbKeys, documentKeys } from '@/api/queryKeys';
import type { TreeNode } from '@/types';

/* ──────────────────────────────────────────────────────────────
   命令面板：全应用「命令优先」的第一入口。
   输入即搜索：文档跳转 / 知识库切换 / 路由跳转 三类，回车执行。
   快捷键：⌘K / Ctrl+K 开，Esc 关，↑↓ 选择，↵ 执行。
   ────────────────────────────────────────────────────────────── */

type CommandKind = 'doc' | 'kb' | 'route';

interface Command {
  kind: CommandKind;
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  execute: () => void;
}

interface CommandPaletteContextValue {
  open: () => void;
  close: () => void;
  isOpen: boolean;
}

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(null);

export function useCommandPalette() {
  const ctx = useContext(CommandPaletteContext);
  if (!ctx) {
    throw new Error('useCommandPalette 必须在 CommandPaletteProvider 内使用');
  }
  return ctx;
}

/* 遍历文件树拍平为可跳转文档列表 */
function flattenTree(nodes: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const n of nodes) {
    if (n.type === 'file') out.push(n);
    if (n.children) out.push(...flattenTree(n.children));
  }
  return out;
}

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  const value = useMemo(() => ({ open, close, isOpen }), [open, close, isOpen]);

  // 全局快捷键：⌘K / Ctrl+K 开，Esc 关
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <CommandPaletteContext.Provider value={value}>
      {children}
      <CommandPalette />
    </CommandPaletteContext.Provider>
  );
}

function CommandPalette() {
  const { isOpen, close } = useCommandPalette();
  const navigate = useNavigate();
  const currentKbId = useKbStore((s) => s.currentKbId);
  const setCurrentKbId = useKbStore((s) => s.setCurrentKbId);

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  // 当前库文档（懒加载：面板打开时才查询）
  const { data: tree } = useQuery({
    queryKey: documentKeys.tree(currentKbId!),
    queryFn: () => (currentKbId ? documentApi.getTree(currentKbId) : []),
    enabled: isOpen && !!currentKbId,
    staleTime: 30_000,
  });

  // 知识库列表
  const { data: kbs } = useQuery({
    queryKey: kbKeys.list(),
    queryFn: kbApi.list,
    enabled: isOpen,
    staleTime: 30_000,
  });

  const docs = useMemo(() => (tree ? flattenTree(tree) : []), [tree]);

  // 组装指令集（顺序即展示顺序：路由 → 文档 → 知识库）
  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [];

    // 1. 路由跳转（全局最常用入口，命令优先的核心）
    const routes: Array<[string, string, LucideIcon]> = [
      ['工作台', ROUTES.WORKSPACE, LayoutGrid],
      ['知识图谱', ROUTES.GRAPH, Map],
      ['问答', ROUTES.CHAT, MessageSquare],
      ['草稿', ROUTES.DRAFTS, FileStack],
      ['知识库管理', ROUTES.KB_LIST, Library],
      ['设置', ROUTES.SETTINGS, Settings2],
      ['个人中心', ROUTES.PROFILE, UserRound],
    ];
    for (const [label, path, icon] of routes) {
      list.push({
        kind: 'route',
        id: `route:${path}`,
        label,
        icon,
        hint: '跳转',
        execute: () => {
          close();
          navigate(path);
        },
      });
    }

    // 2. 文档跳转（当前库）
    for (const doc of docs) {
      list.push({
        kind: 'doc',
        id: `doc:${doc.docId ?? doc.relPath}`,
        label: doc.name,
        icon: FileText,
        hint: doc.relPath,
        execute: () => {
          close();
          navigate(`${ROUTES.WORKSPACE}?path=${encodeURIComponent(doc.relPath)}`);
        },
      });
    }

    // 3. 知识库切换
    for (const kb of kbs ?? []) {
      list.push({
        kind: 'kb',
        id: `kb:${kb.id}`,
        label: kb.name,
        icon: Library,
        hint: kb.isReadonly ? '只读' : '知识库',
        execute: () => {
          setCurrentKbId(kb.id);
          close();
          navigate(ROUTES.WORKSPACE);
        },
      });
    }

    return list;
  }, [docs, kbs, navigate, close, setCurrentKbId]);

  // 按 query 过滤
  const results = useMemo(() => {
    if (query.length === 0) return commands;
    const q = query.trim().toLowerCase();
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        (c.hint ?? '').toLowerCase().includes(q),
    );
  }, [commands, query]);

  // 打开时重置
  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActive(0);
    }
  }, [isOpen]);

  // 执行
  const run = useCallback(
    (idx: number) => {
      const cmd = results[idx];
      if (cmd) cmd.execute();
    },
    [results],
  );

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(active);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[999] flex items-start justify-center bg-bone-900/40 px-6 pt-[14vh] backdrop-blur-[2px]"
      onMouseDown={close}
      role="dialog"
      aria-modal="true"
      aria-label="命令面板"
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-2xl ink-frame bone-line lantern-paper bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* 输入条：命令优先的锚点 */}
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-glint-600" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="输入命令或搜索文档…"
            className="flex-1 bg-transparent text-body text-text-primary placeholder:text-text-tertiary focus:outline-none"
          />
          <button
            onClick={close}
            className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-text-tertiary hover:text-text-secondary"
          >
            ESC
          </button>
        </div>

        {/* 结果列表 */}
        <ul className="max-h-[46vh] overflow-y-auto p-2">
          {results.length === 0 && (
            <li className="px-3 py-6 text-center text-caption text-text-tertiary">
              没有匹配的命令
            </li>
          )}
          {results.map((cmd, i) => {
            const Icon = cmd.icon;
            return (
              <li key={cmd.id}>
                <button
                  onClick={() => run(i)}
                  onMouseEnter={() => setActive(i)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left',
                    i === active
                      ? 'bg-glint-500/15 text-text-primary'
                      : 'text-text-secondary',
                  )}
                >
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      i === active ? 'text-glint-600' : 'text-text-tertiary',
                    )}
                  />
                  <span className="flex-1 truncate text-body">{cmd.label}</span>
                  {cmd.hint && (
                    <span className="max-w-[40%] truncate text-caption text-text-tertiary">
                      {cmd.hint}
                    </span>
                  )}
                  {i === active && (
                    <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-glint-600" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>

        {/* 底部提示 */}
        <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-[10px] text-text-tertiary">
          <span className="flex items-center gap-1">
            <ArrowUp className="h-3 w-3" /> <ArrowDown className="h-3 w-3" /> 选择
          </span>
          <span className="flex items-center gap-1">
            <CornerDownLeft className="h-3 w-3" /> 执行
          </span>
          <span className="ml-auto">⌘K 呼出</span>
        </div>
      </div>
    </div>
  );
}
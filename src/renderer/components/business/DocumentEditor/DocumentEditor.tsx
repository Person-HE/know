import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { documentApi } from '@/api/document';
import { documentKeys } from '@/api/queryKeys';
import { notifyError, notifySuccess } from '@/utils/notify';
import { renderMarkdown, isMarkdownExt } from '@/utils/markdown';
import {
  inlineCommand,
  toggleHeading,
  toggleQuote,
  toggleUl,
  toggleOl,
  toggleTaskList,
  toggleCodeBlock,
  insertHr,
  insertTable,
  type Sel,
} from '@/utils/markdownCommands';
import { cn } from '@/utils/cn';
import { Button } from '@/components/ui/Button/Button';

/** 视图模式：纯编辑 / 左编辑右预览 / 纯预览 */
type ViewMode = 'edit' | 'split' | 'preview';

export interface DocumentEditorProps {
  /** 文档 id */
  docId: string;
  /** 知识库是否只读；true 时编辑器只读且不可保存 */
  isReadonly: boolean;
  /** 保存成功后回调（父组件用于刷新预览） */
  onSaved?: () => void;
}

const BLOCK_LEVELS = [0, 1, 2, 3, 4, 5, 6] as const;
const BLOCK_LABELS: Record<number, string> = {
  0: '正文',
  1: 'H1',
  2: 'H2',
  3: 'H3',
  4: 'H4',
  5: 'H5',
  6: 'H6',
};

/** 编辑历史快照 */
interface Snapshot {
  text: string;
  sel: Sel;
}

/**
 * 文本类文档编辑器（纯 Markdown 源码 + 全面排版工具栏 + 实时预览）。
 *
 * 关键设计：
 * 1. 编辑源是**原始文件内容**（GET /documents/:id/content），不是 parsedText——
 *    后者经 MarkdownExtractor 处理过（剥离 front matter、折叠空行、trim），
 *    拿它当编辑源会在保存时静默改写用户文件。
 * 2. 保存走乐观锁（expectedSha256）：编辑期间文件被外部程序改动过，
 *    后端返回 409 KBB010，此处给出「重新加载」而非静默覆盖。
 * 3. 撤销/重做用内置历史栈（限 100 步），不依赖受控 textarea 的原生 undo。
 */
export function DocumentEditor({ docId, isReadonly, onSaved }: DocumentEditorProps) {
  const queryClient = useQueryClient();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [draft, setDraft] = useState('');
  /** 已保存内容的 sha256，作为下次保存的乐观锁基准 */
  const [baseSha, setBaseSha] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  /** 冲突标记：保存被 409 拒绝后置 true，需用户显式处理 */
  const [conflict, setConflict] = useState(false);
  /** 撤销/重做历史栈 */
  const pastRef = useRef<Snapshot[]>([]);
  const futureRef = useRef<Snapshot[]>([]);

  const {
    data: content,
    isLoading,
    error: loadError,
    refetch,
  } = useQuery({
    queryKey: [...documentKeys.detail(docId), 'content'] as const,
    queryFn: () => documentApi.getContent(docId),
    staleTime: Infinity,
  });

  const isMarkdown = isMarkdownExt(content?.ext);

  // 载入/切换文档时重置编辑态。docId 变化必须重置，否则会带着上一篇的草稿。
  useEffect(() => {
    if (!content) return;
    setDraft(content.content);
    setBaseSha(content.sha256);
    setConflict(false);
    pastRef.current = [];
    futureRef.current = [];
  }, [content]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      return documentApi.updateContent(docId, {
        content: draft,
        expectedSha256: baseSha,
      });
    },
    onSuccess: (result) => {
      setBaseSha(result.sha256);
      setConflict(false);
      // 保存后后端重新解析并重建索引，预览/详情/列表都需失效
      queryClient.invalidateQueries({ queryKey: documentKeys.preview(docId) });
      queryClient.invalidateQueries({ queryKey: documentKeys.detail(docId) });
      onSaved?.();

      if (result.reindexed) {
        notifySuccess('已保存，索引已同步更新');
      } else if (result.reindexError) {
        notifySuccess('已保存，但索引未更新（AI 服务不可用），可在设置中重建索引');
      } else {
        notifySuccess('已保存');
      }
    },
    onError: (err) => {
      const code = (err as { code?: string }).code;
      if (code === 'KBB010') {
        setConflict(true);
      }
      notifyError(err, '保存失败，请稍后重试');
    },
  });

  const isDirty = content !== undefined && draft !== content.content;
  const canSave = isDirty && !isReadonly && !saveMutation.isPending && !conflict;

  const handleSave = useCallback(() => {
    if (!canSave) return;
    saveMutation.mutate();
  }, [canSave, saveMutation]);

  const handleReload = useCallback(() => {
    setConflict(false);
    refetch();
  }, [refetch]);

  const handleRevert = useCallback(() => {
    if (!content) return;
    pastRef.current.push({ text: draft, sel: { start: 0, end: 0 } });
    futureRef.current = [];
    setDraft(content.content);
  }, [content, draft]);

  // Ctrl/Cmd + S 保存
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave]);

  const previewHtml = useMemo(
    () => (isMarkdown ? renderMarkdown(draft) : ''),
    [isMarkdown, draft],
  );

  // ── 选区读取与光标还原 ──────────────────────────────────────────────
  const currentSel = useCallback((): Sel => {
    const el = textareaRef.current;
    if (!el) return { start: draft.length, end: draft.length };
    return { start: el.selectionStart, end: el.selectionEnd };
  }, [draft.length]);

  const restoreCaret = useCallback((sel: Sel) => {
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(sel.start, sel.end);
    });
  }, []);

  /** 提交一次编辑：压入历史、写入草案、还原光标 */
  const commit = useCallback((next: { text: string; sel: Sel }) => {
    setDraft((prev) => {
      pastRef.current = [...pastRef.current.slice(-99), { text: prev, sel: { start: 0, end: 0 } }];
      futureRef.current = [];
      return next.text;
    });
    restoreCaret(next.sel);
  }, [restoreCaret]);

  const runCommand = useCallback(
    (fn: (text: string, sel: Sel) => { text: string; sel: Sel }) => {
      if (isReadonly) return;
      commit(fn(draft, currentSel()));
    },
    [draft, currentSel, commit, isReadonly],
  );

  const handleUndo = useCallback(() => {
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push({ text: draft, sel: currentSel() });
    setDraft(prev.text);
    restoreCaret(prev.sel);
  }, [draft, currentSel, restoreCaret]);

  const handleRedo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push({ text: draft, sel: currentSel() });
    setDraft(next.text);
    restoreCaret(next.sel);
  }, [draft, currentSel, restoreCaret]);

  const onTextareaChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const v = e.target.value;
      setDraft((prev) => {
        if (prev !== v) {
          pastRef.current = [...pastRef.current.slice(-99), { text: prev, sel: { start: 0, end: 0 } }];
          futureRef.current = [];
        }
        return v;
      });
    },
    [],
  );

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <svg className="h-6 w-6 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
          </svg>
          <span className="text-caption text-text-secondary">读取文件内容…</span>
        </div>
      </div>
    );
  }

  if (loadError || !content) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8">
        <p className="text-body-sm text-error">无法编辑此文件</p>
        <p className="text-caption text-text-tertiary">
          该文件不是文本类型，或读取失败（仅支持 md / txt / json 等文本类文件在线编辑）
        </p>
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          重试
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden" data-testid="kb-document-editor">
      {/* 工具栏（液压仪表风格） */}
      <Toolbar
        isMarkdown={isMarkdown}
        viewMode={viewMode}
        setViewMode={setViewMode}
        disabled={isReadonly}
        canUndo={pastRef.current.length > 0}
        canRedo={futureRef.current.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        runCommand={runCommand}
      />

      {/* 文件名/状态条 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-3 py-1.5">
        <span className="truncate text-body-sm font-medium text-text-primary">
          {content.fileName}
        </span>
        <span className="shrink-0 text-caption text-text-tertiary tabular-nums">
          {draft.length} 字符
        </span>
        {isDirty && (
          <span className="shrink-0 rounded bg-warning-50 px-1.5 py-0.5 text-caption text-warning">
            未保存
          </span>
        )}
        {isReadonly && (
          <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-caption text-text-tertiary">
            只读
          </span>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={handleRevert}
            disabled={!isDirty || saveMutation.isPending}
          >
            撤销修改
          </Button>
          <Button
            variant="solid"
            size="xs"
            onClick={handleSave}
            disabled={!canSave}
            title="Ctrl / Cmd + S"
          >
            {saveMutation.isPending ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>

      {/* 冲突横幅：文件被外部程序改动，必须用户显式处理 */}
      {conflict && (
        <div className="flex shrink-0 items-start gap-2 border-b border-error-200 bg-error-50 px-3 py-2 text-caption text-error">
          <svg className="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <span className="flex-1">
            文件在编辑期间已被其他程序修改。为避免覆盖，本次保存已中止。
          </span>
          <button
            className="shrink-0 underline hover:opacity-80"
            onClick={handleReload}
          >
            重新加载（丢弃我的修改）
          </button>
        </div>
      )}

      {/* 编辑区 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 编辑框 */}
        {viewMode !== 'preview' && (
          <textarea
            ref={textareaRef}
            className={cn(
              'h-full resize-none bg-bg p-4 font-mono text-body-sm leading-relaxed text-text-primary outline-none kb-scrollbar-thin',
              viewMode === 'split' ? 'w-1/2 border-r border-border' : 'w-full',
            )}
            value={draft}
            onChange={onTextareaChange}
            readOnly={isReadonly}
            spellCheck={false}
            placeholder="在此输入 Markdown 内容…"
            data-testid="kb-editor-textarea"
          />
        )}

        {/* Markdown 实时预览 */}
        {isMarkdown && viewMode !== 'edit' && (
          <div
            className={cn(
              'h-full overflow-auto bg-bg p-4 kb-scrollbar-thin',
              viewMode === 'split' ? 'w-1/2' : 'w-full',
            )}
            data-testid="kb-editor-preview"
          >
            <div
              className="kb-markdown-body text-body-sm text-text-primary"
              // 内容已由 renderMarkdown 全量转义，不含可执行脚本
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
          </div>
        )}

        {/* 非 Markdown 且切到预览：后端不渲染纯文本，给出说明而非空白 */}
        {!isMarkdown && viewMode === 'preview' && (
          <div className="flex h-full w-full items-center justify-center text-caption text-text-tertiary">
            纯文本无渲染预览，请切回「编辑」视图
          </div>
        )}
      </div>

      {/* 状态栏 */}
      <div className="flex shrink-0 items-center gap-2 border-t border-border bg-surface px-3 py-1 text-caption text-text-tertiary">
        <span className="tabular-nums">基准版本 {baseSha ? baseSha.slice(0, 8) : '—'}</span>
        <span className="ml-auto">Ctrl / Cmd + S 保存</span>
      </div>
    </div>
  );
}

/* ── 工具栏组件 ─────────────────────────────────────────────────────── */
interface ToolbarProps {
  isMarkdown: boolean;
  viewMode: ViewMode;
  setViewMode: (m: ViewMode) => void;
  disabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  runCommand: (fn: (text: string, sel: Sel) => { text: string; sel: Sel }) => void;
}

const INLINE_ITEMS = [
  { key: 'bold', label: 'B', title: '加粗 (Ctrl+B)', cls: 'font-bold' },
  { key: 'italic', label: 'I', title: '斜体 (Ctrl+I)', cls: 'italic' },
  { key: 'strike', label: 'S̶', title: '删除线', cls: 'line-through' },
  { key: 'code', label: '<>', title: '行内代码', cls: 'font-mono' },
] as const;

function Toolbar({
  isMarkdown,
  viewMode,
  setViewMode,
  disabled,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  runCommand,
}: ToolbarProps) {
  const btn = cn(
    'flex h-7 min-w-[26px] items-center justify-center rounded px-1.5 text-caption text-text-secondary',
    'transition-colors duration-fast hover:bg-surface-hover hover:text-text-primary',
    'disabled:pointer-events-none disabled:opacity-40',
  );

  const divider = <span className="mx-1 h-5 w-px shrink-0 bg-border" />;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border bg-surface px-2 py-1">
      {/* 标题/正文层级 */}
      <select
        className={cn(btn, 'h-7 appearance-none bg-transparent px-1.5 text-caption')}
        disabled={disabled}
        title="标题层级"
        aria-label="标题层级"
        value={-1}
        onChange={(e) => {
          const level = Number(e.target.value);
          runCommand((t, s) => toggleHeading(t, s, level));
          e.target.value = '-1';
        }}
      >
        <option value={-1} disabled>
          {BLOCK_LABELS[0]}
        </option>
        {BLOCK_LEVELS.map((l) => (
          <option key={l} value={l}>
            {BLOCK_LABELS[l]}
          </option>
        ))}
      </select>

      {divider}

      <button
        type="button"
        className={btn}
        title="引用"
        disabled={disabled}
        onClick={() => runCommand((t, s) => toggleQuote(t, s))}
      >
        ❝
      </button>
      <button
        type="button"
        className={btn}
        title="代码块"
        disabled={disabled}
        onClick={() => runCommand((t, s) => toggleCodeBlock(t, s))}
      >
        {'{ }'}
      </button>
      <button
        type="button"
        className={btn}
        title="分割线"
        disabled={disabled}
        onClick={() => runCommand((t, s) => insertHr(t, s))}
      >
        —
      </button>
      <button
        type="button"
        className={btn}
        title="插入表格"
        disabled={disabled}
        onClick={() => runCommand((t, s) => insertTable(t, s))}
      >
        ▦
      </button>

      {divider}

      {INLINE_ITEMS.map((it) => (
        <button
          key={it.key}
          type="button"
          className={cn(btn, it.cls)}
          title={it.title}
          disabled={disabled}
          onClick={() => runCommand((t, s) => inlineCommand(t, s, it.key))}
        >
          {it.label}
        </button>
      ))}
      <button
        type="button"
        className={btn}
        title="链接"
        disabled={disabled}
        onClick={() => runCommand((t, s) => inlineCommand(t, s, 'link'))}
      >
        🔗
      </button>
      <button
        type="button"
        className={btn}
        title="图片"
        disabled={disabled}
        onClick={() => runCommand((t, s) => inlineCommand(t, s, 'image'))}
      >
        🖼
      </button>

      {divider}

      <button
        type="button"
        className={btn}
        title="无序列表"
        disabled={disabled}
        onClick={() => runCommand((t, s) => toggleUl(t, s))}
      >
        •••
      </button>
      <button
        type="button"
        className={btn}
        title="有序列表"
        disabled={disabled}
        onClick={() => runCommand((t, s) => toggleOl(t, s))}
      >
        1.
      </button>
      <button
        type="button"
        className={btn}
        title="任务列表"
        disabled={disabled}
        onClick={() => runCommand((t, s) => toggleTaskList(t, s))}
      >
        ☑
      </button>

      {divider}

      <button type="button" className={btn} title="撤销 (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}>
        ↶
      </button>
      <button type="button" className={btn} title="重做 (Ctrl+Y)" disabled={!canRedo} onClick={onRedo}>
        ↷
      </button>

      <div className="ml-auto flex shrink-0 items-center gap-1">
        {isMarkdown && (
          <div className="flex items-center overflow-hidden rounded border border-border">
            {(['edit', 'split', 'preview'] as ViewMode[]).map((mode) => (
              <button
                key={mode}
                className={cn(
                  'px-2 py-1 text-caption transition-colors',
                  viewMode === mode
                    ? 'bg-primary text-fg-on-solid'
                    : 'bg-transparent text-text-secondary hover:bg-surface-hover',
                )}
                onClick={() => setViewMode(mode)}
                aria-pressed={viewMode === mode}
              >
                {mode === 'edit' ? '编辑' : mode === 'split' ? '分屏' : '预览'}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

DocumentEditor.displayName = 'DocumentEditor';
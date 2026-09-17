// src/renderer/components/layout/OllamaLoading/OllamaLoading.tsx
import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';

type OllamaStatus = 'starting' | 'running' | 'noModel' | 'failed';

interface OllamaLoadingProps {
  /** 后端 API 基址（未就绪时由父组件轮询发现） */
  bootstrapUrl?: string;
  /** Ollama 就绪（running）后回调，由父组件切换到主界面 */
  onReady: () => void;
}

/**
 * 应用启动加载屏：显示「Ollama 启动中…」动画。
 *
 * 流程：
 * 1. 每 800ms 轮询 /internal/ollama-status
 * 2. status=running → 显示「就绪」→ 800ms 后调用 onReady()
 * 3. status=notRunning / noModel → 显示提示与重试按钮
 */
export function OllamaLoading({ bootstrapUrl, onReady }: OllamaLoadingProps) {
  const [status, setStatus] = useState<OllamaStatus>('starting');
  const [elapsed, setElapsed] = useState(0);
  const readyFired = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 轮询 Ollama 状态
  useEffect(() => {
    const base = bootstrapUrl?.replace(/\/internal\/bootstrap$/, '/internal') ?? '/internal';
    const check = async () => {
      try {
        const res = await fetch(`${base}/ollama-status`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { data?: { status: string } };
        const st = body.data?.status ?? 'notRunning';
        if (st === 'running') {
          setStatus('running');
          // 就绪后停止轮询，短暂展示后通知父组件
          if (timerRef.current) clearInterval(timerRef.current);
          if (!readyFired.current) {
            readyFired.current = true;
            setTimeout(onReady, 800);
          }
        } else if (st === 'noModel') {
          setStatus('noModel');
        } else {
          setStatus('starting');
        }
      } catch {
        setStatus('starting');
      }
    };

    void check();
    timerRef.current = setInterval(check, 800);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [bootstrapUrl, onReady]);

  // 启动计时
  useEffect(() => {
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const statusText: Record<OllamaStatus, string> = {
    starting: 'Ollama 启动中…',
    running: 'Ollama 已就绪',
    noModel: '正在准备嵌入模型…',
    failed: 'Ollama 启动失败',
  };

  return (
    <div className="flex h-full w-full flex-col items-center justify-center bg-[var(--color-bg)]">
      {/* 墨点 Logo */}
      <div className="relative mb-10 h-24 w-24">
        <motion.div
          className="absolute inset-0 rounded-full bg-[var(--color-primary)]"
          animate={{
            scale: [1, 1.15, 1],
            opacity: [0.7, 1, 0.7],
          }}
          transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
        />
        <motion.div
          className="absolute inset-3 rounded-full bg-[var(--color-bg)]"
          animate={{ scale: [1, 0.9, 1] }}
          transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
        />
        <motion.span
          className="absolute inset-0 flex items-center justify-center text-3xl text-[var(--color-text)]"
          animate={{ rotate: 360 }}
          transition={{ duration: 4, repeat: Infinity, ease: 'linear' }}
        >
          🦙
        </motion.span>
      </div>

      <h1 className="mb-3 font-serif text-xl font-semibold text-[var(--color-text)]">
        {statusText[status]}
      </h1>

      <div className="mb-6 flex items-center gap-1">
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="h-2 w-2 rounded-full bg-[var(--color-primary)]"
            animate={{ opacity: [0.3, 1, 0.3] }}
            transition={{ duration: 1, repeat: Infinity, delay: i * 0.2 }}
          />
        ))}
      </div>

      <p className="text-caption text-[var(--color-text-tertiary)]">
        {status === 'running'
          ? '正在进入知识库…'
          : status === 'noModel'
            ? '首次使用需下载嵌入模型（约 80MB），请稍候…'
            : '本地向量化引擎（Ollama + nomic-embed-text）正在就绪'}
      </p>
      <p className="mt-2 text-caption text-[var(--color-text-muted)]">
        {Math.floor(elapsed / 60)} 分 {elapsed % 60} 秒
      </p>

      {status === 'failed' && (
        <button
          type="button"
          onClick={() => setStatus('starting')}
          className="mt-6 rounded-md border border-[var(--color-border)] px-4 py-2 text-body-sm text-[var(--color-text-secondary)] hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
        >
          重试
        </button>
      )}
    </div>
  );
}

OllamaLoading.displayName = 'OllamaLoading';

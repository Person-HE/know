import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { AppProviders } from './app/providers';
import router from './app/router';
import { bootstrapToken } from './shared/api/client';
import './design/index.css';

/** 收起 index.html 里的启动画面（React 挂载前显示，避免白屏） */
function hideBootSplash(): void {
  document.getElementById('boot-splash')?.remove();
}

/** 启动画面文案更新（后端冷启动需要几秒，给用户明确反馈） */
function setBootStatus(text: string): void {
  const el = document.getElementById('boot-status');
  if (el) el.textContent = text;
}

/**
 * 等待主进程把 Python 后端拉起。
 * - Electron prod：主进程窗口先出、后端后台并行，这里等共享的就绪信号。
 * - 浏览器 dev：没有 kbBridge，直接放行（Vite proxy 场景下后端由外部启动）。
 */
async function waitForBackend(): Promise<boolean> {
  if (!window.kbBridge?.whenBackendReady) return true;
  setBootStatus('正在启动本地服务…');
  const t = setTimeout(() => setBootStatus('服务启动中，请稍候…'), 4000);
  // 兜底：主进程后端等待上限为 30s，这里放宽到 40s。万一 IPC 通道异常导致
  // Promise 永不 settle，也要放行让界面渲染，而不是永远卡在启动画面。
  const fallback = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 40000));
  try {
    return await Promise.race([window.kbBridge.whenBackendReady(), fallback]);
  } finally {
    clearTimeout(t);
  }
}

async function mount(): Promise<void> {
  const ready = await waitForBackend();
  if (!ready) {
    setBootStatus('本地服务启动失败，请查看日志或重启应用');
    return; // 保留启动画面，避免整屏白屏 / 满屏请求报错
  }

  setBootStatus('正在加载界面…');
  await bootstrapToken();

  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('#root 未找到');

  ReactDOM.createRoot(rootEl).render(
    <StrictMode>
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>
    </StrictMode>,
  );
  hideBootSplash();
}

void mount();

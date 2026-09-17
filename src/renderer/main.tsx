import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { Toaster } from 'sonner';
import queryClient from './api/queryClient';
import { bootstrapToken } from './api/client';
import router from './router';
import { OllamaLoading } from './components/layout/OllamaLoading/OllamaLoading';
import './styles/globals.css';

/**
 * 根挂载组件：在 Ollama 嵌入服务就绪前显示「Ollama 启动中…」加载屏。
 * 就绪后切换到主应用（RouterProvider）。
 */
function Root() {
  const [ollamaReady, setOllamaReady] = useState(false);

  if (!ollamaReady) {
    return (
      <OllamaLoading
        bootstrapUrl={window.kbBridge?.bootstrapUrl ?? '/internal/bootstrap'}
        onReady={() => setOllamaReady(true)}
      />
    );
  }

  return (
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <Toaster position="top-right" richColors closeButton />
        <ReactQueryDevtools initialIsOpen={false} />
      </QueryClientProvider>
    </React.StrictMode>
  );
}

async function mount(): Promise<void> {
  await bootstrapToken();

  ReactDOM.createRoot(document.getElementById('root')!).render(<Root />);
}

mount();

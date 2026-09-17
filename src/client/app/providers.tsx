import { useEffect, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import queryClient from '@/shared/api/queryClient';
import { useThemeStore } from '@/shared/stores';

/** 同步系统主题偏好到 useThemeStore */
function useSystemThemeSync(): void {
  const mode = useThemeStore((s) => s.mode);
  const setMode = useThemeStore((s) => s.setMode);

  useEffect(() => {
    if (mode !== 'system' || typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setMode('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [mode, setMode]);
}

export interface AppProvidersProps {
  children: ReactNode;
}

/**
 * 根 Provider：React Query + 主题 + Toaster（全局仅此一处）
 */
export function AppProviders({ children }: AppProvidersProps) {
  useSystemThemeSync();

  // 确保首帧即有正确的 theme class
  useEffect(() => {
    const { resolvedMode } = useThemeStore.getState();
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(resolvedMode);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <Toaster position="top-right" richColors closeButton />
    </QueryClientProvider>
  );
}

AppProviders.displayName = 'AppProviders';

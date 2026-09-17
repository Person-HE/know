import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

interface ThemeState {
  mode: ThemeMode;
  resolvedMode: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  /** Toggle light ↔ dark (leaves system) */
  toggle: () => void;
}

function getSystemMode(): ResolvedTheme {
  if (typeof window === 'undefined') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function resolveMode(mode: ThemeMode): ResolvedTheme {
  return mode === 'system' ? getSystemMode() : mode;
}

function applyMode(mode: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(mode);
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      mode: 'system',
      resolvedMode: getSystemMode(),
      setMode: (mode) => {
        const resolved = resolveMode(mode);
        applyMode(resolved);
        set({ mode, resolvedMode: resolved });
      },
      toggle: () => {
        const next: ThemeMode = get().resolvedMode === 'dark' ? 'light' : 'dark';
        get().setMode(next);
      },
    }),
    {
      name: 'kb-theme',
      onRehydrateStorage: () => (state) => {
        if (state) {
          const resolved = resolveMode(state.mode);
          applyMode(resolved);
          state.resolvedMode = resolved;
        }
      },
    },
  ),
);

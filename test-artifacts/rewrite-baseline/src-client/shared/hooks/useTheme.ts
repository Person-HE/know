import { useCallback, useEffect } from 'react';
import { useThemeStore } from '../stores/theme';
import type { ThemeMode, ResolvedTheme } from '../stores/theme';

export interface UseThemeResult {
  mode: ThemeMode;
  resolvedMode: ResolvedTheme;
  isDark: boolean;
  setMode: (mode: ThemeMode) => void;
  /** Toggle light ↔ dark */
  toggle: () => void;
  /** Cycle light → dark → system → light */
  cycleMode: () => void;
}

const CYCLE: ThemeMode[] = ['light', 'dark', 'system'];

/**
 * Theme access hook. Ensures the document class is applied on mount
 * (covers cases where persist rehydration has not run yet).
 */
export function useTheme(): UseThemeResult {
  const mode = useThemeStore((s) => s.mode);
  const resolvedMode = useThemeStore((s) => s.resolvedMode);
  const setMode = useThemeStore((s) => s.setMode);
  const toggle = useThemeStore((s) => s.toggle);

  useEffect(() => {
    const root = document.documentElement;
    if (!root.classList.contains('light') && !root.classList.contains('dark')) {
      root.classList.add(resolvedMode);
    }
  }, [resolvedMode]);

  const cycleMode = useCallback(() => {
    const idx = CYCLE.indexOf(mode);
    setMode(CYCLE[(idx + 1) % CYCLE.length]!);
  }, [mode, setMode]);

  return {
    mode,
    resolvedMode,
    isDark: resolvedMode === 'dark',
    setMode,
    toggle,
    cycleMode,
  };
}

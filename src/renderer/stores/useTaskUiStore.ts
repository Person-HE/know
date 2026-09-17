import { create } from 'zustand';

interface TaskUiState {
  pinnedTaskId: string | null;
  isPanelOpen: boolean;
  setPinnedTask: (id: string | null) => void;
  togglePanel: () => void;
  setPanelOpen: (open: boolean) => void;
}

export const useTaskUiStore = create<TaskUiState>()((set) => ({
  pinnedTaskId: null,
  isPanelOpen: false,
  setPinnedTask: (id) => set({ pinnedTaskId: id }),
  togglePanel: () => set((s) => ({ isPanelOpen: !s.isPanelOpen })),
  setPanelOpen: (open) => set({ isPanelOpen: open }),
}));

import { create } from 'zustand';

interface DraftBadgeState {
  pendingCount: number;
  setPendingCount: (count: number) => void;
}

export const useDraftBadgeStore = create<DraftBadgeState>()((set) => ({
  pendingCount: 0,
  setPendingCount: (count) => set({ pendingCount: count }),
}));

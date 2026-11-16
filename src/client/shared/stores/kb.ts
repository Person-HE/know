import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Current knowledge-base selection.
 * `currentKbId` is number; name/isReadonly are authoritative from backend detail only.
 */
interface KbState {
  currentKbId: number | null;
  currentKbName: string | null;
  isReadonly: boolean;
  /** Switch id only; name/isReadonly clear until backend detail writes back */
  setCurrentKbId: (id: number | null) => void;
  /** Authoritative write-back: driven only by GET /knowledge-bases/:id */
  setCurrentKb: (id: number | null, name: string | null, isReadonly?: boolean) => void;
  setIsReadonly: (readonly: boolean) => void;
}

export const useKbStore = create<KbState>()(
  persist(
    (set) => ({
      currentKbId: null,
      currentKbName: null,
      isReadonly: false,
      setCurrentKbId: (id) =>
        set({ currentKbId: id, currentKbName: null, isReadonly: false }),
      setCurrentKb: (id, name, isReadonly = false) =>
        set({ currentKbId: id, currentKbName: name, isReadonly }),
      setIsReadonly: (isReadonly) => set({ isReadonly }),
    }),
    {
      name: 'kb-current',
      // Persist only currentKbId: name/isReadonly come from backend detail,
      // avoiding stale localStorage values.
      partialize: (state) => ({
        currentKbId: state.currentKbId,
      }),
    },
  ),
);

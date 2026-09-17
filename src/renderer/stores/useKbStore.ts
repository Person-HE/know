import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface KbState {
  currentKbId: number | null;
  currentKbName: string | null;
  isReadonly: boolean;
  /** 仅切换当前 KB 的 id；name/isReadonly 置空等待后端详情回写（缺陷 #15） */
  setCurrentKbId: (id: number | null) => void;
  /** 权威回写：仅由后端 /knowledge-bases/:id 详情驱动（缺陷 #9 / #20 / #23） */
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
      // 只持久化 currentKbId：name/isReadonly 以「后端详情」为唯一权威，
      // 避免 localStorage 陈旧值与后端不一致（缺陷 #9 / #15 / #20 / #23）。
      partialize: (state) => ({
        currentKbId: state.currentKbId,
      }),
    },
  ),
);

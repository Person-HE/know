import { create } from 'zustand';

interface SelectionState {
  selectedNodePath: string | null;
  selectedDocId: string | null;
  setSelectedNode: (path: string | null) => void;
  setSelectedDoc: (docId: string | null) => void;
  clearSelection: () => void;
}

export const useSelectionStore = create<SelectionState>()((set) => ({
  selectedNodePath: null,
  selectedDocId: null,
  setSelectedNode: (path) => set({ selectedNodePath: path }),
  setSelectedDoc: (docId) => set({ selectedDocId: docId }),
  clearSelection: () => set({ selectedNodePath: null, selectedDocId: null }),
}));

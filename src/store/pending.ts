import { create } from "zustand";

interface PendingState {
  files: File[];
  setFiles: (files: File[]) => void;
  clear: () => void;
  /** Consume pending files (returns and clears). */
  take: () => File[];
}

export const usePendingStore = create<PendingState>()((set, get) => ({
  files: [],
  setFiles: (files) => set({ files }),
  clear: () => set({ files: [] }),
  take: () => {
    const files = get().files;
    set({ files: [] });
    return files;
  },
}));

import { create } from 'zustand';
import type { SourceFile } from '../transfer/types';

type State = {
  pending: SourceFile[];
  add: (files: SourceFile[]) => void;
  /** Hand the pending files to the send screen and clear them. */
  take: () => SourceFile[];
};

/** Files shared to Abot from another app, waiting for the send screen (memory only). */
export const useShared = create<State>()((set, get) => ({
  pending: [],
  add: (files) => files.length && set((s) => ({ pending: [...s.pending, ...files] })),
  take: () => {
    const files = get().pending;
    if (files.length) set({ pending: [] });
    return files;
  },
}));

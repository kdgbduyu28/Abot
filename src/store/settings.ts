import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Lang } from '../i18n';

export type ThemePref = 'system' | 'light' | 'dark';

type State = {
  theme: ThemePref;
  lang: Lang;
  set: (s: Partial<Pick<State, 'theme' | 'lang'>>) => void;
};

const NOOP = { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} };

/** Only settings are stored; nothing about files or rooms is ever kept. */
export const useSettings = create<State>()(
  persist(
    (set) => ({ theme: 'system', lang: 'en', set: (s) => set(s) }),
    {
      name: 'abot-settings',
      storage: createJSONStorage(() => (typeof window === 'undefined' ? NOOP : AsyncStorage)),
      partialize: (s) => ({ theme: s.theme, lang: s.lang }),
    },
  ),
);

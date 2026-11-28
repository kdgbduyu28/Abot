/**
 * Android foreground service that keeps a transfer alive with the screen off.
 * On web and in tests the native module is absent and every call is a no-op.
 */
import { requireOptionalNativeModule } from 'expo-modules-core';

type Native = {
  update(title: string, text: string, progress: number): boolean;
  stop(): void;
};

const native = requireOptionalNativeModule<Native>('AbotBackground');

export const background = {
  available: !!native,
  /** Start (or update) the ongoing notification. progress 0-100, or -1 for indeterminate. */
  update(title: string, text: string, progress = -1): boolean {
    return native?.update(title, text, Math.round(progress)) ?? false;
  },
  stop(): void {
    native?.stop();
  },
};

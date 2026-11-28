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

/** A file another app shared to Abot through the Android share sheet. */
export type SharedFile = { uri: string; name: string; size: number; type: string };

type ShareNative = {
  takeSharedFiles(): SharedFile[];
  read(uri: string, offset: number, length: number): Promise<Uint8Array>;
  release(uri: string): void;
  addListener(event: 'onShare', cb: (e: { files: SharedFile[] }) => void): { remove(): void };
};

const shareNative = requireOptionalNativeModule<ShareNative>('AbotShare');

export const share = {
  available: !!shareNative,
  /** Files from the share that launched the app (once). */
  take(): SharedFile[] {
    return shareNative?.takeSharedFiles() ?? [];
  },
  /** Shares that arrive while the app is already open. */
  listen(cb: (files: SharedFile[]) => void): () => void {
    const sub = shareNative?.addListener('onShare', (e) => cb(e.files));
    return () => sub?.remove();
  },
  read(uri: string, offset: number, length: number): Promise<Uint8Array> {
    if (!shareNative) return Promise.reject(new Error('Share module unavailable'));
    return shareNative.read(uri, offset, length);
  },
  release(uri: string): void {
    shareNative?.release(uri);
  },
};

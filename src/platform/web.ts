/** Browser adapters: picking files, saving downloads, keeping the screen on, in-app browser detection. */
import { MEMORY_WARN_BYTES } from '../protocol/constants';
import { safeFileName, type FileMeta } from '../protocol/frames';
import type { FileWriter, Saver, SourceFile } from '../transfer/types';

export const isWeb = typeof window !== 'undefined' && typeof document !== 'undefined';

export function fromFile(f: File): SourceFile {
  return {
    name: f.name,
    size: f.size,
    type: f.type,
    lastModified: f.lastModified,
    slice: async (a, b) => new Uint8Array(await f.slice(a, b).arrayBuffer()),
  };
}

export function siteOrigin(): string {
  return isWeb ? window.location.origin : '';
}

/** Opens the system file chooser. Must run inside a click handler. */
export function pickFiles(): Promise<SourceFile[]> {
  return pickWebFiles().then((files) => files.map(fromFile));
}

function pickWebFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.style.display = 'none';
    input.onchange = () => {
      resolve(Array.from(input.files ?? []));
      input.remove();
    };
    input.oncancel = () => {
      resolve([]);
      input.remove();
    };
    document.body.appendChild(input);
    input.click();
  });
}

// ---- saving ----

type Picker = {
  showDirectoryPicker?: (o?: { mode?: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  showSaveFilePicker?: (o?: { suggestedName?: string }) => Promise<FileSystemFileHandle>;
};

export type SaveMode = 'folder' | 'file' | 'memory';

/** The best way this browser can save, for this many files. */
export function saveMode(fileCount: number, w: Picker = isWeb ? (window as unknown as Picker) : {}): SaveMode {
  if (fileCount > 1 && w.showDirectoryPicker) return 'folder';
  if (fileCount === 1 && w.showSaveFilePicker) return 'file';
  if (w.showDirectoryPicker) return 'folder';
  return 'memory';
}

export function needsMemoryWarning(mode: SaveMode, totalBytes: number): boolean {
  return mode === 'memory' && totalBytes > MEMORY_WARN_BYTES;
}

/** Batches small chunk writes into ~1 MiB disk writes. */
function buffered(stream: FileSystemWritableFileStream): FileWriter {
  const LIMIT = 1024 * 1024;
  let parts: Uint8Array[] = [];
  let size = 0;
  const flush = async () => {
    if (!size) return;
    const blob = new Blob(parts as BlobPart[]);
    parts = [];
    size = 0;
    await stream.write(blob);
  };
  return {
    write: async (b) => {
      parts.push(b);
      size += b.length;
      if (size >= LIMIT) await flush();
    },
    close: async () => {
      await flush();
      await stream.close();
    },
    abort: async () => {
      parts = [];
      await stream.abort().catch(() => undefined);
    },
  };
}

function memoryWriter(meta: FileMeta): FileWriter {
  let parts: Uint8Array[] = [];
  return {
    write: async (b) => void parts.push(b),
    close: async () => {
      const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: meta.type || 'application/octet-stream' }));
      parts = [];
      const a = document.createElement('a');
      a.href = url;
      a.download = safeFileName(meta.name);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    abort: async () => void (parts = []),
  };
}

async function uniqueName(dir: FileSystemDirectoryHandle, name: string): Promise<string> {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 0; i < 1000; i++) {
    const candidate = i === 0 ? name : `${stem} (${i})${ext}`;
    try {
      await dir.getFileHandle(candidate);
    } catch {
      return candidate;
    }
  }
  return `${stem}-${Date.now()}${ext}`;
}

/**
 * Ask where to save. Call straight from the Download button's click so the
 * picker is allowed. Returns null if the person cancels the picker.
 */
export async function chooseSaver(files: FileMeta[]): Promise<Saver | null> {
  const mode = saveMode(files.length);
  const w = window as unknown as Picker;
  try {
    if (mode === 'folder') {
      const dir = await w.showDirectoryPicker!({ mode: 'readwrite' });
      return {
        mode: 'disk',
        open: async (meta) => {
          const handle = await dir.getFileHandle(await uniqueName(dir, safeFileName(meta.name)), { create: true });
          return buffered(await handle.createWritable());
        },
      };
    }
    if (mode === 'file') {
      const handle = await w.showSaveFilePicker!({ suggestedName: safeFileName(files[0].name) });
      return { mode: 'disk', open: async () => buffered(await handle.createWritable()) };
    }
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') return null;
    // Picker blocked or unsupported in practice: fall back to memory.
  }
  return { mode: 'memory', open: async (meta) => memoryWriter(meta) };
}

// ---- keeping the sender alive ----

type WakeLockSentinelLike = { release(): Promise<void> };

/** Keep the screen on while sending. Returns a release function. */
export function keepAwake(): () => void {
  if (!isWeb) return () => undefined;
  const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<WakeLockSentinelLike> } };
  let lock: WakeLockSentinelLike | null = null;
  let active = true;
  const acquire = () => {
    if (active && document.visibilityState === 'visible') {
      nav.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => undefined);
    }
  };
  acquire();
  document.addEventListener('visibilitychange', acquire);
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', acquire);
    void lock?.release().catch(() => undefined);
  };
}

/** Android-only foreground service; browsers rely on the wake lock and the open tab. */
export function transferNotice(_title: string, _text: string, _progress = -1): void {}

export function endTransferNotice(): void {}

/** Ask the browser to confirm before closing the tab while `busy()` is true. */
export function guardUnload(busy: () => boolean): () => void {
  if (!isWeb) return () => undefined;
  const onBefore = (e: BeforeUnloadEvent) => {
    if (busy()) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBefore);
  return () => window.removeEventListener('beforeunload', onBefore);
}

// ---- in-app browsers ----

export type InApp = 'messenger' | 'facebook' | 'instagram' | 'line' | 'tiktok' | null;

export function detectInApp(ua: string): InApp {
  if (/\bFB_IAB\b.*\bMESSENGER\b|\bMessengerForiOS\b|\bFBAN\/Messenger/i.test(ua)) return 'messenger';
  if (/\bFBAN\b|\bFBAV\b|\bFB_IAB\b/i.test(ua)) return 'facebook';
  if (/\bInstagram\b/i.test(ua)) return 'instagram';
  if (/\bLine\//i.test(ua)) return 'line';
  if (/\bmusical_ly\b|\bBytedanceWebview\b|\bTikTok\b/i.test(ua)) return 'tiktok';
  return null;
}

export function isAndroid(ua: string): boolean {
  return /Android/i.test(ua);
}

export function userAgent(): string {
  return isWeb ? navigator.userAgent : '';
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard?.writeText(text);
}

/** The #fragment of the current page (the room and key of a share link). */
export async function linkFragment(): Promise<string> {
  return isWeb ? window.location.hash : '';
}

/** Called when a new share link arrives while the screen is open. */
export function onLinkFragment(cb: (fragment: string) => void): () => void {
  if (!isWeb) return () => undefined;
  const on = () => cb(window.location.hash);
  window.addEventListener('hashchange', on);
  return () => window.removeEventListener('hashchange', on);
}

/** Files from a drag-and-drop event. */
export function filesFromDrop(e: unknown): SourceFile[] {
  return Array.from((e as DragEvent).dataTransfer?.files ?? []).map(fromFile);
}

// No Android `intent://` hop to Chrome: an intent URL can't carry the page's
// #fragment, and the room key lives there. The banner offers "Copy link" instead.

/** Android share-sheet files; the web has no share target. */
export function takeSharedFiles(): SourceFile[] {
  return [];
}

export function onSharedFiles(_cb: (files: SourceFile[]) => void): () => void {
  return () => undefined;
}

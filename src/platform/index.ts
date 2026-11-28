/**
 * Native (Android) build. Metro uses index.web.ts for the browser, so every
 * export here must match web.ts in name and shape.
 */
import * as Clipboard from 'expo-clipboard';
import { Directory, File, type FileHandle } from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as Linking from 'expo-linking';
import { PermissionsAndroid, Platform } from 'react-native';
import { background, share, type SharedFile } from '../../modules/abot-native';
import { safeFileName, type FileMeta } from '../protocol/frames';
import type { FileWriter, Saver, SourceFile } from '../transfer/types';

export const isWeb = false;

/** The public site; share links point here so receivers need no app. */
export const SITE_ORIGIN = (process.env.EXPO_PUBLIC_SITE_URL ?? 'https://abot-ph.pages.dev').replace(/\/$/, '');

export function siteOrigin(): string {
  return SITE_ORIGIN;
}

export function fromFile(f: File): SourceFile {
  let handle: FileHandle | null = null;
  return {
    name: f.name,
    size: f.size ?? 0,
    type: f.type ?? '',
    lastModified: Date.now(),
    // FileHandle reads are synchronous, so interleaved receivers can't race on `offset`.
    slice: async (a, b) => {
      handle ??= f.open();
      handle.offset = a;
      return handle.readBytes(b - a);
    },
  };
}

export async function pickFiles(): Promise<SourceFile[]> {
  const res = await File.pickFileAsync({ multipleFiles: true });
  if (res.canceled) return [];
  return res.result.map(fromFile);
}

export type SaveMode = 'folder' | 'file' | 'memory';

export function saveMode(_fileCount: number): SaveMode {
  return 'folder';
}

export function needsMemoryWarning(_mode: SaveMode, _totalBytes: number): boolean {
  return false;
}

/** Batches chunk writes into ~1 MiB native calls. */
function handleWriter(file: File): FileWriter {
  const LIMIT = 1024 * 1024;
  const handle = file.open();
  let parts: Uint8Array[] = [];
  let size = 0;
  const flush = () => {
    if (!size) return;
    const buf = new Uint8Array(size);
    let o = 0;
    for (const p of parts) {
      buf.set(p, o);
      o += p.length;
    }
    parts = [];
    size = 0;
    handle.writeBytes(buf);
  };
  return {
    write: async (b) => {
      parts.push(b);
      size += b.length;
      if (size >= LIMIT) flush();
    },
    close: async () => {
      flush();
      handle.close();
    },
    abort: async () => {
      parts = [];
      handle.close();
      try {
        file.delete();
      } catch {
        // Already gone.
      }
    },
  };
}

/** Ask for a folder (Android's folder picker), then write each file into it. */
export async function chooseSaver(_files: FileMeta[]): Promise<Saver | null> {
  let dir: Directory;
  try {
    dir = await Directory.pickDirectoryAsync();
  } catch {
    return null;
  }
  return {
    mode: 'disk',
    open: async (meta) => handleWriter(dir.createFile(safeFileName(meta.name), meta.type || 'application/octet-stream')),
  };
}

let askedNotifications = false;

/**
 * Show (or update) the ongoing transfer notification. On Android this runs a
 * foreground service so sending continues with the screen off. Call it first
 * while the app is on screen: Android 12+ won't start the service from the background.
 */
export function transferNotice(title: string, text: string, progress = -1): void {
  if (!askedNotifications && Platform.OS === 'android' && Number(Platform.Version) >= 33) {
    askedNotifications = true;
    // Without this the service still runs; the notification is just hidden.
    void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
  }
  background.update(title, text, progress);
}

export function endTransferNotice(): void {
  background.stop();
}

const KEEP_AWAKE_TAG = 'abot-sending';

export function keepAwake(): () => void {
  void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
  return () => deactivateKeepAwake(KEEP_AWAKE_TAG);
}

/** Nothing to guard on native: there is no tab to close. */
export function guardUnload(_busy: () => boolean): () => void {
  return () => undefined;
}

export type InApp = 'messenger' | 'facebook' | 'instagram' | 'line' | 'tiktok' | null;

export function detectInApp(_ua: string): InApp {
  return null;
}

export function isAndroid(_ua: string): boolean {
  return true;
}

export function userAgent(): string {
  return '';
}

export async function copyText(text: string): Promise<void> {
  await Clipboard.setStringAsync(text);
}

/** Called when a share link opens the app while it's already running. */
export function onLinkFragment(cb: (fragment: string) => void): () => void {
  const sub = Linking.addEventListener('url', ({ url }) => {
    const i = url.indexOf('#');
    if (i >= 0) cb(url.slice(i));
  });
  return () => sub.remove();
}

/** No drag and drop on phones. */
export function filesFromDrop(_e: unknown): SourceFile[] {
  return [];
}

/** The #fragment of the link that opened this screen (deep link into /r). */
export async function linkFragment(): Promise<string> {
  const url = await Linking.getInitialURL();
  const i = url?.indexOf('#') ?? -1;
  return url && i >= 0 ? url.slice(i) : '';
}

/** A file shared from another app, read by byte range through the native module. */
function fromShared(f: SharedFile): SourceFile {
  return {
    name: f.name,
    size: f.size,
    type: f.type,
    lastModified: Date.now(),
    slice: (a, b) => share.read(f.uri, a, b - a),
  };
}

/** Files shared to Abot from another app's share sheet when it launched (once). */
export function takeSharedFiles(): SourceFile[] {
  return share.take().map(fromShared);
}

/** Files shared to Abot while it's already running. */
export function onSharedFiles(cb: (files: SourceFile[]) => void): () => void {
  return share.listen((files) => cb(files.map(fromShared)));
}

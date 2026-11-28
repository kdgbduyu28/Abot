import type { FileMeta } from '../protocol/frames';

/** A file the sender can read in pieces. Web wraps File; Android (v2) will wrap a content URI. */
export interface SourceFile {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  slice(start: number, end: number): Promise<Uint8Array>;
}

export interface FileWriter {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

/** Where the receiver puts files: straight to disk, or memory then a download. */
export interface Saver {
  mode: 'disk' | 'memory';
  open(meta: FileMeta): Promise<FileWriter>;
}

export type Via = 'direct' | 'relay' | null;

export type SignalStatus = 'connecting' | 'open' | 'closed';

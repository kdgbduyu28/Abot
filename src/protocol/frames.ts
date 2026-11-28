/**
 * Data channel messages. Control messages are JSON strings; file data are
 * binary frames: [u8 kind=1][u16 fileId][u32 chunkIndex][payload].
 */

export type FileMeta = { id: number; name: string; size: number; type: string; lastModified: number };

export type Manifest = { files: FileMeta[]; chunkSize: number };

export type Control =
  | { t: 'pin-challenge'; nonce: string }
  | { t: 'pin-response'; mac: string }
  | { t: 'pin-result'; ok: boolean; triesLeft: number }
  | { t: 'manifest'; manifest: Manifest }
  /** Start (fromChunk 0) or resume a file. */
  | { t: 'request'; fileId: number; fromChunk: number }
  /** Receiver has safely stored every chunk below `chunk`. */
  | { t: 'ack'; fileId: number; chunk: number }
  | { t: 'file-end'; fileId: number; chunks: number; sha256: string }
  | { t: 'cancel' }
  | { t: 'done' }
  | { t: 'error'; code: 'pin-locked' | 'file-unreadable' | 'stopped' };

export const FRAME_CHUNK = 1;
export const FRAME_HEADER = 7;

export function encodeChunk(fileId: number, index: number, payload: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(FRAME_HEADER + payload.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, FRAME_CHUNK);
  view.setUint16(1, fileId);
  view.setUint32(3, index);
  out.set(payload, FRAME_HEADER);
  return out.buffer;
}

export type ChunkFrame = { fileId: number; index: number; payload: Uint8Array };

export function decodeChunk(data: ArrayBuffer): ChunkFrame | null {
  if (data.byteLength < FRAME_HEADER) return null;
  const view = new DataView(data);
  if (view.getUint8(0) !== FRAME_CHUNK) return null;
  return { fileId: view.getUint16(1), index: view.getUint32(3), payload: new Uint8Array(data, FRAME_HEADER) };
}

export function chunkCount(size: number, chunkSize: number): number {
  return Math.max(1, Math.ceil(size / chunkSize));
}

export function parseControl(raw: string): Control | null {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && typeof v.t === 'string' ? (v as Control) : null;
  } catch {
    return null;
  }
}

/** Strip path parts and control characters from a name a peer sent us. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^\.+/, '').trim();
  return (clean || 'file').slice(0, 200);
}

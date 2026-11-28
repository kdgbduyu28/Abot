import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from '../protocol/encoding';
import type { SourceFile } from './types';

const READ = 1024 * 1024;

export type Hasher = { update(b: Uint8Array): void; hex(): string };

export function newHasher(): Hasher {
  const h = sha256.create();
  return { update: (b) => void h.update(b), hex: () => toHex(h.digest()) };
}

/** SHA-256 of a whole file, read in 1 MiB pieces so memory stays flat. */
export async function hashFile(f: SourceFile): Promise<string> {
  const h = newHasher();
  for (let off = 0; off < f.size; off += READ) {
    h.update(await f.slice(off, Math.min(f.size, off + READ)));
  }
  return h.hex();
}

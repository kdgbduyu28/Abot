/**
 * Sealed signaling: every payload exchanged through the Worker is AES-256-GCM
 * encrypted with a key derived from the link key, which lives only in the URL
 * fragment. The Worker can't read or forge SDP, so it can't swap the DTLS
 * fingerprints, so the data channel's DTLS is end-to-end.
 *
 * Pure JS (@noble) rather than WebCrypto, so the same code runs in browsers,
 * the Worker and React Native on Android, which has no `crypto.subtle`.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, fromB64url, randomBytes, toB64url, utf8 } from './encoding';

export const LINK_KEY_BYTES = 32;
const NONCE_BYTES = 12;

/** A derived 256-bit AES-GCM key. */
export type SealKey = Uint8Array;

/** What peers say to each other inside a sealed envelope. */
export type SignalPayload =
  | { k: 'hello'; v: number; clientId: string }
  | { k: 'offer'; sdp: string }
  | { k: 'answer'; sdp: string }
  | { k: 'ice'; candidate: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null } };

export async function deriveSealKey(linkKey: Uint8Array): Promise<SealKey> {
  return hkdf(sha256, linkKey, new Uint8Array(0), utf8.encode('abot-signal-v1'), 32);
}

export async function seal(key: SealKey, payload: SignalPayload): Promise<string> {
  const nonce = randomBytes(NONCE_BYTES);
  const ct = gcm(key, nonce).encrypt(utf8.encode(JSON.stringify(payload)));
  return toB64url(concatBytes(nonce, ct));
}

/** Returns null when the message wasn't sealed with this room's key or was tampered with. */
export async function open(key: SealKey, sealed: string): Promise<SignalPayload | null> {
  const bytes = fromB64url(sealed);
  if (!bytes || bytes.length <= NONCE_BYTES) return null;
  try {
    const pt = gcm(key, bytes.subarray(0, NONCE_BYTES)).decrypt(bytes.subarray(NONCE_BYTES));
    const v = JSON.parse(utf8.decode(pt));
    return v && typeof v === 'object' && typeof v.k === 'string' ? (v as SignalPayload) : null;
  } catch {
    return null;
  }
}

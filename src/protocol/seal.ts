/**
 * Sealed signaling: every payload exchanged through the Worker is AES-256-GCM
 * encrypted with a key derived from the link key, which lives only in the URL
 * fragment. The Worker can't read or forge SDP, so it can't swap the DTLS
 * fingerprints, so the data channel's DTLS is end-to-end.
 */
import { concatBytes, fromB64url, randomBytes, toB64url, utf8 } from './encoding';

export const LINK_KEY_BYTES = 32;
const NONCE_BYTES = 12;

/** What peers say to each other inside a sealed envelope. */
export type SignalPayload =
  | { k: 'hello'; v: number; clientId: string }
  | { k: 'offer'; sdp: string }
  | { k: 'answer'; sdp: string }
  | { k: 'ice'; candidate: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null } };

// Copy into a fresh ArrayBuffer-backed view; WebCrypto rejects SharedArrayBuffer views in strict typings.
const buf = (b: Uint8Array) => new Uint8Array(b) as Uint8Array<ArrayBuffer>;

export async function deriveSealKey(linkKey: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', buf(linkKey), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: buf(utf8.encode('abot-signal-v1')) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function seal(key: CryptoKey, payload: SignalPayload): Promise<string> {
  const nonce = randomBytes(NONCE_BYTES);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(nonce) }, key, buf(utf8.encode(JSON.stringify(payload)))),
  );
  return toB64url(concatBytes(nonce, ct));
}

/** Returns null when the message wasn't sealed with this room's key or was tampered with. */
export async function open(key: CryptoKey, sealed: string): Promise<SignalPayload | null> {
  const bytes = fromB64url(sealed);
  if (!bytes || bytes.length <= NONCE_BYTES) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: buf(bytes.subarray(0, NONCE_BYTES)) },
      key,
      buf(bytes.subarray(NONCE_BYTES)),
    );
    const v = JSON.parse(utf8.decode(new Uint8Array(pt)));
    return v && typeof v === 'object' && typeof v.k === 'string' ? (v as SignalPayload) : null;
  } catch {
    return null;
  }
}

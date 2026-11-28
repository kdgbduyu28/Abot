/**
 * Optional PIN. The sender challenges each receiver with a random nonce; the
 * receiver answers HMAC-SHA-256(linkKey, nonce ‖ pin). The PIN never crosses
 * the wire, and a nonce can't be replayed.
 */
import { bytesEqual, concatBytes, fromB64url, randomBytes, toB64url, utf8 } from './encoding';

export const PIN_RE = /^\d{4,6}$/;

export function isValidPin(pin: string): boolean {
  return PIN_RE.test(pin);
}

export function newChallenge(): string {
  return toB64url(randomBytes(16));
}

const buf = (b: Uint8Array) => new Uint8Array(b) as Uint8Array<ArrayBuffer>;

export async function pinMac(linkKey: Uint8Array, nonce: string, pin: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', buf(linkKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const n = fromB64url(nonce) ?? new Uint8Array(0);
  const mac = await crypto.subtle.sign('HMAC', key, buf(concatBytes(n, utf8.encode(pin))));
  return toB64url(new Uint8Array(mac));
}

export async function checkPin(linkKey: Uint8Array, nonce: string, pin: string, mac: string): Promise<boolean> {
  const expected = fromB64url(await pinMac(linkKey, nonce, pin));
  const got = fromB64url(mac);
  return !!expected && !!got && bytesEqual(expected, got);
}

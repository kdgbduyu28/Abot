/**
 * What travels over the signaling WebSocket. The Worker reads only these
 * envelopes; `sealed` is opaque to it (see seal.ts).
 */

export type Role = 'sender' | 'receiver';

export type ClientEnvelope =
  /** Relay a sealed payload to one peer. Receivers may only address the sender. */
  | { t: 'signal'; to: string; sealed: string }
  /** Sender ends the room for everyone. */
  | { t: 'close' }
  | { t: 'ping' };

export type CloseReason = 'sender-left' | 'expired' | 'not-found' | 'stopped';

export type ErrorCode =
  | 'bad-request'
  | 'room-full'
  | 'room-taken'
  | 'rate-limited'
  | 'too-large'
  | 'bad-target';

export type ServerEnvelope =
  /** First message after connecting. `senderOnline` tells receivers whether to wait. */
  | { t: 'welcome'; id: string; senderOnline: boolean }
  | { t: 'peer-joined'; id: string }
  | { t: 'peer-left'; id: string }
  | { t: 'sender-online' }
  | { t: 'sender-away' }
  | { t: 'signal'; from: string; sealed: string }
  | { t: 'room-closed'; reason: CloseReason }
  | { t: 'error'; code: ErrorCode }
  | { t: 'pong' };

export function parseClientEnvelope(raw: string): ClientEnvelope | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.t === 'signal' && typeof o.to === 'string' && typeof o.sealed === 'string') {
    return { t: 'signal', to: o.to, sealed: o.sealed };
  }
  if (o.t === 'close') return { t: 'close' };
  if (o.t === 'ping') return { t: 'ping' };
  return null;
}

export function parseServerEnvelope(raw: string): ServerEnvelope | null {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && typeof v.t === 'string' ? (v as ServerEnvelope) : null;
  } catch {
    return null;
  }
}

/** WebSocket client for the abot-signal Worker, with ping and reconnect. */
import { STUN_URL } from '../protocol/constants';
import { parseServerEnvelope, type ClientEnvelope, type Role, type ServerEnvelope } from '../protocol/envelope';
import type { SignalStatus } from './types';

export const SIGNAL_URL = (process.env.EXPO_PUBLIC_SIGNAL_URL ?? 'http://localhost:8787').replace(/\/$/, '');

/**
 * Browser tests build with EXPO_PUBLIC_ICE_HOST_ONLY=true so transfers stay on this
 * machine: no STUN, no TURN. Unset everywhere else, which keeps the normal behaviour.
 */
const HOST_ONLY = process.env.EXPO_PUBLIC_ICE_HOST_ONLY === 'true';

const PING_MS = 25_000;
const MAX_BACKOFF_MS = 15_000;

/** Errors after which reconnecting is pointless. */
const FATAL = new Set(['room-full', 'room-taken', 'bad-request']);

export class SignalClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private ping: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private roomId: string,
    private role: Role,
    private token: string | null,
    private onEnvelope: (e: ServerEnvelope) => void,
    private onStatus: (s: SignalStatus) => void,
  ) {}

  connect(): void {
    if (this.stopped) return;
    this.onStatus('connecting');
    const q = new URLSearchParams({ role: this.role });
    if (this.token) q.set('token', this.token);
    const ws = new WebSocket(`${SIGNAL_URL.replace(/^http/, 'ws')}/room/${this.roomId}?${q}`);
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      this.onStatus('open');
      this.ping = setInterval(() => this.send({ t: 'ping' }), PING_MS);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      const env = parseServerEnvelope(ev.data);
      if (!env) return;
      if (env.t === 'room-closed' || (env.t === 'error' && FATAL.has(env.code))) this.stopped = true;
      this.onEnvelope(env);
    };
    ws.onclose = () => {
      if (this.ping) clearInterval(this.ping);
      this.ping = null;
      if (this.ws !== ws) return;
      this.ws = null;
      this.onStatus('closed');
      if (this.stopped) return;
      const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempt++);
      this.retry = setTimeout(() => this.connect(), delay);
    };
  }

  send(env: ClientEnvelope): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(env));
    return true;
  }

  close(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.ping) clearInterval(this.ping);
    this.ws?.close(1000);
    this.ws = null;
  }
}

/** ICE servers for a live room: TURN when the Worker hands it out, otherwise STUN only. */
export async function fetchIceServers(roomId: string): Promise<RTCIceServer[]> {
  if (HOST_ONLY) return [];
  try {
    const res = await fetch(`${SIGNAL_URL}/turn?room=${roomId}`);
    if (res.ok) {
      const body = (await res.json()) as { iceServers?: RTCIceServer[] };
      if (body.iceServers?.length) return body.iceServers;
    }
  } catch {
    // Offline or Worker down: fall through to STUN.
  }
  return [{ urls: STUN_URL }];
}

/** Whether the connected path goes through a TURN relay. */
export async function detectVia(pc: RTCPeerConnection): Promise<'direct' | 'relay' | null> {
  try {
    const stats = await pc.getStats();
    let pairId: string | undefined;
    stats.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId;
    });
    let pair: RTCIceCandidatePairStats | undefined;
    stats.forEach((s) => {
      if (s.type === 'candidate-pair' && (s.id === pairId || (!pairId && s.nominated && s.state === 'succeeded'))) pair = s;
    });
    if (!pair) return null;
    const local = stats.get(pair.localCandidateId);
    const remote = stats.get(pair.remoteCandidateId);
    return local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay' : 'direct';
  } catch {
    return null;
  }
}

/** Serialize async handlers so signaling messages are processed strictly in order. */
export function serial() {
  let chain: Promise<unknown> = Promise.resolve();
  return (fn: () => Promise<void> | void) => {
    chain = chain.then(fn).catch((e) => console.warn('[abot]', e));
  };
}

/**
 * Room logic for one signaling room, kept free of Cloudflare APIs so it can be
 * tested with plain Vitest. The Durable Object (index.ts) persists `RoomState`
 * and supplies the live sockets.
 */
import {
  MAX_RECEIVERS,
  MAX_SIGNAL_BYTES,
  ROOM_MAX_AGE_MS,
  SENDER_GRACE_MS,
  SENDER_ID,
} from '../../src/protocol/constants';
import {
  parseClientEnvelope,
  type CloseReason,
  type ErrorCode,
  type Role,
  type ServerEnvelope,
} from '../../src/protocol/envelope';

export type RoomState = {
  /** SHA-256 of the sender's secret token; set by the first sender to connect. */
  tokenHash?: string;
  createdAt?: number;
  senderAwaySince?: number;
  nextId: number;
  closed?: CloseReason;
};

export interface Sock {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type Peer = { id: string; role: Role; sock: Sock };

/** Messages per socket per second before the Worker starts dropping them. */
const MSG_PER_SEC = 50;

export class Room {
  private rate = new Map<string, { at: number; n: number }>();

  constructor(
    public st: RoomState,
    private peers: () => Peer[],
    private now: () => number = Date.now,
  ) {}

  /** Returns the new peer's id, or null when the connection was refused (and closed). */
  connect(role: Role, tokenHash: string | null, sock: Sock): string | null {
    if (this.st.closed) return this.refuse(sock, { t: 'room-closed', reason: this.st.closed });

    if (role === 'sender') {
      if (!tokenHash) return this.refuse(sock, { t: 'error', code: 'bad-request' });
      if (this.st.tokenHash && this.st.tokenHash !== tokenHash) {
        return this.refuse(sock, { t: 'error', code: 'room-taken' });
      }
      if (!this.st.tokenHash) {
        this.st.tokenHash = tokenHash;
        this.st.createdAt = this.now();
      }
      // A reconnecting sender replaces any stale socket of its own.
      for (const p of this.peers()) if (p.role === 'sender' && p.sock !== sock) p.sock.close(1000, 'replaced');
      this.st.senderAwaySince = undefined;
      send(sock, { t: 'welcome', id: SENDER_ID, senderOnline: true });
      for (const p of this.receivers()) send(p.sock, { t: 'sender-online' });
      return SENDER_ID;
    }

    if (!this.st.tokenHash) return this.refuse(sock, { t: 'room-closed', reason: 'not-found' });
    if (this.receivers().length >= MAX_RECEIVERS) return this.refuse(sock, { t: 'error', code: 'room-full' });
    const id = `r${++this.st.nextId}`;
    const sender = this.sender();
    send(sock, { t: 'welcome', id, senderOnline: !!sender });
    if (sender) send(sender.sock, { t: 'peer-joined', id });
    return id;
  }

  message(from: Peer, raw: string): void {
    if (this.st.closed) return;
    if (raw.length > MAX_SIGNAL_BYTES) return this.error(from, 'too-large');
    if (!this.allow(from.id)) return this.error(from, 'rate-limited');
    const env = parseClientEnvelope(raw);
    if (!env) return this.error(from, 'bad-request');

    switch (env.t) {
      case 'ping':
        send(from.sock, { t: 'pong' });
        return;
      case 'close':
        if (from.role === 'sender') this.close('stopped');
        return;
      case 'signal': {
        if (from.role === 'receiver' && env.to !== SENDER_ID) return this.error(from, 'bad-target');
        const target = this.peers().find((p) => p.id === env.to);
        if (!target) return this.error(from, 'bad-target');
        send(target.sock, { t: 'signal', from: from.id, sealed: env.sealed });
        return;
      }
    }
  }

  disconnect(peer: Peer): void {
    this.rate.delete(peer.id);
    if (this.st.closed) return;
    if (peer.role === 'sender') {
      // Another sender socket may already have replaced this one.
      if (this.sender(peer.sock)) return;
      this.st.senderAwaySince = this.now();
      for (const p of this.receivers()) send(p.sock, { t: 'sender-away' });
    } else {
      const sender = this.sender();
      if (sender) send(sender.sock, { t: 'peer-left', id: peer.id });
    }
  }

  /** Run when the alarm fires: enforce the sender grace period and the room's maximum age. */
  alarm(): void {
    if (this.st.closed || !this.st.tokenHash) return;
    const now = this.now();
    if (this.st.createdAt !== undefined && now - this.st.createdAt >= ROOM_MAX_AGE_MS) return this.close('expired');
    if (this.st.senderAwaySince !== undefined && !this.sender() && now - this.st.senderAwaySince >= SENDER_GRACE_MS) {
      this.close('sender-left');
    }
  }

  /** When the Durable Object should next wake up, or null if never. */
  nextAlarm(): number | null {
    if (this.st.closed || this.st.createdAt === undefined) return null;
    const times = [this.st.createdAt + ROOM_MAX_AGE_MS];
    if (this.st.senderAwaySince !== undefined) times.push(this.st.senderAwaySince + SENDER_GRACE_MS);
    return Math.min(...times);
  }

  /** Whether the room is live: a sender holds it and it hasn't closed. Gates TURN credentials. */
  isLive(): boolean {
    return !!this.st.tokenHash && !this.st.closed;
  }

  close(reason: CloseReason): void {
    this.st.closed = reason;
    for (const p of this.peers()) {
      send(p.sock, { t: 'room-closed', reason });
      p.sock.close(1000, reason);
    }
  }

  private sender(except?: Sock): Peer | undefined {
    return this.peers().find((p) => p.role === 'sender' && p.sock !== except);
  }

  private receivers(): Peer[] {
    return this.peers().filter((p) => p.role === 'receiver');
  }

  private refuse(sock: Sock, msg: ServerEnvelope): null {
    send(sock, msg);
    sock.close(1008, msg.t);
    return null;
  }

  private error(peer: Peer, code: ErrorCode): void {
    send(peer.sock, { t: 'error', code });
  }

  private allow(id: string): boolean {
    const now = this.now();
    const r = this.rate.get(id);
    if (!r || now - r.at >= 1000) {
      this.rate.set(id, { at: now, n: 1 });
      return true;
    }
    r.n++;
    return r.n <= MSG_PER_SEC;
  }
}

function send(sock: Sock, msg: ServerEnvelope): void {
  try {
    sock.send(JSON.stringify(msg));
  } catch {
    // Socket already closing; the close handler cleans up.
  }
}

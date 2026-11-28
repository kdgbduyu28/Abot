/**
 * Sender: holds the files, opens a room, and serves each receiver over its own
 * WebRTC data channel. Nothing leaves this device except to the receivers.
 */
import {
  BUFFER_HIGH,
  BUFFER_LOW,
  CHUNK_SIZE,
  MAX_RECEIVERS,
  MAX_UNACKED,
  PIN_MAX_TRIES,
  PIN_ROOM_MAX_TRIES,
  PROTOCOL_VERSION,
} from '../protocol/constants';
import { randomBytes, toB64url } from '../protocol/encoding';
import type { ServerEnvelope } from '../protocol/envelope';
import { chunkCount, encodeChunk, parseControl, type Control, type FileMeta } from '../protocol/frames';
import { buildLink, newLink, type LinkParts } from '../protocol/link';
import { checkPin, newChallenge } from '../protocol/pin';
import { deriveSealKey, open, seal, type SealKey, type SignalPayload } from '../protocol/seal';
import { hashFile } from './hash';
import { detectVia, fetchIceServers, serial, SignalClient } from './signal';
import { Store } from './store';
import type { SignalStatus, SourceFile, Via } from './types';

export type PeerStatus = 'connecting' | 'pin' | 'ready' | 'sending' | 'done' | 'reconnecting' | 'gone' | 'locked';

export type SenderPeerView = {
  clientId: string;
  label: number;
  status: PeerStatus;
  via: Via;
  /** Bytes the receiver has confirmed storing, across all files. */
  bytes: number;
  speed: number;
};

export type SenderView = {
  phase: 'idle' | 'starting' | 'sharing' | 'stopped';
  link: string | null;
  files: FileMeta[];
  totalBytes: number;
  pin: boolean;
  peers: SenderPeerView[];
  signal: SignalStatus;
  /** The room is full; extra receivers are being turned away. */
  full: boolean;
  stoppedReason: string | null;
};

type Session = {
  clientId: string;
  label: number;
  doId: string;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  nonce: string | null;
  pinOk: boolean;
  triesLeft: number;
  status: PeerStatus;
  via: Via;
  /** Per-file stored bytes, keyed by file id. */
  stored: Map<number, number>;
  ackChunk: number;
  gen: number;
  wake: (() => void) | null;
  lastBytes: number;
  speed: number;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
};

const ICE_MAX_AGE_MS = 3 * 60 * 60 * 1000;

export class Sender extends Store<SenderView> {
  private parts: LinkParts = newLink();
  private token = toB64url(randomBytes(24));
  private sealKey: SealKey | null = null;
  private signal: SignalClient | null = null;
  private ice: { servers: RTCIceServer[]; at: number } | null = null;
  private sessions = new Map<string, Session>();
  private byDoId = new Map<string, string>();
  private locked = new Set<string>();
  private roomPinFails = 0;
  private hashes: Promise<string>[] = [];
  private nextLabel = 1;
  private tick: ReturnType<typeof setInterval> | null = null;
  private queue = serial();

  constructor(
    private files: SourceFile[],
    private pin: string | null,
    origin: string,
  ) {
    super({
      phase: 'idle',
      link: null,
      files: files.map((f, id) => ({ id, name: f.name, size: f.size, type: f.type, lastModified: f.lastModified })),
      totalBytes: files.reduce((n, f) => n + f.size, 0),
      pin: !!pin,
      peers: [],
      signal: 'connecting',
      full: false,
      stoppedReason: null,
    });
    this.set({ link: buildLink(origin, this.parts) });
  }

  async start(): Promise<void> {
    this.set({ phase: 'starting' });
    this.sealKey = await deriveSealKey(this.parts.linkKey);
    // Hash files one after another in the background; file-end waits for its hash.
    let prev: Promise<unknown> = Promise.resolve();
    this.hashes = this.files.map((f) => {
      const p = prev.then(() => hashFile(f));
      prev = p.catch(() => undefined);
      return p;
    });
    this.signal = new SignalClient(
      this.parts.roomId,
      'sender',
      this.token,
      (e) => this.queue(() => this.onEnvelope(e)),
      (s) => this.set({ signal: s }),
    );
    this.signal.connect();
    this.tick = setInterval(() => this.updateSpeeds(), 1000);
  }

  stop(): void {
    this.signal?.send({ t: 'close' });
    this.signal?.close();
    for (const s of this.sessions.values()) {
      this.sendControl(s, { t: 'error', code: 'stopped' });
      this.teardown(s);
    }
    if (this.tick) clearInterval(this.tick);
    this.set({ phase: 'stopped', stoppedReason: 'stopped' });
  }

  /** True while any receiver is mid-download; the UI warns before leaving. */
  busy(): boolean {
    return [...this.sessions.values()].some((s) => s.status === 'sending' || s.status === 'reconnecting');
  }

  // ---- signaling ----

  private async onEnvelope(e: ServerEnvelope): Promise<void> {
    switch (e.t) {
      case 'welcome':
        this.set({ phase: 'sharing' });
        await this.iceServers();
        return;
      case 'signal': {
        if (!this.sealKey) return;
        const p = await open(this.sealKey, e.sealed);
        if (p) await this.onSignal(e.from, p);
        return;
      }
      case 'room-closed':
        if (this.tick) clearInterval(this.tick);
        for (const s of this.sessions.values()) this.teardown(s);
        this.set({ phase: 'stopped', stoppedReason: e.reason });
        return;
      default:
        return;
    }
  }

  private async onSignal(doId: string, p: SignalPayload): Promise<void> {
    if (p.k === 'hello') {
      if (p.v !== PROTOCOL_VERSION) return;
      await this.onHello(doId, p.clientId);
      return;
    }
    const s = this.sessions.get(this.byDoId.get(doId) ?? '');
    if (!s?.pc) return;
    if (p.k === 'answer') await s.pc.setRemoteDescription({ type: 'answer', sdp: p.sdp });
    else if (p.k === 'ice') await s.pc.addIceCandidate(p.candidate).catch(() => undefined);
  }

  private async onHello(doId: string, clientId: string): Promise<void> {
    if (typeof clientId !== 'string' || clientId.length > 64 || this.locked.has(clientId)) return;
    let s = this.sessions.get(clientId);
    if (!s) {
      const active = [...this.sessions.values()].filter((x) => x.status !== 'gone' && x.status !== 'done').length;
      if (active >= MAX_RECEIVERS) {
        this.set({ full: true });
        return;
      }
      s = {
        clientId,
        label: this.nextLabel++,
        doId,
        pc: null,
        dc: null,
        nonce: null,
        pinOk: !this.pin,
        triesLeft: PIN_MAX_TRIES,
        status: 'connecting',
        via: null,
        stored: new Map(),
        ackChunk: 0,
        gen: 0,
        wake: null,
        lastBytes: 0,
        speed: 0,
        disconnectTimer: null,
      };
      this.sessions.set(clientId, s);
    } else {
      // Same receiver coming back (new connection after a drop): keep progress, rebuild the link.
      this.teardown(s);
      s.status = s.status === 'sending' ? 'reconnecting' : 'connecting';
    }
    s.doId = doId;
    this.byDoId.set(doId, clientId);
    await this.connect(s);
    this.publish();
  }

  private async connect(s: Session): Promise<void> {
    const pc = new RTCPeerConnection({ iceServers: await this.iceServers() });
    const dc = pc.createDataChannel('abot', { ordered: true });
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = BUFFER_LOW;
    s.pc = pc;
    s.dc = dc;

    pc.onicecandidate = (ev) => {
      if (ev.candidate) void this.sendSignal(s.doId, { k: 'ice', candidate: ev.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (s.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        if (s.disconnectTimer) clearTimeout(s.disconnectTimer);
        void detectVia(pc).then((via) => {
          s.via = via;
          this.publish();
        });
      } else if (pc.connectionState === 'failed') {
        this.lost(s);
      } else if (pc.connectionState === 'disconnected') {
        s.disconnectTimer = setTimeout(() => this.lost(s), 5000);
      }
    };
    dc.onopen = () => this.onOpen(s);
    dc.onbufferedamountlow = () => s.wake?.();
    dc.onclose = () => {
      if (s.dc === dc) this.lost(s);
    };
    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const c = parseControl(ev.data);
        if (c) void this.onControl(s, c);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.sendSignal(s.doId, { k: 'offer', sdp: offer.sdp ?? '' });
  }

  /** The receiver will say hello again if it can; until then show it as reconnecting or gone. */
  private lost(s: Session): void {
    if (s.status === 'done' || s.status === 'locked') return;
    s.gen++;
    s.status = s.status === 'sending' || s.status === 'reconnecting' ? 'reconnecting' : 'gone';
    this.publish();
  }

  private onOpen(s: Session): void {
    if (!s.pinOk) {
      s.nonce = newChallenge();
      s.status = 'pin';
      this.sendControl(s, { t: 'pin-challenge', nonce: s.nonce });
    } else {
      if (s.status !== 'reconnecting') s.status = 'ready';
      this.sendManifest(s);
    }
    this.publish();
  }

  private sendManifest(s: Session): void {
    this.sendControl(s, { t: 'manifest', manifest: { files: this.state.files, chunkSize: CHUNK_SIZE } });
  }

  // ---- data channel ----

  private async onControl(s: Session, c: Control): Promise<void> {
    switch (c.t) {
      case 'pin-response': {
        if (s.pinOk || !s.nonce || !this.pin) return;
        const nonce = s.nonce;
        s.nonce = null;
        const ok = this.roomPinFails < PIN_ROOM_MAX_TRIES && (await checkPin(this.parts.linkKey, nonce, this.pin, c.mac));
        if (ok) {
          s.pinOk = true;
          s.status = 'ready';
          this.sendControl(s, { t: 'pin-result', ok: true, triesLeft: s.triesLeft });
          this.sendManifest(s);
        } else {
          s.triesLeft--;
          this.roomPinFails++;
          if (s.triesLeft <= 0 || this.roomPinFails >= PIN_ROOM_MAX_TRIES) {
            this.sendControl(s, { t: 'error', code: 'pin-locked' });
            this.locked.add(s.clientId);
            s.status = 'locked';
            setTimeout(() => this.teardown(s), 500);
          } else {
            s.nonce = newChallenge();
            this.sendControl(s, { t: 'pin-result', ok: false, triesLeft: s.triesLeft });
            this.sendControl(s, { t: 'pin-challenge', nonce: s.nonce });
          }
        }
        this.publish();
        return;
      }
      case 'request': {
        if (!s.pinOk) return;
        const f = this.files[c.fileId];
        if (!f || !Number.isInteger(c.fromChunk) || c.fromChunk < 0) return;
        s.status = 'sending';
        const gen = ++s.gen;
        s.wake?.();
        this.publish();
        void this.pump(s, c.fileId, c.fromChunk, gen);
        return;
      }
      case 'ack':
        if (c.chunk > s.ackChunk) s.ackChunk = c.chunk;
        s.stored.set(c.fileId, Math.min(this.files[c.fileId]?.size ?? 0, c.chunk * CHUNK_SIZE));
        s.wake?.();
        return;
      case 'cancel':
        s.gen++;
        s.status = 'ready';
        this.publish();
        return;
      case 'done':
        s.gen++;
        s.status = 'done';
        this.files.forEach((f, id) => s.stored.set(id, f.size));
        this.publish();
        return;
      default:
        return;
    }
  }

  private async pump(s: Session, fileId: number, from: number, gen: number): Promise<void> {
    const f = this.files[fileId];
    const n = chunkCount(f.size, CHUNK_SIZE);
    s.ackChunk = from;
    const alive = () => s.gen === gen && s.dc?.readyState === 'open';
    try {
      for (let i = from; i < n; i++) {
        while (alive() && (s.dc!.bufferedAmount > BUFFER_HIGH || (i - s.ackChunk) * CHUNK_SIZE > MAX_UNACKED)) {
          await new Promise<void>((res) => {
            s.wake = res;
            setTimeout(res, 250);
          });
        }
        if (!alive()) return;
        const start = i * CHUNK_SIZE;
        const bytes = await f.slice(start, Math.min(f.size, start + CHUNK_SIZE));
        if (!alive()) return;
        s.dc!.send(encodeChunk(fileId, i, bytes));
      }
      const sha256 = await this.hashes[fileId];
      if (alive()) this.sendControl(s, { t: 'file-end', fileId, chunks: n, sha256 });
    } catch {
      if (alive()) this.sendControl(s, { t: 'error', code: 'file-unreadable' });
    }
  }

  // ---- helpers ----

  private async iceServers(): Promise<RTCIceServer[]> {
    if (!this.ice || Date.now() - this.ice.at > ICE_MAX_AGE_MS) {
      this.ice = { servers: await fetchIceServers(this.parts.roomId), at: Date.now() };
    }
    return this.ice.servers;
  }

  private async sendSignal(to: string, p: SignalPayload): Promise<void> {
    if (!this.sealKey) return;
    this.signal?.send({ t: 'signal', to, sealed: await seal(this.sealKey, p) });
  }

  private sendControl(s: Session, c: Control): void {
    if (s.dc?.readyState === 'open') s.dc.send(JSON.stringify(c));
  }

  private teardown(s: Session): void {
    s.gen++;
    s.wake?.();
    if (s.disconnectTimer) clearTimeout(s.disconnectTimer);
    const { pc, dc } = s;
    s.pc = null;
    s.dc = null;
    dc?.close();
    pc?.close();
  }

  private updateSpeeds(): void {
    let changed = false;
    for (const s of this.sessions.values()) {
      const bytes = sum(s.stored);
      const speed = Math.max(0, bytes - s.lastBytes);
      s.speed = s.speed * 0.6 + speed * 0.4;
      s.lastBytes = bytes;
      changed = true;
    }
    if (changed) this.publish();
  }

  private publish(): void {
    const peers = [...this.sessions.values()]
      .map((s) => ({ clientId: s.clientId, label: s.label, status: s.status, via: s.via, bytes: sum(s.stored), speed: s.speed }))
      .sort((a, b) => a.label - b.label);
    this.set({ peers });
  }
}

function sum(m: Map<number, number>): number {
  let n = 0;
  for (const v of m.values()) n += v;
  return n;
}

/**
 * Receiver: joins a room from a link, answers the sender's offer, and pulls
 * files one at a time, verifying each with SHA-256. Survives dropped
 * connections by reconnecting and resuming from the next chunk it needs.
 */
import { ACK_EVERY, PROTOCOL_VERSION, SENDER_ID } from '../protocol/constants';
import { randomCode } from '../protocol/encoding';
import type { CloseReason, ServerEnvelope } from '../protocol/envelope';
import { chunkCount, decodeChunk, parseControl, type Control, type FileMeta, type Manifest } from '../protocol/frames';
import type { LinkParts } from '../protocol/link';
import { pinMac } from '../protocol/pin';
import { deriveSealKey, open, seal, type SealKey, type SignalPayload } from '../protocol/seal';
import { newHasher, type Hasher } from './hash';
import { detectVia, fetchIceServers, serial, SignalClient } from './signal';
import { Store } from './store';
import type { FileWriter, Saver, SignalStatus, Via } from './types';

export type FileState = 'pending' | 'active' | 'done' | 'failed';

export type ReceiverProblem =
  | 'room-full'
  | 'pin-locked'
  | 'not-found'
  | 'sender-left'
  | 'expired'
  | 'stopped'
  | 'save-failed'
  | 'unreachable';

export type ReceiverView = {
  phase: 'connecting' | 'waiting' | 'pin' | 'ready' | 'downloading' | 'reconnecting' | 'done' | 'ended';
  files: FileMeta[];
  fileStates: FileState[];
  pinTriesLeft: number | null;
  pinWrong: boolean;
  bytes: number;
  total: number;
  speed: number;
  via: Via;
  signal: SignalStatus;
  problem: ReceiverProblem | null;
  saveMode: Saver['mode'] | null;
};

type Active = {
  meta: FileMeta;
  writer: FileWriter;
  hasher: Hasher;
  /** Next chunk index we expect off the wire. */
  next: number;
  /** Chunks safely handed to the writer. */
  written: number;
  writes: Promise<void>;
  resolve: (ok: boolean) => void;
};

/** How long to wait for a direct connection before telling the user it can't be reached. */
const CONNECT_TIMEOUT_MS = 30_000;

export class Receiver extends Store<ReceiverView> {
  private clientId = randomCode(16);
  private sealKey: SealKey | null = null;
  private signal: SignalClient | null = null;
  private ice: RTCIceServer[] | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pin: string | null = null;
  private nonce: string | null = null;
  private manifest: Manifest | null = null;
  private active: Active | null = null;
  private saver: Saver | null = null;
  private stopped = false;
  private lastBytes = 0;
  private doneBytes = 0;
  private tick: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private queue = serial();

  constructor(private parts: LinkParts) {
    super({
      phase: 'connecting',
      files: [],
      fileStates: [],
      pinTriesLeft: null,
      pinWrong: false,
      bytes: 0,
      total: 0,
      speed: 0,
      via: null,
      signal: 'connecting',
      problem: null,
      saveMode: null,
    });
  }

  async start(): Promise<void> {
    this.sealKey = await deriveSealKey(this.parts.linkKey);
    this.signal = new SignalClient(
      this.parts.roomId,
      'receiver',
      null,
      (e) => this.queue(() => this.onEnvelope(e)),
      (s) => this.set({ signal: s }),
    );
    this.signal.connect();
    this.tick = setInterval(() => {
      const d = Math.max(0, this.state.bytes - this.lastBytes);
      this.lastBytes = this.state.bytes;
      this.set({ speed: this.state.speed * 0.6 + d * 0.4 });
    }, 1000);
  }

  /** Leave the room and drop everything not yet saved. */
  stop(): void {
    this.stopped = true;
    this.clearTimers();
    void this.active?.writer.abort();
    this.active?.resolve(false);
    this.active = null;
    this.closePeer();
    this.signal?.close();
  }

  async submitPin(pin: string): Promise<void> {
    this.pin = pin;
    await this.answerChallenge();
  }

  /** Download every file not yet saved. `saver` comes from a user gesture (folder picker etc.). */
  async download(saver: Saver): Promise<void> {
    if (!this.manifest || this.state.phase === 'downloading') return;
    this.saver = saver;
    this.set({ phase: 'downloading', saveMode: saver.mode });
    const states = [...this.state.fileStates];
    for (const meta of this.manifest.files) {
      if (this.stopped) return;
      if (states[meta.id] === 'done') continue;
      let writer: FileWriter;
      try {
        writer = await saver.open(meta);
      } catch {
        this.set({ phase: 'ended', problem: 'save-failed' });
        return;
      }
      this.setFileState(meta.id, 'active');
      const ok = await new Promise<boolean>((resolve) => {
        this.active = { meta, writer, hasher: newHasher(), next: 0, written: 0, writes: Promise.resolve(), resolve };
        this.sendControl({ t: 'request', fileId: meta.id, fromChunk: 0 });
      });
      this.active = null;
      this.setFileState(meta.id, ok ? 'done' : 'failed');
      if (ok) this.doneBytes += meta.size;
      else if (this.state.problem) return;
    }
    this.sendControl({ t: 'done' });
    this.set({ phase: 'done', bytes: this.state.total });
    this.clearTimers();
  }

  /** Retry files whose hash didn't match or that the sender couldn't read. */
  async retryFailed(): Promise<void> {
    if (!this.saver) return;
    this.set({ fileStates: this.state.fileStates.map((s) => (s === 'failed' ? 'pending' : s)), phase: 'ready' });
    await this.download(this.saver);
  }

  // ---- signaling ----

  private async onEnvelope(e: ServerEnvelope): Promise<void> {
    switch (e.t) {
      case 'welcome':
        if (e.senderOnline) await this.hello();
        else if (!this.dcOpen()) this.set({ phase: 'waiting' });
        return;
      case 'sender-online':
        if (!this.dcOpen()) await this.hello();
        return;
      case 'sender-away':
        if (!this.dcOpen()) this.set({ phase: 'waiting' });
        return;
      case 'signal': {
        if (e.from !== SENDER_ID || !this.sealKey) return;
        const p = await open(this.sealKey, e.sealed);
        if (p) await this.onSignal(p);
        return;
      }
      case 'room-closed':
        // An open data channel keeps working without signaling; only end if we're not mid-transfer.
        if (!this.dcOpen() || e.reason !== 'sender-left') this.end(closeProblem(e.reason));
        return;
      case 'error':
        if (e.code === 'room-full') this.end('room-full');
        return;
      default:
        return;
    }
  }

  private async hello(): Promise<void> {
    if (this.stopped) return;
    if (this.state.phase !== 'downloading' && this.state.phase !== 'reconnecting') {
      this.set({ phase: this.manifest ? this.state.phase : 'connecting' });
    }
    this.ice ??= await fetchIceServers(this.parts.roomId);
    await this.sendSignal({ k: 'hello', v: PROTOCOL_VERSION, clientId: this.clientId });
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (!this.dcOpen() && !this.stopped && this.state.phase === 'connecting') this.set({ problem: 'unreachable' });
    }, CONNECT_TIMEOUT_MS);
  }

  private async onSignal(p: SignalPayload): Promise<void> {
    if (p.k === 'offer') {
      this.closePeer();
      const pc = new RTCPeerConnection({ iceServers: this.ice ?? (await fetchIceServers(this.parts.roomId)) });
      this.pc = pc;
      pc.onicecandidate = (ev) => {
        if (ev.candidate) void this.sendSignal({ k: 'ice', candidate: ev.candidate.toJSON() });
      };
      pc.ondatachannel = (ev) => this.attach(ev.channel);
      pc.onconnectionstatechange = () => {
        if (this.pc !== pc) return;
        if (pc.connectionState === 'connected') {
          void detectVia(pc).then((via) => this.set({ via }));
        } else if (pc.connectionState === 'failed') {
          this.dropped();
        } else if (pc.connectionState === 'disconnected') {
          if (this.retryTimer) clearTimeout(this.retryTimer);
          this.retryTimer = setTimeout(() => pc.connectionState !== 'connected' && this.dropped(), 5000);
        }
      };
      await pc.setRemoteDescription({ type: 'offer', sdp: p.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await this.sendSignal({ k: 'answer', sdp: answer.sdp ?? '' });
    } else if (p.k === 'ice' && this.pc) {
      await this.pc.addIceCandidate(p.candidate).catch(() => undefined);
    }
  }

  private attach(dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    this.dc = dc;
    dc.onopen = () => {
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.set({ problem: this.state.problem === 'unreachable' ? null : this.state.problem });
    };
    dc.onclose = () => {
      if (this.dc === dc) this.dropped();
    };
    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const c = parseControl(ev.data);
        if (c) this.queue(() => this.onControl(c));
      } else if (ev.data instanceof ArrayBuffer) {
        this.onChunk(ev.data);
      }
    };
  }

  /** Connection lost: if there's work left, reconnect and resume. */
  private dropped(): void {
    if (this.stopped || this.state.phase === 'done' || this.state.phase === 'ended') return;
    this.closePeer();
    if (this.state.phase === 'downloading') this.set({ phase: 'reconnecting' });
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.queue(() => this.hello()), 1500);
  }

  // ---- data channel ----

  private async onControl(c: Control): Promise<void> {
    switch (c.t) {
      case 'pin-challenge':
        this.nonce = c.nonce;
        if (this.pin) await this.answerChallenge();
        else this.set({ phase: 'pin' });
        return;
      case 'pin-result':
        if (c.ok) this.set({ pinWrong: false, pinTriesLeft: null });
        else {
          this.pin = null;
          this.set({ phase: 'pin', pinWrong: true, pinTriesLeft: c.triesLeft });
        }
        return;
      case 'manifest': {
        const first = !this.manifest;
        this.manifest = c.manifest;
        if (first) {
          this.set({
            phase: 'ready',
            files: c.manifest.files,
            fileStates: c.manifest.files.map(() => 'pending'),
            total: c.manifest.files.reduce((n, f) => n + f.size, 0),
          });
        } else if (this.active) {
          // Resume: ask for the next chunk we haven't received.
          this.set({ phase: 'downloading' });
          this.sendControl({ t: 'request', fileId: this.active.meta.id, fromChunk: this.active.next });
        } else if (this.state.phase === 'reconnecting') {
          this.set({ phase: 'downloading' });
        }
        return;
      }
      case 'file-end': {
        const a = this.active;
        if (!a || a.meta.id !== c.fileId) return;
        await a.writes;
        const ok = a.next === c.chunks && a.hasher.hex() === c.sha256;
        try {
          if (ok) await a.writer.close();
          else await a.writer.abort();
          a.resolve(ok);
        } catch {
          this.set({ problem: 'save-failed' });
          a.resolve(false);
        }
        return;
      }
      case 'error':
        if (c.code === 'pin-locked') this.end('pin-locked');
        else if (c.code === 'stopped') this.end('stopped');
        else if (c.code === 'file-unreadable' && this.active) {
          await this.active.writer.abort();
          this.active.resolve(false);
        }
        return;
      default:
        return;
    }
  }

  private onChunk(data: ArrayBuffer): void {
    const a = this.active;
    const frame = decodeChunk(data);
    if (!a || !frame || frame.fileId !== a.meta.id || frame.index !== a.next) return; // stale after a resume
    const total = chunkCount(a.meta.size, this.manifest?.chunkSize ?? 1);
    if (frame.index >= total) return;
    a.next++;
    a.hasher.update(frame.payload);
    const payload = frame.payload.slice();
    a.writes = a.writes
      .then(() => a.writer.write(payload))
      .then(() => {
        a.written++;
        if (a.written % ACK_EVERY === 0 || a.written === total) {
          this.sendControl({ t: 'ack', fileId: a.meta.id, chunk: a.written });
        }
      })
      .catch(() => {
        if (this.state.problem !== 'save-failed') {
          this.set({ problem: 'save-failed' });
          this.sendControl({ t: 'cancel' });
          a.resolve(false);
        }
      });
    const chunkSize = this.manifest?.chunkSize ?? payload.length;
    this.set({ bytes: this.doneBytes + Math.min(a.meta.size, a.next * chunkSize) });
  }

  // ---- helpers ----

  private async answerChallenge(): Promise<void> {
    if (!this.pin || !this.nonce) return;
    const mac = await pinMac(this.parts.linkKey, this.nonce, this.pin);
    this.nonce = null;
    this.sendControl({ t: 'pin-response', mac });
  }

  private async sendSignal(p: SignalPayload): Promise<void> {
    if (!this.sealKey) return;
    this.signal?.send({ t: 'signal', to: SENDER_ID, sealed: await seal(this.sealKey, p) });
  }

  private sendControl(c: Control): void {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(c));
  }

  private dcOpen(): boolean {
    return this.dc?.readyState === 'open';
  }

  private setFileState(id: number, s: FileState): void {
    const fileStates = [...this.state.fileStates];
    fileStates[id] = s;
    this.set({ fileStates });
  }

  private end(problem: ReceiverProblem): void {
    if (this.state.phase === 'done') return;
    this.stop();
    this.set({ phase: 'ended', problem });
  }

  private closePeer(): void {
    const { pc, dc } = this;
    this.pc = null;
    this.dc = null;
    dc?.close();
    pc?.close();
  }

  private clearTimers(): void {
    if (this.tick) clearInterval(this.tick);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
  }
}

function closeProblem(reason: CloseReason): ReceiverProblem {
  return reason;
}

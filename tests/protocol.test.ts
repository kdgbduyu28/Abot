import { describe, expect, it } from 'vitest';
import { fromB64url, randomBytes, toB64url } from '../src/protocol/encoding';
import { chunkCount, decodeChunk, encodeChunk, safeFileName } from '../src/protocol/frames';
import { buildLink, newLink, parseFragment } from '../src/protocol/link';
import { checkPin, newChallenge, pinMac } from '../src/protocol/pin';
import { deriveSealKey, open, seal } from '../src/protocol/seal';
import { detectInApp, saveMode } from '../src/platform/web';
import { Room, type Peer, type Sock } from '../worker/src/room';

describe('encoding', () => {
  it('round-trips base64url for every length', () => {
    for (let n = 0; n < 40; n++) {
      const b = randomBytes(n);
      expect(fromB64url(toB64url(b))).toEqual(b);
    }
  });
  it('rejects invalid characters', () => expect(fromB64url('ab$d')).toBeNull());
});

describe('link', () => {
  it('builds and parses a link', () => {
    const parts = newLink();
    const url = buildLink('https://abot-ph.pages.dev/', parts);
    expect(url.startsWith('https://abot-ph.pages.dev/r#')).toBe(true);
    const back = parseFragment(new URL(url).hash);
    expect(back?.roomId).toBe(parts.roomId);
    expect(back?.linkKey).toEqual(parts.linkKey);
  });
  it('rejects truncated links', () => {
    const url = buildLink('https://x', newLink());
    expect(parseFragment(new URL(url).hash.slice(0, -5))).toBeNull();
    expect(parseFragment('#nope')).toBeNull();
  });
});

describe('seal', () => {
  it('opens what it sealed and rejects other keys or tampering', async () => {
    const k1 = await deriveSealKey(randomBytes(32));
    const k2 = await deriveSealKey(randomBytes(32));
    const sealed = await seal(k1, { k: 'offer', sdp: 'v=0' });
    expect(await open(k1, sealed)).toEqual({ k: 'offer', sdp: 'v=0' });
    expect(await open(k2, sealed)).toBeNull();
    const flipped = sealed.slice(0, -2) + (sealed.endsWith('A') ? 'BB' : 'AA');
    expect(await open(k1, flipped)).toBeNull();
  });
});

describe('pin', () => {
  it('accepts the right PIN only', async () => {
    const key = randomBytes(32);
    const nonce = newChallenge();
    const mac = await pinMac(key, nonce, '4821');
    expect(await checkPin(key, nonce, '4821', mac)).toBe(true);
    expect(await checkPin(key, nonce, '4822', mac)).toBe(false);
    expect(await checkPin(key, newChallenge(), '4821', mac)).toBe(false);
  });
});

describe('frames', () => {
  it('round-trips a chunk frame', () => {
    const payload = randomBytes(1000);
    const f = decodeChunk(encodeChunk(3, 70000, payload));
    expect(f).toMatchObject({ fileId: 3, index: 70000 });
    expect(f?.payload).toEqual(payload);
  });
  it('counts chunks, with one for empty files', () => {
    expect(chunkCount(0, 10)).toBe(1);
    expect(chunkCount(10, 10)).toBe(1);
    expect(chunkCount(11, 10)).toBe(2);
  });
  it('strips paths and control characters from names', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('a\u0000b?.txt')).toBe('a_b_.txt');
    expect(safeFileName('...')).toBe('file');
  });
});

describe('web helpers', () => {
  it('detects in-app browsers', () => {
    expect(detectInApp('Mozilla/5.0 (iPhone) [FBAN/MessengerForiOS;FBAV/400]')).toBe('messenger');
    expect(detectInApp('Mozilla/5.0 (Linux; Android 14) [FB_IAB/FB4A;FBAV/450.0]')).toBe('facebook');
    expect(detectInApp('Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile Safari/537.36')).toBeNull();
  });
  it('picks a save mode', () => {
    const dir = { showDirectoryPicker: async () => ({}) as FileSystemDirectoryHandle };
    const file = { showSaveFilePicker: async () => ({}) as FileSystemFileHandle };
    expect(saveMode(3, dir)).toBe('folder');
    expect(saveMode(1, file)).toBe('file');
    expect(saveMode(3, file)).toBe('memory');
    expect(saveMode(1, {})).toBe('memory');
  });
});

describe('signaling room', () => {
  class FakeSock implements Sock {
    sent: Record<string, unknown>[] = [];
    closed = false;
    send(d: string) {
      this.sent.push(JSON.parse(d));
    }
    close() {
      this.closed = true;
    }
    last() {
      return this.sent[this.sent.length - 1];
    }
  }
  const setup = () => {
    let now = 1_000;
    const peers: Peer[] = [];
    const room = new Room({ nextId: 0 }, () => peers.filter((p) => !(p.sock as FakeSock).closed), () => now);
    const join = (role: 'sender' | 'receiver', token: string | null = 'h1') => {
      const sock = new FakeSock();
      const id = room.connect(role, token, sock);
      if (id) peers.push({ id, role, sock });
      return { id, sock, peer: peers[peers.length - 1] };
    };
    return { room, join, peers, tick: (ms: number) => (now += ms) };
  };

  it('refuses receivers before a sender opens the room', () => {
    const { join } = setup();
    const r = join('receiver', null);
    expect(r.id).toBeNull();
    expect(r.sock.last()).toEqual({ t: 'room-closed', reason: 'not-found' });
  });

  it('relays sealed signals between sender and receiver only', () => {
    const { room, join } = setup();
    const s = join('sender');
    const r = join('receiver', null);
    expect(s.sock.last()).toEqual({ t: 'peer-joined', id: 'r1' });
    room.message(r.peer, JSON.stringify({ t: 'signal', to: 's', sealed: 'xyz' }));
    expect(s.sock.last()).toEqual({ t: 'signal', from: 'r1', sealed: 'xyz' });
    room.message(r.peer, JSON.stringify({ t: 'signal', to: 'r2', sealed: 'xyz' }));
    expect(r.sock.last()).toEqual({ t: 'error', code: 'bad-target' });
  });

  it('rejects a second sender with another token, and caps receivers at five', () => {
    const { join } = setup();
    join('sender', 'h1');
    expect(join('sender', 'h2').id).toBeNull();
    for (let i = 0; i < 5; i++) expect(join('receiver', null).id).toBe(`r${i + 1}`);
    const sixth = join('receiver', null);
    expect(sixth.id).toBeNull();
    expect(sixth.sock.sent[0]).toEqual({ t: 'error', code: 'room-full' });
  });

  it('closes the room when the sender stays away past the grace period', () => {
    const { room, join, tick } = setup();
    const s = join('sender');
    const r = join('receiver', null);
    (s.sock as FakeSock).closed = true;
    room.disconnect(s.peer);
    expect(r.sock.last()).toEqual({ t: 'sender-away' });
    tick(30_000);
    room.alarm();
    expect(room.st.closed).toBeUndefined();
    tick(31_000);
    room.alarm();
    expect(room.st.closed).toBe('sender-left');
    expect(r.sock.last()).toEqual({ t: 'room-closed', reason: 'sender-left' });
  });

  it('lets the sender come back within the grace period', () => {
    const { room, join, tick } = setup();
    const s = join('sender');
    const r = join('receiver', null);
    (s.sock as FakeSock).closed = true;
    room.disconnect(s.peer);
    tick(20_000);
    expect(join('sender', 'h1').id).toBe('s');
    expect(r.sock.last()).toEqual({ t: 'sender-online' });
    tick(60_000);
    room.alarm();
    expect(room.st.closed).toBeUndefined();
  });
});

describe('utf8 fallback', () => {
  it('decodes like TextDecoder, including emoji and Filipino text', async () => {
    const { utf8 } = await import('../src/protocol/encoding');
    for (const s of ['hello', 'Ñino — ₱1,250', 'larawan 📷.jpg', '']) {
      expect(utf8.decodeFallback(utf8.encode(s))).toBe(s);
    }
  });
});

describe('formatBytes', () => {
  it('never prints undefined units for tiny or fractional values', async () => {
    const { formatBytes } = await import('../src/lib/format');
    expect(formatBytes(0.0004)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(12 * 1024 * 1024)).toBe('12.0 MB');
  });
});

describe('shared files queue', () => {
  it('hands pending share-sheet files over once', async () => {
    const { useShared } = await import('../src/store/shared');
    const f = { name: 'a.jpg', size: 3, type: 'image/jpeg', lastModified: 0, slice: async () => new Uint8Array() };
    useShared.getState().add([]);
    expect(useShared.getState().pending).toHaveLength(0);
    useShared.getState().add([f]);
    useShared.getState().add([f]);
    expect(useShared.getState().take()).toHaveLength(2);
    expect(useShared.getState().take()).toHaveLength(0);
  });
});

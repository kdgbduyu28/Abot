// Pure helpers not covered by protocol.test.ts: progress formatting, envelopes,
// control messages, room codes, byte helpers, PIN format and file hashing.
import { describe, expect, it } from 'vitest';
import { formatBytes, formatEta, formatSpeed, percent } from '../src/lib/format';
import { parseClientEnvelope, parseServerEnvelope } from '../src/protocol/envelope';
import { bytesEqual, concatBytes, CROCKFORD, isRoomId, randomCode, ROOM_ID_LENGTH, toHex, utf8 } from '../src/protocol/encoding';
import { parseControl, safeFileName } from '../src/protocol/frames';
import { isValidPin } from '../src/protocol/pin';
import { hashFile, newHasher } from '../src/transfer/hash';
import type { SourceFile } from '../src/transfer/types';

describe('format', () => {
  it('picks units and precision', () => {
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB');
    expect(formatBytes(NaN)).toBe('0 B');
    expect(formatBytes(1024 ** 6)).toBe('1048576 TB');
    expect(formatSpeed(2 * 1024 * 1024)).toBe('2.0 MB/s');
  });
  it('estimates time left, or nothing when too slow or done', () => {
    expect(formatEta(10_000, 1023)).toBeNull();
    expect(formatEta(0, 1e6)).toBeNull();
    expect(formatEta(40e6, 1e6)).toBe('40 s');
    expect(formatEta(60e6, 1e6)).toBe('1 min');
    expect(formatEta(61e6, 1e6)).toBe('2 min');
    expect(formatEta(7500e6, 1e6)).toBe('2 h 5 min');
  });
  it('floors percentages and caps them at 100', () => {
    expect(percent(0, 0)).toBe(0);
    expect(percent(999, 1000)).toBe(99);
    expect(percent(1000, 1000)).toBe(100);
    expect(percent(1200, 1000)).toBe(100);
  });
});

describe('envelopes', () => {
  it('accepts only well-formed client messages and drops extra fields', () => {
    expect(parseClientEnvelope('{"t":"signal","to":"s","sealed":"abc","extra":1}')).toEqual({ t: 'signal', to: 's', sealed: 'abc' });
    expect(parseClientEnvelope('{"t":"close"}')).toEqual({ t: 'close' });
    expect(parseClientEnvelope('{"t":"ping"}')).toEqual({ t: 'ping' });
    expect(parseClientEnvelope('{"t":"signal","to":1,"sealed":"abc"}')).toBeNull();
    expect(parseClientEnvelope('{"t":"welcome"}')).toBeNull();
    expect(parseClientEnvelope('null')).toBeNull();
    expect(parseClientEnvelope('not json')).toBeNull();
  });
  it('accepts server messages with a type and rejects the rest', () => {
    expect(parseServerEnvelope('{"t":"pong"}')).toEqual({ t: 'pong' });
    expect(parseServerEnvelope('{"t":"welcome","id":"r1","senderOnline":true}')).toEqual({ t: 'welcome', id: 'r1', senderOnline: true });
    expect(parseServerEnvelope('{"id":"r1"}')).toBeNull();
    expect(parseServerEnvelope('"pong"')).toBeNull();
    expect(parseServerEnvelope('{')).toBeNull();
  });
});

describe('control messages', () => {
  it('parses typed objects only', () => {
    expect(parseControl('{"t":"ack","fileId":1,"chunk":64}')).toEqual({ t: 'ack', fileId: 1, chunk: 64 });
    expect(parseControl('{"t":5}')).toBeNull();
    expect(parseControl('[]')).toBeNull();
    expect(parseControl('')).toBeNull();
  });
  it('cleans unsafe names', () => {
    expect(safeFileName('...hidden')).toBe('hidden');
    expect(safeFileName('a<b>c?.txt')).toBe('a_b_c_.txt');
    expect(safeFileName('C:\\Users\\x\\')).toBe('file');
    expect(safeFileName('x'.repeat(300))).toHaveLength(200);
  });
});

describe('room codes and bytes', () => {
  it('makes room codes from the Crockford alphabet', () => {
    for (let i = 0; i < 50; i++) {
      const code = randomCode(ROOM_ID_LENGTH);
      expect(isRoomId(code)).toBe(true);
      expect([...code].every((c) => CROCKFORD.includes(c))).toBe(true);
    }
    expect(isRoomId('ABCDEFGHJK')).toBe(true);
    expect(isRoomId('ABCDEFGHIK')).toBe(false); // I is not in the alphabet
    expect(isRoomId('abcdefghjk')).toBe(false);
    expect(isRoomId('ABCDEFGHJ')).toBe(false);
  });
  it('joins, compares and hex-encodes bytes', () => {
    const joined = concatBytes(new Uint8Array([1, 2]), new Uint8Array(0), new Uint8Array([255]));
    expect([...joined]).toEqual([1, 2, 255]);
    expect(toHex(joined)).toBe('0102ff');
    expect(bytesEqual(joined, new Uint8Array([1, 2, 255]))).toBe(true);
    expect(bytesEqual(joined, new Uint8Array([1, 2, 254]))).toBe(false);
    expect(bytesEqual(joined, new Uint8Array([1, 2]))).toBe(false);
  });
  it('accepts 4 to 6 digit PINs', () => {
    expect(isValidPin('1234')).toBe(true);
    expect(isValidPin('123456')).toBe(true);
    expect(isValidPin('123')).toBe(false);
    expect(isValidPin('1234567')).toBe(false);
    expect(isValidPin('12a4')).toBe(false);
    expect(isValidPin(' 1234')).toBe(false);
  });
});

describe('hashing', () => {
  const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const file = (bytes: Uint8Array): SourceFile & { reads: number } => {
    const f = {
      name: 'x.bin',
      size: bytes.length,
      type: 'application/octet-stream',
      lastModified: 0,
      reads: 0,
      slice: async (start: number, end: number) => {
        f.reads++;
        return bytes.slice(start, end);
      },
    };
    return f as unknown as SourceFile & { reads: number };
  };

  it('matches known SHA-256 digests, fed whole or in pieces', () => {
    const h = newHasher();
    expect(h.hex()).toBe(EMPTY);
    const parts = newHasher();
    parts.update(utf8.encode('a'));
    parts.update(utf8.encode('bc'));
    expect(parts.hex()).toBe(ABC);
  });
  it('hashes a file in 1 MiB reads', async () => {
    expect(await hashFile(file(utf8.encode('abc')))).toBe(ABC);
    expect(await hashFile(file(new Uint8Array(0)))).toBe(EMPTY);
    const big = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => i & 255);
    const f = file(big);
    const whole = newHasher();
    whole.update(big);
    expect(await hashFile(f)).toBe(whole.hex());
    expect(f.reads).toBe(3);
  });
});

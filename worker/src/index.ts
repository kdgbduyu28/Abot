/**
 * abot-signal: WebSocket signaling for Abot rooms (one Durable Object per room)
 * and short-lived TURN credentials. It relays sealed blobs only; it never sees
 * file names, sizes, SDP or ICE candidates.
 *
 *   GET /room/<roomId>?role=sender&token=<secret>   WebSocket (sender)
 *   GET /room/<roomId>?role=receiver                WebSocket (receiver)
 *   GET /turn?room=<roomId>                         { iceServers }
 *   GET /health                                     "ok"
 */
import { DurableObject } from 'cloudflare:workers';
import { STUN_URL } from '../../src/protocol/constants';
import { isRoomId, toHex, utf8 } from '../../src/protocol/encoding';
import type { Role } from '../../src/protocol/envelope';
import { Room, type Peer, type RoomState } from './room';

export interface Env {
  ROOMS: DurableObjectNamespace<RoomDO>;
  /** "true" to hand out Cloudflare TURN credentials; anything else = STUN only (cost kill switch). */
  TURN_ENABLED?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /** Comma-separated origins allowed to call /turn and open sockets. */
  ALLOWED_ORIGINS?: string;
}

const TURN_TTL_SECONDS = 4 * 60 * 60;

/** Best-effort per-isolate limits; enough to blunt casual abuse on the free plan. */
const LIMITS = { create: 10, join: 60, turn: 30 } as const;
const hits = new Map<string, { at: number; n: number }>();

function limited(kind: keyof typeof LIMITS, ip: string): boolean {
  const key = `${kind}:${ip}`;
  const now = Date.now();
  const h = hits.get(key);
  if (!h || now - h.at >= 60_000) {
    if (hits.size > 10_000) hits.clear();
    hits.set(key, { at: now, n: 1 });
    return false;
  }
  return ++h.n > LIMITS[kind];
}

function allowedOrigin(env: Env, origin: string | null): string | null {
  if (!origin) return null;
  const list = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.includes(origin) ? origin : null;
}

function json(body: unknown, status: number, origin: string | null): Response {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (origin) Object.assign(headers, { 'access-control-allow-origin': origin, vary: 'Origin' });
  return new Response(JSON.stringify(body), { status, headers });
}

async function sha256Hex(s: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(s))));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
    const origin = allowedOrigin(env, req.headers.get('origin'));

    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: origin
          ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400', vary: 'Origin' }
          : {},
      });
    }

    if (url.pathname === '/health') return new Response('ok');

    const roomMatch = /^\/room\/([0-9A-Z]+)$/.exec(url.pathname);
    if (roomMatch) {
      const roomId = roomMatch[1];
      if (!isRoomId(roomId)) return new Response('bad room', { status: 400 });
      if (req.headers.get('upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      if (req.headers.get('origin') && !origin) return new Response('origin not allowed', { status: 403 });
      const role = url.searchParams.get('role') as Role | null;
      if (role !== 'sender' && role !== 'receiver') return new Response('bad role', { status: 400 });
      if (limited(role === 'sender' ? 'create' : 'join', ip)) return new Response('slow down', { status: 429 });

      let tokenHash = '';
      if (role === 'sender') {
        const token = url.searchParams.get('token') ?? '';
        if (token.length < 22) return new Response('bad token', { status: 400 });
        tokenHash = await sha256Hex(token);
      }
      const headers = new Headers(req.headers);
      headers.set('x-abot-role', role);
      headers.set('x-abot-token-hash', tokenHash);
      return env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch(new Request('https://room/connect', { headers }));
    }

    if (url.pathname === '/turn') {
      const stunOnly = { iceServers: [{ urls: STUN_URL }] };
      const roomId = url.searchParams.get('room') ?? '';
      if (!isRoomId(roomId)) return json({ error: 'bad-room' }, 400, origin);
      if (limited('turn', ip)) return json({ error: 'rate-limited' }, 429, origin);
      if (env.TURN_ENABLED !== 'true' || !env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return json(stunOnly, 200, origin);

      const live = await env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch('https://room/live');
      if (live.status !== 200) return json({ error: 'no-room' }, 404, origin);

      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
        },
      );
      if (!res.ok) return json(stunOnly, 200, origin);
      const body = (await res.json()) as { iceServers?: unknown };
      const list = (Array.isArray(body.iceServers) ? body.iceServers : body.iceServers ? [body.iceServers] : []) as {
        urls: string | string[];
        username?: string;
        credential?: string;
      }[];
      // Browsers block port 53; Cloudflare's docs recommend dropping those URLs.
      const iceServers = list
        .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)) }))
        .filter((s) => s.urls.length > 0);
      return json({ iceServers: iceServers.length ? iceServers : stunOnly.iceServers }, 200, origin);
    }

    return new Response('not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

type Attachment = { id: string; role: Role };

/** One signaling room. Uses the WebSocket Hibernation API so idle rooms cost nothing. */
export class RoomDO extends DurableObject<Env> {
  private st?: RoomState;
  private room?: Room;

  private async load(): Promise<Room> {
    if (!this.room) {
      this.st = (await this.ctx.storage.get<RoomState>('st')) ?? { nextId: 0 };
      this.room = new Room(this.st, () => this.peers());
    }
    return this.room;
  }

  private peers(): Peer[] {
    const out: Peer[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a) out.push({ id: a.id, role: a.role, sock: ws });
    }
    return out;
  }

  private async save(room: Room): Promise<void> {
    if (room.st.closed) {
      await this.ctx.storage.deleteAll();
      return;
    }
    await this.ctx.storage.put('st', room.st);
    const next = room.nextAlarm();
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  async fetch(req: Request): Promise<Response> {
    const room = await this.load();
    const path = new URL(req.url).pathname;

    if (path === '/live') return new Response(null, { status: room.isLive() ? 200 : 404 });

    const role = req.headers.get('x-abot-role') as Role;
    const tokenHash = req.headers.get('x-abot-token-hash') || null;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const id = room.connect(role, tokenHash, server);
    if (id) server.serializeAttachment({ id, role } satisfies Attachment);
    await this.save(room);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer): Promise<void> {
    const room = await this.load();
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a) return;
    room.message({ ...a, sock: ws }, typeof msg === 'string' ? msg : '');
    if (room.st.closed) await this.save(room);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const room = await this.load();
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a) return;
    room.disconnect({ ...a, sock: ws });
    await this.save(room);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const room = await this.load();
    room.alarm();
    await this.save(room);
  }
}

/**
 * Share links: https://<host>/r#<roomId>.<linkKey>
 *
 * Both parts live in the URL fragment, which browsers never send to any
 * server, so even the static host never learns which room a link points to.
 */
import { fromB64url, isRoomId, randomCode, randomBytes, toB64url, ROOM_ID_LENGTH } from './encoding';
import { LINK_KEY_BYTES } from './seal';

export type LinkParts = { roomId: string; linkKey: Uint8Array };

export function newLink(): LinkParts {
  return { roomId: randomCode(ROOM_ID_LENGTH), linkKey: randomBytes(LINK_KEY_BYTES) };
}

export function buildLink(origin: string, parts: LinkParts): string {
  return `${origin.replace(/\/$/, '')}/r#${parts.roomId}.${toB64url(parts.linkKey)}`;
}

/** Parse a fragment (with or without the leading #). Returns null when malformed. */
export function parseFragment(fragment: string): LinkParts | null {
  const m = /^#?([0-9A-Z]+)\.([A-Za-z0-9_-]+)$/.exec(fragment.trim());
  if (!m || !isRoomId(m[1])) return null;
  const key = fromB64url(m[2]);
  if (!key || key.length !== LINK_KEY_BYTES) return null;
  return { roomId: m[1], linkKey: key };
}

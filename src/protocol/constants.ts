/** Protocol numbers shared by sender, receiver and the signaling Worker. */

export const PROTOCOL_VERSION = 1;

/** Plaintext bytes per binary chunk frame. */
export const CHUNK_SIZE = 64 * 1024;

/** Sender pauses reading when the data channel buffer is above this... */
export const BUFFER_HIGH = 4 * 1024 * 1024;
/** ...and resumes when it drains below this (`bufferedAmountLowThreshold`). */
export const BUFFER_LOW = 1 * 1024 * 1024;

/** Receiver acknowledges every this many chunks once they are written to disk or memory. */
export const ACK_EVERY = 64;
/** Sender stops sending when this many bytes are unacknowledged (protects the receiver's memory). */
export const MAX_UNACKED = 16 * 1024 * 1024;

export const MAX_RECEIVERS = 5;
export const SENDER_GRACE_MS = 60_000;
export const ROOM_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Largest signaling message the Worker relays. */
export const MAX_SIGNAL_BYTES = 16 * 1024;

export const PIN_MAX_TRIES = 5;
/** After this many wrong PINs across all receivers, the room stops accepting PIN attempts. */
export const PIN_ROOM_MAX_TRIES = 25;

/** Browsers without disk streaming keep the whole file in memory; warn above this. */
export const MEMORY_WARN_BYTES = 500 * 1024 * 1024;

/** The sender's fixed peer id in a room. Receivers get r1, r2, ... */
export const SENDER_ID = 's';

export const STUN_URL = 'stun:stun.cloudflare.com:3478';

# Abot — design

*2026-11-28. Status: draft, awaiting owner approval.*

"Abot" (from *iabot*, to hand something over) is a disposable peer-to-peer file
transfer. The sender picks files, shares a link or QR code, and the receiver
downloads straight from the sender's device. Nothing is stored on any server;
when the sender closes the page, the files are gone.

## 1. Intent and why

- **A tool people actually use**, built reliability-first. The owner's call
  (on recommendation): it doubles as a portfolio piece for the "web + mobile
  developer" positioning, and an interviewer will try it live — so it must
  work on Philippine mobile data, not just on home Wi-Fi.
- **Zero storage cost** is the point of the design, not a side effect.
- Prior art exists (FilePizza, PairDrop, ShareDrop). Abot's edge is execution:
  mobile-first, QR, Filipino copy, signaling the server cannot read, resume,
  and later a native Android sender sharing the same protocol.

**Success test:** a 2 GB file sent from a phone on Globe/Smart mobile data to a
laptop on another network arrives intact (hash verified) without babysitting.

## 2. Goals, non-goals, anti-goals

**Goals (v1, web):**
- Send one or more files; get a link + QR code.
- Up to 5 receivers downloading at the same time; sender sees each one's progress.
- Signaling is sealed with a key that lives only in the link, so the server
  cannot read or tamper with the connection setup (see §5.3).
- Optional PIN.
- Resume after a dropped connection (same page session).
- TURN relay fallback for networks that block direct connections.
- Save large files straight to disk where the browser allows it.
- Detect Messenger/Facebook/Instagram in-app browsers and prompt to open in a
  real browser.
- English + Filipino, light/dark mode, no accounts.

**Non-goals (v1):**
- Android app (v2, same codebase), offline nearby mode (v3), swarm/group
  mode (v4).
- Resuming after the *page* reloads or the browser closes.
- Transfers when the sender is offline ("send later").
- Service-worker streaming downloads for Safari/Firefox (later; v1 warns instead).

**Anti-goals (failure even if it "works"):**
- File contents or file names ever passing through or resting on a server
  we run, in readable form.
- Accounts, sign-up, tracking, ads.
- A surprise bill: relay usage must stay inside Cloudflare's free allowance by
  design (§5.7).
- Silent failure — every stall states its reason ("Sender went offline",
  "Your network blocks direct connections, using relay…").

## 3. Constraints

- TypeScript throughout. Expo SDK 57 + expo-router + react-native-web, same
  as Lipad/Pabili (`personal/lipad/package.json` is the reference for versions).
  Zustand for state, Vitest for tests.
- Cloudflare free tier: Pages for the app, one Worker with a Durable Object
  for signaling, Cloudflare Realtime TURN for relay.
- Hosting name: **abot-ph.pages.dev** (`abot.pages.dev` is taken; checked
  2026-11-28). Signaling Worker: `abot-signal`.
- Protocol code must be platform-neutral (no DOM types in `src/protocol`) so
  the v2 Android app (`react-native-webrtc`) reuses it unchanged.
- Repo: `personal/abot`, GitHub `kdgbduyu28/Abot` (not created yet).

## 4. Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. TypeScript everywhere: Expo (web now, Android later) + Cloudflare Worker signaling, plain WebRTC data channels** | One language, one protocol implementation shared by web and Android; full control of chunking, resume, privacy; we write signaling ourselves | **Chosen** |
| B. Vite web app + native Kotlin Android app | Best Android background/nearby support, but the transfer protocol is written and debugged twice, and receivers on Android would need an install | Rejected |
| C. WebTorrent as the transport | Swarm for free and a fast first demo, but must hash the whole file before sharing, depends on flaky public trackers (or self-hosting one), anyone with the info hash can join, heavy bundle with Node polyfills | Rejected for v1; reconsidered for v4 group mode with a self-hosted tracker |

## 5. Design

### 5.1 Architecture

```
 Sender browser ──WebSocket──┐            ┌──WebSocket── Receiver browser(s)
   (Expo web app)            ▼            ▼
                      abot-signal Worker
                      └─ Durable Object per room  (relays sealed blobs only)
                      └─ GET /turn  → short-lived Cloudflare TURN credentials

 Sender ◀════ RTCDataChannel (DTLS, direct or via TURN) ════▶ Receiver
```

- **App** (Cloudflare Pages, static `expo export --platform web`): all
  transfer logic runs in the browser.
- **Signaling Worker + Durable Object** (one DO instance per room, WebSocket
  Hibernation API): forwards opaque sealed messages between the sender and
  receivers of a room. It knows room IDs, peer counts and IP addresses; it
  never sees file names, sizes, SDP or ICE candidates in readable form.
- **STUN:** `stun:stun.cloudflare.com:3478` (free, unlimited).
- **TURN:** Cloudflare Realtime TURN; the Worker holds the API key as a secret
  and hands out credentials with a short TTL.

### 5.2 Links and rooms

```
https://abot-ph.pages.dev/r#<roomId>.<linkKey>
```
- `roomId`: 10 chars, random, Crockford base32 (~50 bits). Only routes to the DO.
- `linkKey`: 32 random bytes, base64url.
- Both live in the URL **fragment**, which browsers never send to any server,
  so even the static host never learns the room. It also keeps `/r` a single
  static page (no dynamic route or redirect rules on Pages). *(Changed during
  build, 2026-11-28; was `/r/<roomId>#k=<linkKey>`.)*
- The QR code encodes the full link. A "Copy link" and native share button
  sit beside it.
- A room lives while the sender's socket is connected, plus a 60 s grace
  period for sender reconnects. Hard cap 24 h. When it ends, the DO tells
  receivers `room-closed` and deletes its state.

### 5.3 Sealed signaling

- Every payload the clients exchange through the Worker (SDP offers/answers,
  ICE candidates, hello messages) is encrypted with AES-256-GCM using a key
  derived from `linkKey` via HKDF-SHA-256 (`info = "abot-signal-v1"`), with a
  random 96-bit nonce per message.
- Why this matters: the SDP carries the DTLS certificate fingerprints. Because
  the server cannot read or forge SDP, it cannot sit in the middle, so the
  WebRTC data channel's built-in DTLS encryption is genuinely end-to-end.
  **No second encryption layer on file chunks** — DTLS plus authenticated
  fingerprints already covers it.
- The DO only sees an envelope: `{ type, from, to, sealed }`, where `type` is
  `join | signal | leave` and `from`/`to` are DO-assigned peer IDs.

### 5.4 Signaling flow

1. Sender creates a room: `roomId` + `linkKey` are generated **client-side**;
   the sender opens `wss://abot-signal…/room/<roomId>?role=sender`. The DO
   rejects a second sender for the same room.
2. Receiver opens the link and connects with `role=receiver`. The DO assigns a
   peer ID and sends `peer-joined` to the sender. Sixth concurrent receiver is
   refused with `room-full`.
3. Receiver sends a sealed `hello`. If the sender can't open it (wrong key),
   the sender ignores that peer and the DO closes it after 10 s with no reply.
4. Sender creates one `RTCPeerConnection` and one ordered, reliable data
   channel per receiver, and exchanges sealed offer/answer/ICE (trickle ICE).
5. Once connected, signaling stays open only for ICE restarts and `leave`.

**Rate limits in the Worker:** room creation and joins per IP per minute;
message size cap (16 KB); messages per socket per second. Exact numbers are
the builder's call.

### 5.5 On the data channel

Control messages are JSON strings; file data are binary frames.

- `manifest` (sender → receiver): files `[{ id, name, size, type, lastModified }]`,
  `chunkSize`, `pinRequired`.
- **PIN** (optional, 4–6 digits, set by sender before sharing):
  sender sends `pin-challenge { nonce }`; receiver replies
  `pin-response { mac = HMAC-SHA-256(linkKey, nonce ‖ pin) }`. Sender verifies.
  Five wrong attempts → that peer is disconnected and its room slot blocked for
  the room's lifetime. The manifest is withheld until the PIN passes.
- `request { fileId, fromChunk }` (receiver → sender): starts or resumes a file.
- Binary chunk frame: `[u8 kind=1][u16 fileId][u32 chunkIndex][payload]`,
  64 KiB payload.
- `file-end { fileId, sha256 }`: sender hashes the file incrementally while
  reading it the first time (`@noble/hashes` SHA-256; WebCrypto has no
  incremental hashing). Receiver hashes what it writes, in order, and compares.
  Mismatch → the file is marked failed and offered for retry.
- `cancel`, `done`, `error { code }`.

**Backpressure:** the sender pauses reading when `bufferedAmount` exceeds
4 MiB and resumes on `bufferedamountlow` (threshold 1 MiB). Tuning is the
builder's call; these numbers are the starting point.

**Multiple receivers:** each has its own channel and read cursor; the sender
reads the `File` via `Blob.slice()` per receiver (cheap, no extra copies).

### 5.6 Reliability

- **Resume:** the receiver keeps, per file, the next expected chunk index and
  its running hash state. On disconnect it reconnects signaling, the peers do
  an ICE restart (or a new peer connection if that fails), and the receiver
  sends `request { fileId, fromChunk }`. Works only while both pages stay open.
- **Keep-alive on the sender:** Screen Wake Lock while any transfer is active;
  `beforeunload` warning; full-screen "Keep this open" state.
- **Connection type shown:** after connecting, read `getStats()` for the
  selected candidate pair and show "Direct" or "Via relay".
- **Every stall has a message** (anti-goal): sender offline, receiver offline,
  relay in use, relay unavailable, PIN wrong, room full, room closed, hash
  mismatch, disk full / write failed.

### 5.7 TURN relay and cost guard

- Cloudflare Realtime TURN: first 1,000 GB/month free (shared with their SFU),
  then $0.05/GB of egress (checked 2026-11-28 on Cloudflare's pricing docs).
- `GET /turn?room=<roomId>` on the Worker returns ICE servers with a credential
  TTL of a few hours, only for rooms that currently exist, rate-limited per room.
- Clients try direct first (STUN) and add TURN servers from the start so ICE can
  fall back automatically.
- **Cost guard:** the Worker has a `TURN_ENABLED` variable (kill switch) and
  stops issuing credentials when it is false. Relay traffic cannot be metered
  inside the Worker, so v1 relies on rate limits + the kill switch; the owner
  checks the Cloudflare dashboard. Without TURN, transfers that need a relay
  fail with a clear message instead of costing money.

### 5.8 Saving files (receiver)

Pick a strategy per browser, in this order:
1. **Chromium desktop** (`showSaveFilePicker` / `showDirectoryPicker`): one
   file → save picker; several files → pick a folder, write each file into it.
   Writes stream to disk; no size limit beyond disk space.
2. **Everything else:** collect chunks in memory, build a `Blob`, trigger a
   download. Above 500 MB show a warning before starting ("This browser keeps
   the file in memory; large files may fail. Use Chrome on a computer for big
   files.").

### 5.9 Screens

**Home (`/`)**
```
  Abot
  Send files straight from your device. Nothing is uploaded.
  [ Choose files ]          (also drag and drop)
  Optional PIN: [____]
```

**Sending (`/` after picking)**
```
  Keep this page open — files send from this device.
  [  QR CODE  ]   abot-ph.pages.dev/r/7KQ2…   [Copy] [Share]
  3 files · 2.1 GB
  Receivers
   • Receiver 1 — Direct — 63%  ████████░░░  4.2 MB/s
   • Receiver 2 — Via relay — waiting for PIN
  [ Stop sharing ]
```

**Receiving (`/r/:roomId`)**
```
  Ready to download from the sender
  vacation.mp4      1.9 GB
  notes.pdf         2.1 MB
  [ Download all ]
  Direct connection · 5.1 MB/s · 6 min left
```

**In-app browser banner** (Messenger/Facebook/Instagram/Line detected by
user agent): "Open in Chrome/Safari for downloads to work." Android: an
`intent://` link to Chrome. iOS: "Tap ••• → Open in Safari" with a copy button.

Visual style, exact copy and the Filipino translations are the builder's call,
following Presyo/Pabili conventions (light/dark, en/fil toggle in a small
settings menu).

### 5.10 Code layout

```
personal/abot/
  app/                     expo-router screens (index, r/[roomId])
  src/protocol/            platform-neutral: framing, sealing, PIN, manifest,
                           resume state, constants
  src/transfer/            sender + receiver state machines (zustand stores)
  src/platform/            web adapters: RTCPeerConnection factory, file
                           reader, save strategies, wake lock, in-app detection
  src/i18n/                en + fil strings
  worker/                  abot-signal Worker + Durable Object + /turn
    wrangler.toml
  docs/superpowers/specs/  this file
```
The Worker imports the envelope types from `src/protocol` by relative path; no
monorepo tooling.

### 5.11 Testing

- **Unit (Vitest):** framing encode/decode, seal/open, HKDF, PIN challenge,
  resume bookkeeping, save-strategy selection, in-app browser detection.
- **Worker (Vitest + `@cloudflare/vitest-pool-workers`):** room lifecycle,
  sender uniqueness, room-full, routing, grace period, rate limits, `/turn`
  gating and kill switch.
- **End-to-end (Playwright, Chromium):** two pages on localhost transfer
  several files including one > 100 MB; drop and resume mid-file; wrong PIN;
  hash mismatch injection.
- **Manual before calling v1 done:** the success test in §1 on real networks;
  iPhone Safari as receiver; Messenger in-app browser banner.

## 6. Left to the builder

Visual design and copy; Filipino translations; rate-limit numbers;
backpressure tuning; exact error codes; receiver naming ("Receiver 1" vs a
device hint); whether the QR uses a library or a small encoder.

## 7. Later versions (same protocol)

- **v2 Android app:** same Expo codebase with `react-native-webrtc` in a dev
  build; foreground service (Kotlin module) for background sending; Android
  share-sheet target; deep links for `/r/` URLs; stream to storage with
  `expo-file-system`. APK via the existing GitHub Actions release flow.
- **v3 offline nearby mode:** Android Nearby Connections native module.
- **v4 group mode:** receivers forward pieces to each other (own piece-swap
  layer over existing channels, or WebTorrent with a self-hosted tracker on a
  Durable Object).

# Abot

**Send files straight from your device. Nothing is uploaded.**

Live: https://abot-ph.pages.dev

<p align="center">
  <img src="docs/screenshot.png" alt="Abot on a desktop browser" width="72%">
  <img src="docs/screenshot-mobile.png" alt="Abot on a phone" width="22%">
</p>

Abot (from *iabot*, "to hand over") is a disposable peer-to-peer file transfer.
Pick files, share the link or QR code, and the other person downloads them
directly from your browser over WebRTC. When you close the page, the files are
gone: there is no storage, no account and no upload.

## How it works

```
 Sender browser ──WebSocket──┐            ┌──WebSocket── Receiver browser(s)
                             ▼            ▼
                      abot-signal Worker (Cloudflare)
                      └─ Durable Object per room: relays sealed blobs only
                      └─ /turn: short-lived relay credentials

 Sender ◀════ RTCDataChannel (DTLS, direct or via TURN relay) ════▶ Receiver
```

- **Links keep the key out of every server.** A link looks like
  `https://abot-ph.pages.dev/r#<room>.<key>`. Everything after `#` stays in the
  browser, so neither the static host nor the Worker ever sees the key.
- **Sealed signaling.** Connection setup (SDP offers, ICE candidates) is
  encrypted with AES-256-GCM using a key derived from the link key. The Worker
  can't read or forge it, so it can't swap the DTLS fingerprints, so the data
  channel's built-in encryption is genuinely end-to-end.
- **Optional PIN**, checked with an HMAC challenge so the PIN never crosses the
  wire. Five wrong tries locks that receiver out.
- **Reliable transfers.** 64 KiB chunks, buffer backpressure plus receiver
  acknowledgements (so a slow disk can't flood memory), per-file SHA-256 check,
  and resume from the next missing chunk after a dropped connection.
- **Saves straight to disk** on Chrome/Edge (folder or file picker); other
  browsers build the file in memory and warn above 500 MB.
- **Up to 5 receivers at once**, each with their own connection and progress.
- Detects Messenger/Facebook/Instagram in-app browsers and asks people to open
  the link in a real browser.
- English and Filipino, light and dark mode.

## Project layout

| Path | What |
|---|---|
| `src/protocol/` | Platform-neutral protocol: link format, sealing, PIN, frames, envelopes. Shared with the Worker and the future Android app. |
| `src/transfer/` | Sender and receiver engines, signaling client, hashing. |
| `src/platform/web.ts` | Browser adapters: file picking, saving, wake lock, in-app detection. |
| `src/app/` | Screens: `/` sends, `/r` receives. |
| `worker/` | `abot-signal` Cloudflare Worker + Durable Object (room logic in `room.ts`, testable without Cloudflare). |
| `tests/` | Vitest tests. |
| `docs/superpowers/specs/` | Design doc. |

## Develop

```bash
npm install
npm run worker:dev   # signaling Worker on http://localhost:8787
npm run web          # app on http://localhost:8081
```

```bash
npm test             # vitest
npm run typecheck    # app; the Worker: npx tsc --noEmit -p worker
```

### Browser tests

```bash
npx playwright install chromium   # once
npm run e2e:build                 # the site in dist-e2e, for the local Worker
npm run e2e
```

Playwright opens separate browsers for the sender and each receiver and sends
generated files through the built site and the real Worker code under `wrangler
dev`, comparing SHA-256 sums at the end. The tests cover several files, PINs,
resuming, damaged data, several receivers, dead links, stopping, a phone-size
screen, and axe scans of the screens in light and dark. Ports 8081 and 8787
must be free.

Everything stays on your machine: `e2e:build` sets `EXPO_PUBLIC_ICE_HOST_ONLY`,
which turns STUN and TURN off (never set it for a real build), and a test fails
if a page contacts any other host. Pull requests run them in
`.github/workflows/browser-tests.yml`, which needs no secrets and doesn't gate
deploys.

## Release

Pushing to `main` deploys automatically (`.github/workflows/deploy.yml`): checks,
then the Worker and the site, then an Android APK on a GitHub Release whenever
`app.json`'s `version` has no release yet. Bump the version to ship a new APK.
It needs a `CLOUDFLARE_API_TOKEN` secret (Workers Scripts: Edit, Cloudflare
Pages: Edit) plus `CLOUDFLARE_ACCOUNT_ID` and `SIGNAL_URL` variables.

To deploy from your machine instead:

```bash
./scripts/release.sh
```

Deploys the `abot-signal` Worker, builds the site against the Worker's URL, and
deploys it to Cloudflare Pages (`abot-ph`). `--no-deploy` builds only,
`--skip-worker` reuses an existing Worker (set `EXPO_PUBLIC_SIGNAL_URL`).

### TURN relay (optional)

Some networks (mobile data behind carrier NAT, strict firewalls) block direct
connections. To relay those through Cloudflare Realtime TURN:

1. Create a TURN key in the Cloudflare dashboard (Realtime → TURN).
2. `cd worker && npx wrangler secret put TURN_KEY_ID` and `... TURN_KEY_API_TOKEN`
3. Set `TURN_ENABLED = "true"` in `worker/wrangler.toml` and redeploy.

The first 1,000 GB a month are free, then $0.05/GB. Setting `TURN_ENABLED` back
to `"false"` is the kill switch: transfers that need a relay then fail with a
clear message instead of costing money.

## Android app

The same codebase builds an Android app (`.github/workflows/android-release.yml`,
run by the deploy workflow for each new `app.json` version, or on a `v*` tag).
On Android:

- Sending and receiving keep running with the screen off: a foreground service
  (`modules/abot-native`, Kotlin) shows an ongoing notification with
  progress and holds CPU and Wi-Fi locks. It never touches file data.
- Files are picked and saved with the system pickers; saves go straight to the
  folder you choose.
- Abot shows up in the Android share menu: share photos or files from any app
  and they open on the send screen, ready to share.
- Share links (`abot-ph.pages.dev/r#…`) open in the app; receivers without the
  app just use the website.
- Camera and microphone permissions are removed.

## Limits

- On the web the sender must keep the page open; phones pause background tabs
  (the Android app doesn't have this problem).
- Android 15 limits background data transfers to 6 hours a day.
- Speed is capped by the sender's upload speed, shared across receivers.
- Rooms last at most 24 hours.

## License

MIT

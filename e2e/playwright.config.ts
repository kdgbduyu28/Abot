import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const root = join(__dirname, '..');
const ci = !!process.env.CI;

/**
 * Real browsers, the built site (npm run e2e:build) and the signaling Worker under
 * `wrangler dev`, all on this machine. The ports match ALLOWED_ORIGINS in wrangler.toml.
 */
export default defineConfig({
  testDir: __dirname,
  outputDir: join(root, 'test-results'),
  workers: 1,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: ci ? [['list'], ['github'], ['html', { open: 'never', outputFolder: join(root, 'playwright-report') }]] : 'list',
  use: {
    browserName: 'chromium',
    trace: 'on-first-retry',
    launchOptions: {
      args: [
        // Plain host candidates: CI machines have no mDNS to resolve the hidden ones.
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--allow-loopback-in-peer-connection',
        // Nothing but this machine resolves, including any STUN or TURN server.
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
      ],
    },
  },
  // Never reuse a running server: a normal dev build would use the public STUN server.
  webServer: [
    { command: 'node serve.mjs', cwd: __dirname, url: 'http://127.0.0.1:8081/', reuseExistingServer: false },
    {
      command: 'npx --yes wrangler@4 dev e2e.ts --ip 127.0.0.1 --port 8787 --var TURN_ENABLED:false --show-interactive-dev-session=false',
      cwd: join(root, 'worker'),
      url: 'http://127.0.0.1:8787/health',
      reuseExistingServer: false,
      timeout: 120_000,
      env: { WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' },
    },
  ],
});

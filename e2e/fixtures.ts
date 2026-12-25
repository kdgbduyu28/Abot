import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test as base, expect, type BrowserContextOptions, type Download, type Locator, type Page } from '@playwright/test';

export { expect };

export const MiB = 1024 * 1024;
/** Matches CHUNK_SIZE in src/protocol/constants.ts. */
export const CHUNK = 64 * 1024;

const LOCAL = new Set(['localhost:8081', 'localhost:8787']);
/** Only the test site and the local Worker; blob: and data: never leave the page. */
const allowed = (url: URL) => url.protocol === 'blob:' || url.protocol === 'data:' || url.protocol === 'about:' || LOCAL.has(url.host);

/** What `instrument` adds to every page. */
type Probe = {
  /** Every ICE server the app asked for; must stay empty. */
  iceServers: unknown[];
  /** Control messages this side sent over data channels. */
  control: { t: string; fileId?: number; fromChunk?: number }[];
  /** File chunks this side sent. */
  chunks: number;
  /** Stop sending after this many chunks, by reporting a full buffer. */
  holdAfter: number;
  /** Flip a bit in this chunk on its way out. */
  corrupt: number;
  channel: RTCDataChannel | null;
};
type Probed = Window & { __probe?: Probe };

/** Runs in the page before the app: watches WebRTC, and hides the native save pickers. */
function instrument() {
  const probe: Probe = { iceServers: [], control: [], chunks: 0, holdAfter: Infinity, corrupt: -1, channel: null };
  (window as Probed).__probe = probe;

  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(config?: RTCConfiguration) {
      super(config);
      probe.iceServers.push(...(config?.iceServers ?? []));
    }
  };

  const proto = RTCDataChannel.prototype;
  const send = proto.send as unknown as (this: RTCDataChannel, data: string | ArrayBuffer) => void;
  proto.send = function (this: RTCDataChannel, data: unknown) {
    if (typeof data === 'string') {
      probe.control.push(JSON.parse(data));
      return send.call(this, data);
    }
    let bytes = data as ArrayBuffer;
    if (++probe.chunks === probe.corrupt) {
      bytes = bytes.slice(0);
      new Uint8Array(bytes)[bytes.byteLength - 1] ^= 1;
    }
    probe.channel = this;
    send.call(this, bytes);
  } as typeof proto.send;
  const buffered = Object.getOwnPropertyDescriptor(proto, 'bufferedAmount')!;
  Object.defineProperty(proto, 'bufferedAmount', {
    configurable: true,
    get(this: RTCDataChannel) {
      return probe.chunks >= probe.holdAfter ? Infinity : buffered.get!.call(this);
    },
  });

  // Playwright can't drive these dialogs. Without them the app saves through downloads,
  // as it does in Firefox, Safari and on phones. A test can put a fake one back.
  for (const name of ['showSaveFilePicker', 'showDirectoryPicker']) {
    Object.defineProperty(window, name, { value: undefined, configurable: true, writable: true });
  }
}

type Fixtures = {
  /** A page in its own browser context: a different person's browser. */
  open: (options?: BrowserContextOptions) => Promise<Page>;
};

export const test = base.extend<Fixtures>({
  open: async ({ browser }, use) => {
    const pages: Page[] = [];
    const problems: string[] = [];
    await use(async (options = {}) => {
      const context = await browser.newContext({ baseURL: 'http://localhost:8081', serviceWorkers: 'block', ...options });
      await context.addInitScript(instrument);
      await context.route(
        (url) => !allowed(url),
        (route) => {
          problems.push(`request to another host: ${route.request().url()}`);
          return route.abort();
        },
      );
      await context.routeWebSocket(
        (url) => !allowed(url),
        (ws) => {
          problems.push(`socket to another host: ${ws.url()}`);
          return ws.close();
        },
      );
      const page = await context.newPage();
      page.on('request', (r) => {
        if (r.method() !== 'GET') problems.push(`${r.method()} ${r.url()}: nothing should be uploaded`);
      });
      page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
      pages.push(page);
      return page;
    });
    for (const page of pages) {
      if (page.isClosed()) continue;
      const servers = await page.evaluate(() => (window as Probed).__probe?.iceServers ?? []);
      if (servers.length) problems.push(`ICE servers used: ${JSON.stringify(servers)}`);
    }
    await Promise.all(pages.map((p) => p.context().close()));
    expect(problems).toEqual([]);
  },
});

// ---- files ----

export type TestFile = { name: string; mimeType: string; buffer: Buffer };

export function makeFile(name: string, size: number, mimeType = 'application/octet-stream'): TestFile {
  return { name, mimeType, buffer: randomBytes(size) };
}

export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** { name: sha256 }, to compare what was sent with what arrived. */
export const sums = (files: TestFile[]) => Object.fromEntries(files.map((f) => [f.name, sha256(f.buffer)]));

// ---- driving the app ----

/** The visible page, without the screen reader live regions that repeat its text. */
export const main = (page: Page): Locator => page.getByRole('main');

export const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });

export async function choose(page: Page, files: TestFile[]): Promise<void> {
  // The page is static HTML until the app takes over, so an early click does nothing.
  await expect(async () => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 2_000 }),
      page.getByRole('button', { name: 'Choose files' }).click({ timeout: 2_000 }),
    ]);
    await chooser.setFiles(files);
  }).toPass();
  await expect(main(page).getByText(files[0].name)).toBeVisible();
}

/** The share link, once the Worker has the room open. */
export async function linkOf(page: Page): Promise<string> {
  const link = main(page).getByText(/\/r#[0-9A-Z]{10}\./);
  await expect(link).toBeVisible();
  await expect(main(page).getByText('Connecting to the link service…')).toBeHidden();
  return (await link.textContent())!.trim();
}

/** Choose files, start sharing and return the link. */
export async function share(page: Page, files: TestFile[], pin?: string): Promise<string> {
  await page.goto('/');
  await choose(page, files);
  if (pin) {
    await page.getByRole('checkbox', { name: 'Ask for a PIN' }).click();
    await page.getByRole('textbox', { name: 'PIN' }).fill(pin);
  }
  await page.getByRole('button', { name: 'Start sharing' }).click();
  return linkOf(page);
}

export const downloadButton = (page: Page) => page.getByRole('button', { name: /^Download( all)?$/ });

/** Open a link and wait until its files are listed. */
export async function join(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await expect(heading(page, 'Ready to download from the sender')).toBeVisible();
}

/** Every file this page saves through the browser's downloads. Call before downloading. */
export function saved(page: Page) {
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  return {
    count: () => downloads.length,
    /** Wait for `n` files, then { name: sha256 } of what is on disk. */
    async sums(n: number): Promise<Record<string, string>> {
      await expect.poll(() => downloads.length).toBe(n);
      const out: Record<string, string> = {};
      for (const d of downloads) out[d.suggestedFilename()] = sha256(await readFile(await d.path()));
      return out;
    },
  };
}

export async function finished(page: Page): Promise<void> {
  await expect(heading(page, 'All files saved')).toBeVisible({ timeout: 45_000 });
  await expect(main(page).getByText('Every file was checked and arrived intact.')).toBeVisible();
}

// ---- the probe ----

/** Pause this sender once it has sent `chunks` chunks in all, to act mid-transfer. */
export const holdAfter = (page: Page, chunks: number) => page.evaluate((n) => void ((window as Probed).__probe!.holdAfter = n), chunks);
export const release = (page: Page) => page.evaluate(() => void ((window as Probed).__probe!.holdAfter = Infinity));
export const corruptChunk = (page: Page, n: number) => page.evaluate((x) => void ((window as Probed).__probe!.corrupt = x), n);
export const chunksSent = (page: Page) => page.evaluate(() => (window as Probed).__probe!.chunks);
/** The chunk each file request asked to start from. */
export const requestedFrom = (page: Page) =>
  page.evaluate(() => (window as Probed).__probe!.control.filter((c) => c.t === 'request').map((c) => c.fromChunk ?? -1));

/** Lose the connection mid-file, and let the sender run freely on the next one. */
export const dropConnection = (page: Page) =>
  page.evaluate(() => {
    const probe = (window as Probed).__probe!;
    probe.channel!.close();
    probe.holdAfter = Infinity;
  });

/** Wait until a download has started and is showing progress. */
export async function underway(page: Page): Promise<void> {
  await expect(page.getByRole('progressbar', { name: 'Download progress' })).toHaveAttribute('aria-valuenow', /[1-9]/);
}

/** Replace the Worker with one fixed reply, for states that take a day or bad luck to reach. */
export async function scriptedRoom(page: Page, reply: object): Promise<void> {
  await page.routeWebSocket(/\/room\//, (ws) => ws.send(JSON.stringify(reply)));
}

/** A well-formed link to a room nobody opened. */
export const UNKNOWN_LINK = `/r#0123456789.${'A'.repeat(43)}`;

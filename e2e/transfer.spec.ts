import { devices, type Page } from '@playwright/test';
import {
  CHUNK,
  MiB,
  UNKNOWN_LINK,
  choose,
  chunksSent,
  corruptChunk,
  downloadButton,
  dropConnection,
  expect,
  finished,
  heading,
  holdAfter,
  join,
  main,
  makeFile,
  release,
  requestedFrom,
  saved,
  scriptedRoom,
  sha256,
  share,
  sums,
  test,
  underway,
} from './fixtures';

/** Every message a page sends to the Worker, and the socket addresses. */
function watchSignaling(page: Page) {
  const urls: string[] = [];
  const sent: string[] = [];
  page.on('websocket', (ws) => {
    urls.push(ws.url());
    ws.on('framesent', (f) => sent.push(f.payload.toString()));
  });
  return { urls, sent };
}

test('a file arrives intact, and the Worker only sees sealed messages', async ({ open }) => {
  const file = makeFile('holiday plans.bin', 3 * MiB + 123);
  const sender = await open();
  const receiver = await open();
  const wires = [watchSignaling(sender), watchSignaling(receiver)];

  const link = await share(sender, [file]);
  const got = saved(receiver);
  await join(receiver, link);
  await expect(main(receiver).getByText(file.name)).toBeVisible();
  await downloadButton(receiver).click();
  await finished(receiver);

  expect(await got.sums(1)).toEqual(sums([file]));
  await expect(main(sender).getByText('Receiver 1 — Done')).toBeVisible();
  await expect(main(receiver).getByText('Direct connection')).toBeVisible();

  const key = link.split('.').pop()!;
  for (const { urls, sent } of wires) {
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.join()).not.toContain(key);
    const signals = sent.map((m) => JSON.parse(m)).filter((m) => m.t !== 'ping');
    expect(signals.length).toBeGreaterThan(0);
    for (const m of signals) expect(Object.keys(m).sort()).toEqual(['sealed', 't', 'to']);
    expect(sent.join()).not.toMatch(/holiday|candidate|fingerprint/);
    expect(sent.join()).not.toContain(key);
  }
});

test('several files of awkward sizes all arrive intact', async ({ open }) => {
  const files = [
    makeFile('photo one.jpg', 1.5 * MiB, 'image/jpeg'),
    makeFile('empty.txt', 0, 'text/plain'),
    makeFile('exactly-one-chunk.bin', CHUNK),
    makeFile('one-byte-over.bin', CHUNK + 1),
  ];
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, files);
  const got = saved(receiver);
  await join(receiver, link);
  await expect(main(receiver).getByText(/^4 files · /)).toBeVisible();
  await downloadButton(receiver).click();
  await finished(receiver);
  expect(await got.sums(files.length)).toEqual(sums(files));
});

test('saves straight into a chosen folder where the browser can', async ({ open }) => {
  const files = [makeFile('a.bin', 2 * MiB), makeFile('b.bin', 300_000)];
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, files);
  const got = saved(receiver);
  await join(receiver, link);
  // The browser's private folder stands in for one picked in the dialog.
  await receiver.evaluate(() =>
    Object.defineProperty(window, 'showDirectoryPicker', { value: () => navigator.storage.getDirectory(), configurable: true }),
  );
  await downloadButton(receiver).click();
  await finished(receiver);

  const onDisk = await receiver.evaluate(async (names) => {
    const dir = await navigator.storage.getDirectory();
    const out: Record<string, string> = {};
    for (const name of names) {
      const bytes = await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      out[name] = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  }, files.map((f) => f.name));
  expect(onDisk).toEqual(sums(files));
  expect(got.count()).toBe(0);
});

test('a wrong PIN shows nothing; the right one opens the files', async ({ open }) => {
  const file = makeFile('payslip.pdf', 200_000, 'application/pdf');
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, [file], '2580');
  const got = saved(receiver);

  await receiver.goto(link);
  const pin = receiver.getByRole('textbox', { name: 'PIN' });
  await expect(pin).toBeVisible();
  await expect(receiver.getByText(file.name)).toHaveCount(0);

  await pin.fill('1111');
  await receiver.getByRole('button', { name: 'Continue' }).click();
  await expect(main(receiver).getByText('Wrong PIN. 4 tries left.')).toBeVisible();
  await expect(receiver.getByText(file.name)).toHaveCount(0);

  await pin.fill('2580');
  await receiver.getByRole('button', { name: 'Continue' }).click();
  await downloadButton(receiver).click();
  await finished(receiver);
  expect(await got.sums(1)).toEqual(sums([file]));
});

test('five wrong PINs lock the receiver out', async ({ open }) => {
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, [makeFile('secret.bin', 1000)], '2580');
  await receiver.goto(link);
  for (let left = 4; left >= 0; left--) {
    await receiver.getByRole('textbox', { name: 'PIN' }).fill(`111${left}`);
    await receiver.getByRole('button', { name: 'Continue' }).click();
    if (left) await expect(main(receiver).getByText(`Wrong PIN. ${left} tries left.`)).toBeVisible();
  }
  await expect(main(receiver).getByText('Too many wrong PINs. Ask the sender for a new link.')).toBeVisible();
  await expect(main(sender).getByText('Receiver 1 — Blocked (wrong PIN)')).toBeVisible();
});

test('a dropped connection resumes where it stopped', async ({ open }) => {
  const file = makeFile('video.mp4', 12 * MiB, 'video/mp4');
  const total = file.buffer.length / CHUNK;
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, [file]);
  const got = saved(receiver);
  await join(receiver, link);

  await holdAfter(sender, 100);
  await downloadButton(receiver).click();
  await underway(receiver);
  await expect.poll(() => chunksSent(sender)).toBe(100); // all of them out before the line drops
  await dropConnection(sender);
  await expect(main(receiver).getByText('Connection dropped. Reconnecting and resuming…')).toBeVisible();
  await finished(receiver);

  expect(await got.sums(1)).toEqual(sums([file]));
  const from = await requestedFrom(receiver);
  expect(from).toHaveLength(2);
  expect(from[0]).toBe(0);
  expect(from[1]).toBeGreaterThan(0);
  // Only the missing part was sent again.
  expect(await chunksSent(sender)).toBe(100 + total - from[1]);
  await expect(main(sender).getByText('Receiver 1 — Done')).toBeVisible();
});

test('a damaged file is caught, not saved, and can be fetched again', async ({ open }) => {
  const file = makeFile('contract.pdf', 500_000, 'application/pdf');
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, [file]);
  const got = saved(receiver);
  await join(receiver, link);
  await corruptChunk(sender, 3);
  await downloadButton(receiver).click();
  await expect(main(receiver).getByText('Some files didn’t arrive intact.')).toBeVisible();
  expect(got.count()).toBe(0);

  await receiver.getByRole('button', { name: 'Retry failed files' }).click();
  await finished(receiver);
  expect(await got.sums(1)).toEqual(sums([file]));
});

test('several receivers download at once; one leaving does not stop the rest', async ({ open }) => {
  const file = makeFile('slides.key', 6 * MiB);
  const sender = await open();
  const link = await share(sender, [file]);
  const receivers = [await open(), await open(), await open()];
  const got = receivers.map(saved);
  for (const r of receivers) await join(r, link);

  await holdAfter(sender, 60);
  for (const r of receivers) await downloadButton(r).click();
  await expect(main(sender).getByText(/^Receiver \d — Downloading$/)).toHaveCount(3);
  await receivers[0].context().close();
  await release(sender);

  for (const i of [1, 2]) {
    await finished(receivers[i]);
    expect(await got[i].sums(1)).toEqual(sums([file]));
    await expect(main(sender).getByText(`Receiver ${i + 1} — Done`)).toBeVisible();
  }
  await expect(main(sender).getByText('Receiver 1 — Reconnecting…')).toBeVisible({ timeout: 40_000 });
});

test('a sixth receiver is turned away', async ({ open }) => {
  const sender = await open();
  const link = await share(sender, [makeFile('a.bin', 1000)]);
  for (let i = 0; i < 5; i++) await join(await open(), link);
  const sixth = await open();
  await sixth.goto(link);
  await expect(main(sixth).getByText('Five people are already downloading. Try again in a bit.')).toBeVisible();
});

test('stopping mid-transfer ends it for the receiver and kills the link', async ({ open }) => {
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, [makeFile('draft.bin', 6 * MiB)]);
  const got = saved(receiver);
  await join(receiver, link);
  await holdAfter(sender, 40);
  await downloadButton(receiver).click();
  await underway(receiver);

  await sender.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(heading(receiver, 'Download ended')).toBeVisible();
  await expect(main(receiver).getByText('The sender stopped sharing.')).toBeVisible();
  await expect(heading(sender, 'Send files straight from your device.')).toBeVisible();
  expect(got.count()).toBe(0);

  const late = await open();
  await late.goto(link);
  // Which of the two depends on whether the Worker still has the closed room in memory.
  await expect(main(late).getByText(/The sender stopped sharing\.|This link has ended or the sender never opened it\./)).toBeVisible();
});

test('cancelling the save dialog leaves the files ready to download', async ({ open }) => {
  const file = makeFile('a.bin', 1000);
  const sender = await open();
  const receiver = await open();
  const link = await share(sender, [file]);
  const got = saved(receiver);
  await join(receiver, link);
  await receiver.evaluate(() =>
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: () => {
        (window as Window & { asked?: boolean }).asked = true;
        return Promise.reject(new DOMException('cancelled', 'AbortError'));
      },
      configurable: true,
    }),
  );
  await downloadButton(receiver).click();
  await expect.poll(() => receiver.evaluate(() => (window as Window & { asked?: boolean }).asked)).toBe(true);
  await expect(downloadButton(receiver)).toBeVisible();
  expect(await requestedFrom(receiver)).toEqual([]);

  await receiver.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
  await downloadButton(receiver).click();
  await finished(receiver);
  expect(await got.sums(1)).toEqual(sums([file]));
});

test.describe('links that go nowhere', () => {
  test('a room nobody opened', async ({ open }) => {
    const page = await open();
    await page.goto(UNKNOWN_LINK);
    await expect(main(page).getByText('This link has ended or the sender never opened it.')).toBeVisible();
  });

  test('half a link', async ({ open }) => {
    const page = await open();
    await page.goto('/r#0123456789');
    await expect(heading(page, 'This link is incomplete')).toBeVisible();
    await page.getByRole('button', { name: 'Send files instead' }).click();
    await expect(heading(page, 'Send files straight from your device.')).toBeVisible();
  });

  // Rooms expire after 24 hours; the Worker's side of that is in tests/protocol.test.ts.
  test('an expired room, with a scripted Worker reply', async ({ open }) => {
    const page = await open();
    await scriptedRoom(page, { t: 'room-closed', reason: 'expired' });
    await page.goto(UNKNOWN_LINK);
    await expect(main(page).getByText('This link has expired (links last at most 24 hours).')).toBeVisible();
  });
});

test('works between two phones without sideways scrolling', async ({ open }) => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
  const files = [makeFile('IMG_20261225_a_rather_long_name_from_a_phone_camera_roll.jpg', 2 * MiB, 'image/jpeg'), makeFile('b.jpg', 90_000, 'image/jpeg')];
  const sender = await open(phone);
  const receiver = await open(phone);
  const fits = async (page: Page) => {
    const { content, screen } = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, screen: document.documentElement.clientWidth }));
    expect(content).toBeLessThanOrEqual(screen);
    const box = (await main(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(screen + 1);
  };

  await sender.goto('/');
  await choose(sender, files);
  await fits(sender);
  const link = await share(sender, files);
  await fits(sender);
  const got = saved(receiver);
  await join(receiver, link);
  await fits(receiver);
  await downloadButton(receiver).click();
  await finished(receiver);
  await fits(receiver);
  const arrived = await got.sums(files.length);
  expect(arrived).toEqual(sums(files));
  expect(arrived['b.jpg']).toBe(sha256(files[1].buffer));
});

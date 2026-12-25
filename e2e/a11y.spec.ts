import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  MiB,
  UNKNOWN_LINK,
  choose,
  corruptChunk,
  downloadButton,
  expect,
  finished,
  heading,
  holdAfter,
  join,
  linkOf,
  main,
  makeFile,
  release,
  scriptedRoom,
  share,
  test,
  underway,
} from './fixtures';

/** WCAG 2.2 A and AA rules on the page as it is now. */
async function scan(page: Page, screen: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const found = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
  expect.soft(found, screen).toEqual([]);
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`axe, ${colorScheme}`, () => {
    test('sending screens', async ({ open }) => {
      const file = makeFile('a.bin', 6 * MiB);
      const sender = await open({ colorScheme });
      await sender.goto('/');
      await expect(heading(sender, 'Send files straight from your device.')).toBeVisible();
      await scan(sender, 'nothing chosen');
      await choose(sender, [file]);
      await sender.getByRole('checkbox', { name: 'Ask for a PIN' }).click();
      await scan(sender, 'files and PIN');
      await sender.getByRole('checkbox', { name: 'Ask for a PIN' }).click();
      await sender.getByRole('button', { name: 'Start sharing' }).click();
      const link = await linkOf(sender);
      await scan(sender, 'sharing');

      const receiver = await open();
      await join(receiver, link);
      await holdAfter(sender, 40);
      await downloadButton(receiver).click();
      await expect(main(sender).getByText('Receiver 1 — Downloading')).toBeVisible();
      await scan(sender, 'sending');
    });

    test('sharing that was stopped', async ({ open }) => {
      const sender = await open({ colorScheme });
      await scriptedRoom(sender, { t: 'room-closed', reason: 'expired' });
      await sender.goto('/');
      await choose(sender, [makeFile('a.bin', 10)]);
      await sender.getByRole('button', { name: 'Start sharing' }).click();
      await expect(heading(sender, 'Sharing stopped')).toBeVisible();
      await scan(sender, 'sharing stopped');
    });

    test('receiving screens', async ({ open }) => {
      const sender = await open();
      const receiver = await open({ colorScheme });
      const link = await share(sender, [makeFile('a.bin', 6 * MiB), makeFile('b.bin', 1000)], '2580');
      await receiver.goto(link);
      const pin = receiver.getByRole('textbox', { name: 'PIN' });
      await pin.fill('1111');
      await receiver.getByRole('button', { name: 'Continue' }).click();
      await expect(main(receiver).getByText('Wrong PIN. 4 tries left.')).toBeVisible();
      await scan(receiver, 'wrong PIN');
      await pin.fill('2580');
      await receiver.getByRole('button', { name: 'Continue' }).click();
      await expect(downloadButton(receiver)).toBeVisible();
      await scan(receiver, 'ready');
      await holdAfter(sender, 40);
      await downloadButton(receiver).click();
      await underway(receiver);
      await scan(receiver, 'downloading');
      await release(sender);
      await finished(receiver);
      await scan(receiver, 'done');
    });

    test('a download with a damaged file', async ({ open }) => {
      const sender = await open();
      const receiver = await open({ colorScheme });
      await join(receiver, await share(sender, [makeFile('a.bin', 1000)]));
      await corruptChunk(sender, 1);
      await downloadButton(receiver).click();
      await expect(receiver.getByRole('button', { name: 'Retry failed files' })).toBeVisible();
      await scan(receiver, 'failed file');
    });

    test('waiting, connecting and ended', async ({ open }) => {
      const states = [
        { reply: { t: 'welcome', id: 'r1', senderOnline: false }, title: 'Waiting for the sender…' },
        { reply: { t: 'welcome', id: 'r1', senderOnline: true }, title: 'Connecting to the sender…' },
        { reply: { t: 'room-closed', reason: 'not-found' }, title: 'Download ended' },
      ];
      for (const { reply, title } of states) {
        const page = await open({ colorScheme });
        await scriptedRoom(page, reply);
        await page.goto(UNKNOWN_LINK);
        await expect(heading(page, title)).toBeVisible();
        await scan(page, title);
      }
    });

    test('a broken link inside the Messenger app', async ({ open }) => {
      const page = await open({
        colorScheme,
        userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36 [FB_IAB/MESSENGER;FBAV/500.0]',
      });
      await page.goto('/r#nope');
      await expect(heading(page, 'This link is incomplete')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
      await scan(page, 'broken link, in-app browser');
    });
  });
}

test('sharing with the keyboard keeps focus in place', async ({ open }) => {
  const page = await open();
  await page.goto('/');
  await choose(page, [makeFile('a.bin', 10), makeFile('b.bin', 10)]);

  await page.getByRole('button', { name: 'Remove a.bin' }).press('Enter');
  await expect(main(page).getByText('a.bin')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add more files' })).toBeFocused();

  const box = page.getByRole('checkbox', { name: 'Ask for a PIN' });
  await expect(box).not.toBeChecked();
  await box.press('Space');
  await expect(box).toBeChecked();
  await box.press('Space');
  await expect(box).not.toBeChecked();

  await page.getByRole('button', { name: 'Start sharing' }).press('Enter');
  await expect(heading(page, /^1 file · /)).toBeFocused();
});

test('the PIN form works with Enter and returns to the field when wrong', async ({ open }) => {
  const sender = await open();
  const receiver = await open();
  await receiver.goto(await share(sender, [makeFile('a.bin', 1000)], '2580'));
  const pin = receiver.getByRole('textbox', { name: 'PIN' });
  await expect(pin).toBeFocused();
  await pin.pressSequentially('1111');
  await pin.press('Enter');
  await expect(receiver.getByTestId('announcer-urgent')).toHaveText('Wrong PIN. 4 tries left.');
  await expect(pin).toBeFocused();
  await pin.fill('2580');
  await pin.press('Enter');
  await expect(heading(receiver, 'Ready to download from the sender')).toBeFocused();
});

test('progress and the result are announced', async ({ open }) => {
  const sender = await open();
  const receiver = await open();
  await join(receiver, await share(sender, [makeFile('a.bin', 6 * MiB)]));
  const spoken = receiver.getByTestId('announcer');
  await expect(spoken).toHaveText('Ready to download from the sender');
  // 60 of 96 chunks: 62%, announced in steps of 25.
  await holdAfter(sender, 60);
  await downloadButton(receiver).click();
  await expect(spoken).toHaveText('Downloading 50%');
  await expect(sender.getByTestId('announcer')).toHaveText('Receiver 1: Downloading');
  await release(sender);
  await finished(receiver);
  await expect(spoken).toHaveText('All files saved. Every file was checked and arrived intact.');
  await expect(sender.getByTestId('announcer')).toHaveText('Receiver 1: Done');
});

test('theme and language buttons keep focus, and the page says its language', async ({ open }) => {
  const page = await open({ colorScheme: 'light' });
  await page.goto('/');
  await expect(page).toHaveTitle('Abot · Send files');
  const theme = page.getByRole('button', { name: /^Change theme/ });
  await expect(async () => {
    await theme.click();
    await expect(theme).toHaveAccessibleName('Change theme: Dark', { timeout: 500 });
  }).toPass();
  await expect(theme).toBeFocused();

  await page.getByRole('button', { name: 'Change language: Filipino' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'fil');
  await expect(page.getByRole('button', { name: /English$/ })).toBeFocused();
  await expect(page).toHaveTitle('Abot · Magpadala ng files');
});

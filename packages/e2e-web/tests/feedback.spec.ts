/**
 * Report a bug and Send feedback, at the bottom of Account: what's written
 * and its screenshots reach the admin site, and what the admin site answers
 * reaches that person, as a popup when their app opens and under what they
 * sent.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FeedbackReport } from '@sattle/core';
import type { Locator, Page } from '@playwright/test';

import { accountPage, button, expectDisabled, tab } from '../src/actions';
import type { Api } from '../src/api';
import { ADMIN_TOKEN, API_URL } from '../src/env';
import { expect, test } from '../src/fixtures';

/** Any picture will do for a screenshot. This one is 1024 pixels square. */
const PICTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../apps/mobile/assets/icon.png');

const admin = { token: ADMIN_TOKEN };

/** What the admin site has from this person: the tests beside this one send theirs to the same place. */
const reportsFrom = async (api: Api, userId: string) =>
  (await api.call<FeedbackReport[]>('GET', '/admin/feedback', undefined, admin)).filter((r) => r.user.id === userId);

const answer = (api: Api, id: string, text: string) => api.call<FeedbackReport>('POST', `/admin/feedback/${id}/replies`, { text }, admin);

const shots = (page: Page) => page.getByRole('img', { name: /^Screenshot \d$/ });

async function addScreenshots(page: Page, n: number) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add screenshots', exact: true }).click();
  await (await chooser).setFiles(Array<string>(n).fill(PICTURE));
}

test('a bug, with screenshots, is sent and listed, and the admin site has it all', async ({ api, person }) => {
  const { page, userId } = await person('Yash');
  await accountPage(page, 'Report a bug');
  await expectDisabled(page, 'Send');
  await page.getByPlaceholder('What went wrong?').fill('Save does nothing');
  await addScreenshots(page, 2);
  await expect(shots(page)).toHaveCount(2);
  await expect(page.getByText('2 of 4', { exact: true })).toBeVisible();
  await button(page, 'Send').click();
  await expect(page.getByText('Sent. Thank you.')).toBeVisible();
  await expect(page.getByText('Save does nothing', { exact: true })).toBeVisible();
  await expect(page.getByText(/ · 2 screenshots$/)).toBeVisible();

  const [report, ...rest] = await reportsFrom(api, userId);
  expect(rest).toEqual([]);
  expect(report).toMatchObject({ kind: 'bug', text: 'Save does nothing', pictures: 2, platform: 'web', appVersion: 'e2e', user: { displayName: 'Yash' } });
  const picture = await page.request.get(`${API_URL}/admin/feedback/${report!.id}/pictures/1`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
  expect(picture.headers()['content-type']).toBe('image/jpeg');
  expect([...(await picture.body()).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);

  // Feedback has its own page, and a bug isn't on it.
  await accountPage(page, 'Send feedback');
  await expect(page.getByPlaceholder('What would make Sattle better?')).toBeVisible();
  await expect(page.getByText('Save does nothing', { exact: true })).toHaveCount(0);
});

test('takes four screenshots and no more, in one row, and one can be taken off again', async ({ person }) => {
  const { page } = await person('Yash');
  await page.setViewportSize({ width: 360, height: 780 });
  await accountPage(page, 'Send feedback');
  await addScreenshots(page, 6);
  await expect(shots(page)).toHaveCount(4);
  await expect(page.getByText('Only 4 screenshots fit.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add screenshots', exact: true })).toHaveCount(0);
  const top = async (at: Locator) => Math.round((await at.boundingBox())!.y);
  const row = await top(shots(page).first());
  expect(await top(shots(page).last())).toBe(row);
  await page.getByRole('button', { name: 'Remove screenshot 2', exact: true }).click();
  await expect(shots(page)).toHaveCount(3);
  expect(await top(page.getByRole('button', { name: 'Add screenshots', exact: true }))).toBe(row);
  await addScreenshots(page, 1);
  await expect(shots(page)).toHaveCount(4);
});

test('a screenshot that didn’t get through is sent again with Send, as the same report', async ({ api, person }) => {
  const { page, userId } = await person('Yash');
  await accountPage(page, 'Report a bug');
  await page.getByPlaceholder('What went wrong?').fill('It lost my place');
  await addScreenshots(page, 2);
  await expect(shots(page)).toHaveCount(2);
  let cut = 0;
  await page.route('**/me/feedback/*/pictures/1', async (route) => {
    if (route.request().method() === 'PUT' && cut++ === 0) await route.abort();
    else await route.continue();
  });
  await button(page, 'Send').click();
  await expect(page.getByText(/Couldn’t reach the server/)).toBeVisible();
  await expect(shots(page)).toHaveCount(2);
  await button(page, 'Send').click();
  await expect(page.getByText('Sent. Thank you.')).toBeVisible();
  expect(await reportsFrom(api, userId)).toMatchObject([{ text: 'It lost my place', pictures: 2 }]);
});

test('an answer comes up for them alone when the app opens, until it’s closed, and stays under what they sent', async ({ api, person }) => {
  const yash = await person('Yash');
  const { id } = await yash.api.call<{ id: string }>('POST', '/me/feedback', { kind: 'bug', text: 'Save does nothing' });
  await answer(api, id, 'Fixed in the next update. Thank you!');
  const priya = await person('Priya');

  const popup = yash.page.getByRole('alert');
  for (let open = 0; open < 2; open++) {
    await yash.page.reload();
    await expect(popup.getByText('About the bug you reported')).toBeVisible();
    await expect(popup.getByText('Fixed in the next update. Thank you!')).toBeVisible();
  }
  // Never kept on the device, where the next account signed in would find it.
  expect(await yash.page.evaluate(() => localStorage.getItem('sattle.messages'))).not.toContain('Fixed in the next update');
  await button(popup, 'Got it').click();
  await expect(popup).toHaveCount(0);
  await expect.poll(async () => (await reportsFrom(api, yash.userId))[0]!.replies[0]!.seenAt).toBeTruthy();

  await yash.page.reload();
  await expect(yash.page.getByText('What are you splitting?')).toBeVisible();
  await expect(popup).toHaveCount(0);
  await accountPage(yash.page, 'Report a bug');
  await expect(yash.page.getByText('Fixed in the next update. Thank you!')).toBeVisible();

  await priya.page.reload();
  await expect(priya.page.getByText('What are you splitting?')).toBeVisible();
  await expect(priya.page.getByRole('alert')).toHaveCount(0);
});

test('an answer read under the report first doesn’t come up as well', async ({ api, person }) => {
  const { page, userId, api: mine } = await person('Yash');
  const { id } = await mine.call<{ id: string }>('POST', '/me/feedback', { kind: 'feedback', text: 'Add dark icons' });
  await answer(api, id, 'Good idea.');
  await accountPage(page, 'Send feedback');
  await expect(page.getByText('Good idea.')).toBeVisible();
  await expect.poll(async () => (await reportsFrom(api, userId))[0]!.replies[0]!.seenAt).toBeTruthy();
  await page.reload();
  await tab(page, 'Account');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

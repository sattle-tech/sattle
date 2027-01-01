/**
 * The one-time tips that point at something already on the screen: a group's
 * stats, from the button and then on the page itself, and Account's Report a
 * bug and Contact us. Each comes up one time on a device and no more, however
 * it's left, and for someone who has had the app since before it was there.
 * Donate's is in messages.spec.ts,
 * with the link that puts it on Account. The tour of the split has a file of
 * its own (split-guide.spec.ts), and the camera's is with it (scan.spec.ts).
 */

import type { Page } from '@playwright/test';

import { back, button, goToGroup, groupHeader, groupTab, openGroup, tab } from '../src/actions';
import type { Api } from '../src/api';
import { coach, expectPointingAt, tip } from '../src/coach.helpers';
import { API_URL } from '../src/env';
import { expect, test, tipsSeen } from '../src/fixtures';
import { dated } from '../src/stats.helpers';

const statsTip = (page: Page) => page.getByRole('dialog', { name: 'Group stats', exact: true });
const statsTour = (page: Page) => page.getByRole('dialog', { name: 'How stats work', exact: true });
const accountTour = (page: Page) => page.getByRole('dialog', { name: 'Help and feedback', exact: true });
const statsButton = (page: Page) => page.getByRole('button', { name: 'Stats', exact: true });
const row = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** Someone who's had the app since before there were any but the tour of the split. Friends has one as the app opens, which is in friends.spec.ts. */
const before = ['friendsTour', 'splitTour'] as const;
const kept = (page: Page) => page.evaluate(() => localStorage.getItem('sattle.tips'));

/** Longer than a tip takes to come up. */
const longEnough = (page: Page) => page.waitForTimeout(1000);

/** How far down the page with this on it is scrolled. */
const scrolledTo = (page: Page, heading: string) =>
  page.getByText(heading, { exact: true }).evaluate((el) => {
    for (let at = el.parentElement; at; at = at.parentElement) if (at.scrollTop > 0) return at.scrollTop;
    return 0;
  });

const trip = async (api: Api) =>
  api.seedGroup({
    name: 'Trip',
    people: ['Om', 'Priya'],
    spends: [
      { description: 'Dinner', amount: 60_000, paidBy: 'Om' },
      { description: 'Cab', amount: 30_000, paidBy: 'Yash' },
    ],
  });

test.describe('A group’s stats', () => {
  test('are pointed out once, when there are two expenses to compare', async ({ person }) => {
    const { page } = await person('Yash', {
      tips: before,
      seed: async (api) => {
        await api.seedGroup({ name: 'Flat', people: ['Om'], spends: [{ description: 'Rent', amount: 90_000, paidBy: 'Yash' }] });
        await trip(api);
      },
    });
    await openGroup(page, 'Flat');
    await expect(statsButton(page)).toBeVisible();
    await longEnough(page);
    await expect(statsTip(page)).toHaveCount(0);
    await back(page);

    await openGroup(page, 'Trip');
    await expect(statsTip(page).getByText('See where the money went', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await expectPointingAt(page, statsButton(page));
    await expect(statsTip(page).getByRole('button')).toHaveText(['Got it']);
    await tip.gotIt(page).click();
    await expect(statsTip(page)).toHaveCount(0);
    await expect(groupHeader(page)).toBeVisible();
    expect(await kept(page)).toBe(tipsSeen('friendsTour', 'splitTour', 'statsButton'));

    await page.reload();
    await openGroup(page, 'Trip');
    await longEnough(page);
    await expect(statsTip(page)).toHaveCount(0);
  });

  test('open from the spotlight, and a tour of the page shows what there is to tap', async ({ person }) => {
    const yash = await person('Yash', { tips: before });
    const { page } = yash;
    const [dinner, cab] = (await trip(yash.api)).expenses;
    const year = new Date().getFullYear() - 1;
    await dated(page, new Map([[dinner!.id, `${year}-03-10T12:00:00.000Z`], [cab!.id, `${year}-03-12T12:00:00.000Z`]]));
    await goToGroup(page, 'Trip');
    await expect(coach(page, 'spotlight')).toBeVisible();
    await statsButton(page).click();
    await expect(statsTip(page)).toHaveCount(0);

    // Paid or Share: the switch in the spotlight is the real one.
    await expect(statsTour(page).getByText('1 of 3', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    const share = page.getByRole('radio', { name: 'Share' });
    await expectPointingAt(page, share);
    await share.click();
    await expect(share).toHaveAttribute('aria-checked', 'true');
    // Nothing else is in reach, the way back included.
    await expect(row(page, 'Back').click({ timeout: 1_500 })).rejects.toThrow(/intercepts pointer events/);

    // Whoever's first, and all about them, once they're tapped, is in the spotlight as well.
    await tip.next(page).click();
    await expect(statsTour(page).getByText('Tap a person', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    const first = page.getByRole('button', { name: /, share ₹/ }).first();
    await expectPointingAt(page, first);
    const closed = (await coach(page, 'spotlight').boundingBox())!.height;
    await first.click();
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await coach(page, 'spotlight').boundingBox())!.height).toBeGreaterThan(closed + 40);
    await expectPointingAt(page, page.getByText('Share, in 2 of 2'));

    // Further down than the screen shows: the page is scrolled to it.
    await tip.next(page).click();
    await expect(statsTour(page).getByText('Tap a column', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    const column = page.getByRole('button', { name: /12 Mar.*, ₹300$/ });
    await expectPointingAt(page, column);
    await column.click();
    await expect(page.getByText(/12 Mar.* · 1 expense/)).toBeVisible();
    await tip.gotIt(page).click();
    await expect(statsTour(page)).toHaveCount(0);
    // And back to where it starts.
    await expect.poll(() => scrolledTo(page, 'Spent together')).toBe(0);
    expect(await kept(page)).toBe(tipsSeen('friendsTour', 'splitTour', 'statsButton', 'statsTour'));

    await back(page);
    await longEnough(page);
    await expect(statsTip(page)).toHaveCount(0);
    await statsButton(page).click();
    await longEnough(page);
    await expect(statsTour(page)).toHaveCount(0);
  });

  test('all in one day has no columns, and the tour leaves them out', async ({ person }) => {
    const { page } = await person('Yash', { tips: [...before, 'statsButton'], seed: async (api) => void (await trip(api)) });
    await openGroup(page, 'Trip');
    await statsButton(page).click();
    await expect(statsTour(page).getByText('1 of 2', { exact: true })).toBeVisible();
    await tip.next(page).click();
    await expect(statsTour(page).getByText('2 of 2', { exact: true })).toBeVisible();
    await tip.back(page).click();
    await expect(statsTour(page).getByText('1 of 2', { exact: true })).toBeVisible();
    // Skip is done with it, and leaves the page up.
    await tip.skip(page).click();
    await expect(statsTour(page)).toHaveCount(0);
    await expect(page.getByText('Spent together')).toBeVisible();
    expect(await kept(page)).toBe(tipsSeen('friendsTour', 'splitTour', 'statsButton', 'statsTour'));
  });

  test('wait for the next visit when the camera has just been pointed out', async ({ person }) => {
    const { page } = await person('Yash', {
      tips: before,
      scanner: { scans: [], noticed: false, tipped: false },
      seed: async (api) => void (await trip(api)),
    });
    await openGroup(page, 'Trip');
    await expect(page.getByRole('dialog', { name: 'Scan a bill', exact: true })).toBeVisible();
    await tip.gotIt(page).click();
    await longEnough(page);
    await expect(statsTip(page)).toHaveCount(0);
    await back(page);
    await openGroup(page, 'Trip');
    await expect(statsTip(page)).toBeVisible();
  });
});

test.describe('Report a bug and Contact us', () => {
  test('are pointed out in turn, once, over the tab bar as well', async ({ person }) => {
    const { page } = await person('Yash', { tips: before });
    await longEnough(page);
    expect(await kept(page)).toBe(tipsSeen('friendsTour', 'splitTour'));
    await tab(page, 'Account');
    await expect(accountTour(page).getByText('1 of 2', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await expectPointingAt(page, row(page, 'Report a bug'));
    // The bar floats over the page, and under this.
    await expect(page.getByRole('tab', { name: 'Groups', exact: true }).click({ timeout: 1_500 })).rejects.toThrow(/intercepts pointer events/);

    await tip.next(page).click();
    await expect(accountTour(page).getByText('2 of 2', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await expectPointingAt(page, row(page, 'Contact us'));
    await tip.gotIt(page).click();
    await expect(accountTour(page)).toHaveCount(0);
    expect(await kept(page)).toBe(tipsSeen('contactUs', 'friendsTour', 'reportBug', 'splitTour'));
    // Back to the top, where the page starts.
    await expect.poll(() => scrolledTo(page, 'Preferences')).toBe(0);

    await tab(page, 'Groups');
    await tab(page, 'Account');
    await longEnough(page);
    await expect(accountTour(page)).toHaveCount(0);
  });

  test('open from the spotlight, and none of it is back afterwards', async ({ person }) => {
    const { page } = await person('Yash', { tips: before });
    await tab(page, 'Account');
    await expect(coach(page, 'spotlight')).toBeVisible();
    await row(page, 'Report a bug').click();
    await expect(page.getByPlaceholder('What went wrong?')).toBeVisible();
    await expect(accountTour(page)).toHaveCount(0);
    expect(await kept(page)).toBe(tipsSeen('contactUs', 'friendsTour', 'reportBug', 'splitTour'));
    await back(page);
    await expect(page.getByText('Signed in on this device')).toBeVisible();
    await longEnough(page);
    await expect(accountTour(page)).toHaveCount(0);
  });

  test('are done with by Skip, Escape and the back button', async ({ person }) => {
    for (const leave of [
      (page: Page) => tip.skip(page).click(),
      (page: Page) => page.keyboard.press('Escape'),
      (page: Page) => page.goBack(),
    ]) {
      const { page } = await person('Yash', { tips: before });
      await tab(page, 'Account');
      await expect(coach(page, 'spotlight')).toBeVisible();
      await leave(page);
      await expect(accountTour(page)).toHaveCount(0);
      await expect(page.getByText('Signed in on this device')).toBeVisible();
      expect(await kept(page)).toBe(tipsSeen('contactUs', 'friendsTour', 'reportBug', 'splitTour'));
    }
  });

  test('aren’t in the way of setting up getting paid', async ({ person }) => {
    const { page } = await person('Yash', {
      tips: before,
      seed: async (api) => {
        await api.seedGroup({ name: 'Flat', people: ['Om'], spends: [{ description: 'Rent', amount: 90_000, paidBy: 'Yash' }] });
      },
    });
    // The test server only pretends to pay, and there anyone can be paid. This is as a real one has it.
    await page.route(
      (url) => url.href === `${API_URL}/health` || url.href.startsWith(`${API_URL}/sync`),
      async (route) => {
        const response = await route.fetch();
        const real = (await response.text()).replace('"payments":"simulated"', '"payments":"real"').replaceAll('"receivable":true', '"receivable":false');
        await route.fulfill({ response, body: real });
      }
    );
    await page.reload();
    await openGroup(page, 'Flat');
    await groupTab(page, 'Settle up');
    await button(page, 'Set up getting paid').click();
    await expect(page.getByText('Signed in on this device')).toBeVisible();
    await longEnough(page);
    await expect(accountTour(page)).toHaveCount(0);
    // Come for its own sake, it has them.
    await tab(page, 'Groups');
    await tab(page, 'Account');
    await expect(accountTour(page)).toBeVisible();
  });
});

/** What the app keeps for someone who's come from the last version without these (v0.2.13), was shown all it had, and has since had the tour of friends. */
const UPDATED = ['friendsTour', 'scanBill', 'scanCamera', 'splitTour'] as const;

test.describe('Someone who had the app already, and has just been given this one', () => {
  test('is shown each of them, one time', async ({ person }) => {
    const { page } = await person('Yash', { tips: UPDATED, seed: async (api) => void (await trip(api)) });
    await openGroup(page, 'Trip');
    await expect(statsTip(page)).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await tip.gotIt(page).click();
    await statsButton(page).click();
    await expect(statsTour(page).getByText('1 of 2', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await tip.skip(page).click();
    await tab(page, 'Account');
    await expect(accountTour(page).getByText('1 of 2', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await tip.skip(page).click();
    expect(await kept(page)).toBe(tipsSeen(...UPDATED, 'contactUs', 'reportBug', 'statsButton', 'statsTour'));
  });

  test('isn’t shown one again after closing the app with it up', async ({ person }) => {
    const { page } = await person('Yash', { tips: UPDATED, seed: async (api) => void (await trip(api)) });
    await openGroup(page, 'Trip');
    await expect(statsTip(page)).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await page.reload();
    await openGroup(page, 'Trip');
    await longEnough(page);
    await expect(statsTip(page)).toHaveCount(0);

    await statsButton(page).click();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await page.reload();
    await openGroup(page, 'Trip');
    await statsButton(page).click();
    await longEnough(page);
    await expect(statsTour(page)).toHaveCount(0);

    await tab(page, 'Account');
    await expect(coach(page, 'spotlight')).toBeVisible();
    await page.reload();
    await tab(page, 'Account');
    await longEnough(page);
    await expect(accountTour(page)).toHaveCount(0);
  });
});

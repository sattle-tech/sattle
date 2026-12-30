/**
 * A group's stats: the button beside its name, what each part of the page
 * says, and looking at one month. The sums themselves are under vitest
 * (apps/mobile/src/data/stats.test.ts).
 */

import { back, breakdownRow, goToGroup, groupTab } from '../src/actions';
import { API_URL } from '../src/env';
import { expect, test, type Person } from '../src/fixtures';

import type { Page } from '@playwright/test';

const statsButton = (page: Page) => page.getByRole('button', { name: 'Stats', exact: true });

async function openStats(page: Page, group: string) {
  await goToGroup(page, group);
  await statsButton(page).click();
  await expect(page.getByText('Stats', { exact: true })).toBeVisible();
}

/** ₹900 between three: Om paid ₹600 of it, Yash ₹300, and Priya nothing. */
const trip = (yash: Person) =>
  yash.api.seedGroup({
    name: 'Trip',
    people: ['Om', 'Priya'],
    spends: [
      { description: 'Dinner', amount: 45_000, paidBy: 'Om' },
      { description: 'Cab', amount: 30_000, paidBy: 'Yash' },
      { description: 'dinner', amount: 15_000, paidBy: 'Om' },
    ],
  });

/**
 * An expense is dated when it's added, so a group that has been going for
 * months has to be made to look it: the dates are changed on their way to the app.
 */
async function dated(page: Page, dates: Map<string, string>) {
  const fix = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fix);
    if (!value || typeof value !== 'object') return value;
    const all = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fix(v)]));
    const at = dates.get(all.id as string);
    return at ? { ...all, createdAt: at } : all;
  };
  await page.route(
    (url) => url.href.startsWith(`${API_URL}/sync`),
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: fix(await response.json()) });
    }
  );
}

test('the button is there once something has been spent, and Back is to the tab it was opened from', async ({ person }) => {
  const yash = await person('Yash');
  await yash.api.seedGroup({ name: 'Flat', people: ['Om'] });
  await trip(yash);
  await goToGroup(yash.page, 'Flat');
  await expect(yash.page.getByText('No expenses yet')).toBeVisible();
  await expect(statsButton(yash.page)).toHaveCount(0);
  await back(yash.page);

  await goToGroup(yash.page, 'Trip');
  await groupTab(yash.page, 'Expenses');
  await statsButton(yash.page).click();
  await expect(yash.page.getByText('Spent together')).toBeVisible();
  await back(yash.page);
  await expect(yash.page.getByRole('tab', { name: 'Activity' }).first()).toHaveAttribute('aria-selected', 'true');
});

test('says what was spent, by whom and on what', async ({ person }) => {
  const yash = await person('Yash');
  const page = yash.page;
  await trip(yash);
  await openStats(page, 'Trip');

  await expect(breakdownRow(page, 'Spent together')).toContainText('₹900');
  await expect(breakdownRow(page, 'Spent together')).toContainText('3 expenses');
  await expect(breakdownRow(page, 'You paid')).toContainText('₹300');
  await expect(breakdownRow(page, 'Your share')).toContainText('₹300');
  await expect(breakdownRow(page, 'Per person')).toContainText('₹300');

  // Most first, by what they paid and then by their share.
  const people = page.getByRole('button', { name: /, (paid|share) ₹/ });
  await expect(people).toHaveCount(3);
  await expect(people.nth(0)).toHaveAccessibleName('Om, paid ₹600, 67%');
  await expect(people.nth(1)).toHaveAccessibleName('You, paid ₹300, 33%');
  await expect(people.nth(2)).toHaveAccessibleName('Priya, paid ₹0, 0%');
  await page.getByRole('radio', { name: 'Share' }).click();
  await expect(people.nth(0)).toHaveAccessibleName('You, share ₹300, 33%');

  // The two dinners are one line, with the capital it was given once.
  await expect(page.getByText('Dinner × 2')).toBeVisible();
  await expect(breakdownRow(page, 'Biggest expense')).toContainText('Dinner');
});

test('one person’s row opens on everything about them, with what’s been settled', async ({ person }) => {
  const yash = await person('Yash');
  const page = yash.page;
  const { group, idOf } = await trip(yash);
  await yash.api.markSettled({ groupId: group.id, fromMemberId: idOf('Priya'), toMemberId: idOf('Om'), amount: 10_000, note: 'Cash' });
  await openStats(page, 'Trip');

  await page.getByRole('button', { name: /^Priya, paid/ }).click();
  await expect(breakdownRow(page, 'Paid for 0 expenses')).toContainText('₹0');
  await expect(breakdownRow(page, 'Share, in 3 of 3')).toContainText('₹300');
  await expect(breakdownRow(page, 'Settled with others')).toContainText('₹100');
  await expect(breakdownRow(page, 'Still owes')).toContainText('₹200');
  // One open at a time.
  await page.getByRole('button', { name: /^Om, paid/ }).click();
  await expect(page.getByText('Still owes')).toHaveCount(0);
  await expect(breakdownRow(page, 'Got back')).toContainText('₹100');
  await expect(breakdownRow(page, 'Still to get back')).toContainText('₹200');

  await expect(page.getByText('₹100 settled')).toBeVisible();
  await expect(page.getByText('₹200 to go')).toBeVisible();
  await expect(page.getByText('Marked as settled × 1')).toBeVisible();
});

test('someone who owes one person and is owed the same by another isn’t called square', async ({ person }) => {
  const yash = await person('Yash');
  const page = yash.page;
  await yash.api.seedGroup({
    name: 'Trip',
    people: ['Om', 'Priya'],
    simplifyDebts: false,
    spends: [
      { description: 'Cab', amount: 10_000, paidBy: 'Yash', between: ['Om'] },
      { description: 'Lunch', amount: 10_000, paidBy: 'Om', between: ['Priya'] },
    ],
  });
  await openStats(page, 'Trip');
  await page.getByRole('button', { name: /^Om, paid/ }).click();
  await expect(breakdownRow(page, 'Still owes')).toContainText('₹100');
  await expect(breakdownRow(page, 'Still to get back')).toContainText('₹100');
  await expect(page.getByText('All square')).toHaveCount(0);
});

test('a group of more than one month can be looked at a month at a time', async ({ person }) => {
  const yash = await person('Yash');
  const page = yash.page;
  const { expenses } = await trip(yash);
  const year = new Date().getFullYear() - 1;
  const [dinner, cab, second] = expenses;
  await dated(
    page,
    new Map([
      [dinner!.id, `${year}-03-10T12:00:00.000Z`],
      [cab!.id, `${year}-03-12T12:00:00.000Z`],
      [second!.id, `${year}-04-20T12:00:00.000Z`],
    ])
  );
  await openStats(page, 'Trip');
  await expect(page.getByRole('radio', { name: 'All time' })).toHaveAttribute('aria-checked', 'true');
  await expect(breakdownRow(page, 'Spent together')).toContainText('₹900');

  await page.getByRole('radio', { name: `March ${year}` }).click();
  await expect(breakdownRow(page, `Spent in March ${year}`)).toContainText('₹750');
  await expect(page.getByRole('button', { name: /^Om, paid/ })).toHaveAccessibleName('Om, paid ₹450, 60%');
  // Where someone stands is only ever as of now.
  await page.getByRole('button', { name: /^Priya, paid/ }).click();
  await expect(page.getByText('Share, in 2 of 2')).toBeVisible();
  await expect(page.getByText('Still owes')).toHaveCount(0);

  // The tallest column is read out until another is tapped.
  await expect(page.getByText(/10 Mar.* · 1 expense/)).toBeVisible();
  await page.getByRole('button', { name: /12 Mar.*, ₹300$/ }).click();
  await expect(page.getByText(/12 Mar.* · 1 expense/)).toBeVisible();
});

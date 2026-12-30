/**
 * Omani rials, which have three decimals, and an expense or a debt paid in
 * another currency than its group's.
 *
 * The rates are this file's own (`rates`): the server under test would fetch
 * the day's, and nothing here reaches the network.
 */

import type { Page } from '@playwright/test';

import {
  button,
  createGroup,
  debtCard,
  expenseForm,
  goToGroup,
  groupTab,
  keptIn,
  makeAccount,
  saveExpense,
  seeAll,
  sheet,
} from '../src/actions';
import type { Api } from '../src/api';
import { API_URL } from '../src/env';
import { expect, test, type Person } from '../src/fixtures';
import { groupLinkToken, groupWhereGhostOwesMe, openGroupPage } from '../src/links.helpers';
import { duo, intoGroup, type DeviceFn } from '../src/settle.helpers';

/** What one of a currency is worth in another, in the smallest unit of that one: ₹243.51 to a rial, ₹93.63 to a dollar. */
const RATES: Record<string, number> = { 'OMR-INR': 24_351, 'USD-INR': 9_363, 'USD-OMR': 384.5, 'INR-OMR': 4.1066 };

/** Answers for the day's rates, once `up` is true. */
async function rates(page: Page, state = { up: true }) {
  await page.route(
    (url) => url.href.startsWith(`${API_URL}/rates/convert`),
    (route) => {
      const query = new URL(route.request().url()).searchParams;
      const [from, to] = [query.get('from'), query.get('to')];
      return state.up
        ? route.fulfill({ json: { from, to, rate: RATES[`${from}-${to}`], provider: 'Test', fetchedAt: new Date().toISOString() } })
        : route.fulfill({ status: 503, json: { code: 'network', message: 'Couldn’t get today’s rate.' } });
    }
  );
  return state;
}

/** Picks what it was paid in, from the sign beside the amount. */
async function paidIn(page: Page, from: string, to: 'Rupees' | 'Dollars' | 'Rials') {
  await page.getByRole('button', { name: `Paid in ${from}. Change`, exact: true }).click();
  await page.getByRole('radio', { name: to, exact: true }).click();
}

/** The same on the expense form, which gives the amount the cursor once the picker has closed. Typing anywhere before then ends up in it. */
async function expensePaidIn(page: Page, from: string, to: 'Rupees' | 'Dollars' | 'Rials') {
  await paidIn(page, from, to);
  await expect(expenseForm.amount(page)).toBeFocused();
}

const only = async (who: Person, groupId: string) => (await who.api.expenses(groupId))[0]!;

test.describe('a group kept in rials', () => {
  test('is made, split and settled with three decimals', async ({ device }) => {
    const { page } = await device();
    await page.goto('/');
    await makeAccount(page, 'Sam', { currencies: ['OMR'] });
    await createGroup(page, { name: 'Muscat', people: ['Ali'] });

    for (const [description, amount] of [['Karak', '0.330'], ['Water', '0.489'], ['Lunch', '0.765']] as const) {
      await button(page, 'Add expense').click();
      await expenseForm.amount(page).fill(amount);
      await expenseForm.description(page).fill(description);
      await saveExpense(page);
      await expect(page.getByText(new RegExp(`^You paid OMR\\s${amount.replace('.', '\\.')} · `))).toBeVisible();
    }

    // 0.165, 0.244 and 0.382 are Ali's: the odd baisa of each is on whoever paid.
    await groupTab(page, 'Settle up');
    const owed = debtCard(page, 'Ali pays you');
    await expect(owed.getByText(/^OMR\s0\.791$/)).toBeVisible();
  });

  test('is settled by marking it, to the baisa', async ({ api, device }) => {
    const { a, b, group, groupName } = await duo(api, device, {
      a: { currencies: ['OMR'] },
      group: 'Muscat',
      currency: 'OMR',
      spends: [{ description: 'Dinner', amount: 1_530, paidBy: 'Priya' }],
    });
    await intoGroup(a, groupName, 'Settle up');
    const owe = debtCard(a.page, 'You pay Priya');
    await expect(owe.getByText(/^OMR\s0\.765$/)).toBeVisible();
    await button(owe, 'Settle').click();
    await expect(a.page.getByText(/Sattle doesn’t move rials, so once you’ve paid, mark it settled\.$/)).toBeVisible();
    await expect(button(a.page, 'Pay with Lightning')).toHaveCount(0);
    await expect(button(a.page, 'Pay by UPI')).toHaveCount(0);
    await button(a.page, 'Mark as settled').click();
    await expect(a.page.getByText(/^OMR\s0\.765 to Priya is settled\.$/)).toBeVisible();
    const [settlement] = await b.api.settlements(group.id);
    expect(settlement).toMatchObject({ currency: 'OMR', amount: 765, status: 'manually_confirmed' });
  });

  test('is one of the currencies a new group can be kept in, for someone who uses more', async ({ person }) => {
    const { page } = await person('Yash', { currencies: ['INR', 'OMR'] });
    await button(page, 'New group').click();
    await keptIn(page, 'Rials');
  });
});

test.describe('an expense paid in another currency', () => {
  test('in rials, comes to rupees at the day’s rate, and keeps both', async ({ person }) => {
    const yash = await person('Yash', { currencies: ['INR', 'USD', 'OMR'] });
    const { group } = await yash.api.seedGroup({ name: 'Trip', people: ['Dev'] });
    await rates(yash.page);
    const { page } = yash;
    await goToGroup(page, 'Trip');
    await button(page, 'Add expense').click();
    await expensePaidIn(page, 'rupees', 'Rials');
    await expect(page.getByText('1 OMR = ₹243.51', { exact: true })).toBeVisible();
    await expenseForm.amount(page).fill('0.765');
    await expect(page.getByText('₹186.29', { exact: true })).toBeVisible();
    // A bill's lines are in the group's currency.
    await expect(button(page, 'Split by item')).toHaveCount(0);
    await expenseForm.description(page).fill('Karak');
    await saveExpense(page);
    await expect(page.getByText(/^You paid OMR\s0\.765 · /)).toBeVisible();
    await expect(page.getByText('₹186.29 split equally, 2 ways', { exact: true })).toBeVisible();
    expect(await only(yash, group.id)).toMatchObject({ amount: 18_629, original: { currency: 'OMR', amount: 765, rate: 24_351 } });

    // The history says what was paid and the rate.
    await seeAll(page);
    await page.getByRole('button', { name: /Karak/ }).first().click();
    await expect(sheet(page).getByText(/^OMR\s0\.765$/)).toBeVisible();
    await expect(sheet(page).getByText('1 OMR = ₹243.51')).toBeVisible();

    // Edited, it opens in rials at the rate it was added at, whatever the day's is now; and can go back to rupees.
    await button(sheet(page), 'Edit expense').click();
    await expect(expenseForm.amount(page)).toHaveValue('0.765');
    await expect(page.getByText('1 OMR = ₹243.51', { exact: true })).toBeVisible();
    await expensePaidIn(page, 'rials', 'Rupees');
    await expenseForm.amount(page).fill('190');
    await saveExpense(page, 'Save changes');
    await expect.poll(async () => (await only(yash, group.id)).amount).toBe(19_000);
    expect(await only(yash, group.id)).not.toHaveProperty('original');
  });

  test('goes each way between rupees, dollars and rials', async ({ person }) => {
    const yash = await person('Yash', { currencies: ['INR', 'USD', 'OMR'] });
    await rates(yash.page);
    const { page } = yash;
    const cases = [
      { group: 'INR', own: 'rupees', to: 'Dollars', typed: '10.50', comes: /^₹983\.12$/, says: '1 USD = ₹93.63', amount: 98_312 },
      { group: 'OMR', own: 'rials', to: 'Dollars', typed: '10', comes: /^OMR\s3\.845$/, says: /^1 OMR = \$2\.60$/, amount: 3_845 },
      { group: 'OMR', own: 'rials', to: 'Rupees', typed: '1000', comes: /^OMR\s4\.107$/, says: /^1 OMR = ₹243\.51$/, amount: 4_107 },
    ] as const;
    for (const [i, c] of cases.entries()) {
      const { group } = await yash.api.seedGroup({ name: `Trip ${i}`, people: ['Dev'], currency: c.group });
      await goToGroup(page, `Trip ${i}`);
      await button(page, 'Add expense').click();
      await expensePaidIn(page, c.own, c.to);
      await expenseForm.amount(page).fill(c.typed);
      await expect(page.getByText(c.comes)).toBeVisible();
      await expect(page.getByText(c.says)).toBeVisible();
      await expenseForm.description(page).fill('Taxi');
      await saveExpense(page);
      await expect(page.getByText('Taxi', { exact: true })).toBeVisible();
      await expect.poll(async () => (await yash.api.expenses(group.id))[0]?.amount).toBe(c.amount);
    }
  });

  test('isn’t saved without a rate, and asks again', async ({ person }) => {
    const { page, api } = await person('Yash', { currencies: ['INR', 'OMR'] });
    await api.seedGroup({ name: 'Trip', people: ['Dev'] });
    const state = await rates(page, { up: false });
    await goToGroup(page, 'Trip');
    await button(page, 'Add expense').click();
    await expensePaidIn(page, 'rupees', 'Rials');
    await expect(page.getByText('Couldn’t get today’s rate.', { exact: true })).toBeVisible();
    await expenseForm.amount(page).fill('2');
    await expenseForm.description(page).fill('Taxi');
    await saveExpense(page);
    await expect(page.getByText('There’s no rate for rials yet.')).toBeVisible();
    state.up = true;
    await button(page, 'Try again').click();
    await expect(page.getByText('₹487.02', { exact: true })).toBeVisible();
    await saveExpense(page);
    await expect(page.getByText(/^You paid OMR\s2 · /)).toBeVisible();
  });

  test('isn’t offered to someone who uses one currency', async ({ person }) => {
    const { page, api } = await person('Yash', { currencies: ['INR'] });
    await api.seedGroup({ name: 'Trip', people: ['Dev'] });
    await goToGroup(page, 'Trip');
    await button(page, 'Add expense').click();
    await expect(expenseForm.description(page)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Paid in/ })).toHaveCount(0);
  });
});

test.describe('a debt paid in another currency', () => {
  /** Yash owes Priya OMR 1.545, and uses rupees, dollars and bitcoin too. */
  const muscat = async (api: Api, device: DeviceFn) => {
    const both = await duo(api, device, {
      a: { currencies: ['INR', 'USD', 'OMR', 'BTC'] },
      b: { currencies: ['INR', 'OMR'] },
      group: 'Muscat',
      currency: 'OMR',
      spends: [{ description: 'Dinner', amount: 3_090, paidBy: 'Priya' }],
    });
    await rates(both.a.page);
    await rates(both.b.page);
    return both;
  };

  test('is shown in it at the day’s rate, and settled in rials, with what was paid in the history', async ({ api, device }) => {
    const { a, b, group, groupName } = await muscat(api, device);
    const { page } = a;
    await intoGroup(a, groupName, 'Settle up');
    await button(debtCard(page, 'You pay Priya'), 'Settle').click();
    await expect(button(page, 'Pay with Lightning')).toBeVisible();
    await paidIn(page, 'rials', 'Dollars');
    await expect(page.getByText('4.02', { exact: true })).toBeVisible();
    await expect(sheet(page).getByText(/^OMR\s1\.545$/)).toBeVisible();
    await expect(page.getByText(/^1 OMR = \$2\.60$/)).toBeVisible();
    // Dollars are paid outside Sattle.
    await expect(button(page, 'Pay with Lightning')).toHaveCount(0);
    await button(page, 'Mark as settled').click();
    await expect(page.getByText(/^OMR\s1\.545 to Priya is settled\. You paid \$4\.02\.$/)).toBeVisible();
    await button(page, 'Done').click();
    await expect(page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible();
    const [settlement] = await b.api.settlements(group.id);
    expect(settlement).toMatchObject({ currency: 'OMR', amount: 1_545, original: { currency: 'USD', amount: 402, rate: 384.5 } });

    await seeAll(page);
    await page.getByText('Yash settled with Priya', { exact: true }).click();
    await expect(sheet(page).getByText('$4.02', { exact: true })).toBeVisible();
    await expect(sheet(page).getByText(/^1 OMR = \$2\.60$/)).toBeVisible();
  });

  test('can be typed in it, for part of the debt, and going back to rials brings Lightning back', async ({ api, device }) => {
    const { a, b, group, groupName } = await muscat(api, device);
    const { page } = a;
    await intoGroup(a, groupName, 'Settle up');
    await button(debtCard(page, 'You pay Priya'), 'Settle').click();
    await paidIn(page, 'rials', 'Dollars');
    await page.getByRole('radio', { name: 'Part of it' }).click();
    const typed = page.getByRole('textbox', { name: 'How much, in dollars' });
    await expect(page.getByText('Up to $4.02.', { exact: true })).toBeVisible();
    await typed.fill('5');
    await expect(page.getByText('That’s more than the $4.02 owed.', { exact: true })).toBeVisible();
    await expect(button(page, 'Mark as settled')).toBeDisabled();
    await typed.fill('4.02');
    await expect(page.getByText('That’s all of it.', { exact: true })).toBeVisible();
    await typed.fill('2');
    await expect(page.getByText(/^The other OMR\s0\.776 stays owed\.$/)).toBeVisible();

    // What was typed was dollars.
    await paidIn(page, 'dollars', 'Rials');
    await expect(page.getByRole('textbox', { name: 'How much, in rials' })).toHaveValue('');
    await expect(button(page, 'Pay with Lightning')).toBeVisible();

    await paidIn(page, 'rials', 'Dollars');
    await typed.fill('2');
    await button(page, 'Mark as settled').click();
    await expect(page.getByText(/^OMR\s0\.769 to Priya is settled\. You paid \$2\. The other OMR\s0\.776 is still owed\.$/)).toBeVisible();
    expect((await b.api.settlements(group.id))[0]).toMatchObject({ amount: 769, original: { currency: 'USD', amount: 200 } });
  });

  test('can be marked by the person who was paid', async ({ api, device }) => {
    const { b, group, groupName } = await muscat(api, device);
    const { page } = b;
    await intoGroup(b, groupName, 'Settle up');
    await button(debtCard(page, 'Yash pays you'), 'Mark as settled').click();
    await expect(page.getByText('How much did Yash pay you?', { exact: true })).toBeVisible();
    await paidIn(page, 'rials', 'Rupees');
    // 1545 baisa at 4.1066 to a rupee.
    await expect(page.getByText('376.22', { exact: true })).toBeVisible();
    await button(sheet(page), 'Mark as settled').click();
    await expect(page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible();
    expect((await b.api.settlements(group.id))[0]).toMatchObject({ amount: 1_545, original: { currency: 'INR', amount: 37_622 } });
  });

  test('isn’t marked without a rate, and asks again', async ({ api, device }) => {
    const { a, groupName } = await muscat(api, device);
    const { page } = a;
    const state = await rates(page, { up: false });
    await intoGroup(a, groupName, 'Settle up');
    await button(debtCard(page, 'You pay Priya'), 'Settle').click();
    await paidIn(page, 'rials', 'Dollars');
    await expect(page.getByText('Couldn’t get today’s rate.', { exact: true })).toBeVisible();
    await expect(button(page, 'Mark as settled')).toBeDisabled();
    state.up = true;
    await button(page, 'Try again').click();
    await expect(page.getByText('4.02', { exact: true })).toBeVisible();
    await expect(button(page, 'Mark as settled')).toBeEnabled();
  });
});

test.describe('the link of a group kept in rials', () => {
  /** Om owes Yash OMR 1.545. Yash takes UPI and Lightning, and Om has the group's link and no app. */
  async function shared(person: (name: string) => Promise<Person>, device: DeviceFn) {
    const yash = await person('Yash');
    const { group, idOf } = await groupWhereGhostOwesMe(yash.api, { name: 'Muscat', me: 'Yash', debtor: 'Om', spent: 3_090, currency: 'OMR' });
    await yash.api.setUpiId('yash@okaxis');
    const { page } = await device();
    const state = await rates(page);
    await openGroupPage(page, await groupLinkToken(yash.api, group.id));
    return { yash, group, page, state, idOf };
  }

  test('has every way Yash can be paid, and UPI says what it comes to in rupees', async ({ person, device }) => {
    const { yash, group, page } = await shared(person, device);
    for (const way of ['Pay by UPI', 'Pay with Lightning', 'Mark as paid']) await expect(button(page, way)).toBeVisible();

    await button(page, 'Pay by UPI').click();
    // The debt as the group has it, and under it what UPI has to move.
    await expect(page.getByRole('button', { name: 'Paid in rials. Change', exact: true })).toBeVisible();
    await expect(page.getByText('1.545', { exact: true })).toBeVisible();
    await expect(page.getByText('₹376.22', { exact: true })).toBeVisible();
    await expect(page.getByText(/^1 OMR = ₹243\.51$/)).toBeVisible();
    await expect(page.getByText(/paste it and pay ₹376\.22\. Then come back and tap I’ve paid\. That settles it/)).toBeVisible();

    // Copying is leaving for the UPI app. The tab is reloaded while they're away, and still knows what they went to pay.
    await page.getByRole('button', { name: 'Copy UPI ID' }).click();
    await page.reload();
    await expect(page.getByText(/If you paid Yash the ₹376\.22, say so here\. That settles it/)).toBeVisible();
    await button(page, 'Yes, I’ve paid').click();
    await expect(page.getByText(/^Om paid Yash ₹376\.22 for OMR\s1\.545\. Yash can undo it if it didn’t arrive\.$/)).toBeVisible();
    await expect(page.getByText('All settled. Nobody owes anything.')).toBeVisible();
    expect(await yash.api.settlements(group.id)).toMatchObject([
      { rail: 'upi', amount: 1_545, currency: 'OMR', original: { currency: 'INR', amount: 37_622, rate: 4.1066 }, viaLink: true },
    ]);
  });

  test('all of it, paid by UPI, still settles it when less is owed by the time they’re back', async ({ person, device }) => {
    const { yash, group, page, idOf } = await shared(person, device);
    await button(page, 'Pay by UPI').click();
    await expect(page.getByText('₹376.22', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Copy UPI ID' }).click();
    // Om pays OMR 0.100 for the two of them meanwhile, and the tab was closed and opened again.
    await yash.api.addExpense({
      groupId: group.id, description: 'Karak', amount: 100, paidByMemberId: idOf('Om'), splitMode: 'equal',
      parts: [{ memberId: idOf('Om') }, { memberId: idOf('Yash') }],
    });
    await page.reload();
    await expect(page.getByText(/If you paid Yash the ₹376\.22, say so here\./)).toBeVisible();
    await button(page, 'Yes, I’ve paid').click();
    await expect(page.getByText('All settled. Nobody owes anything.')).toBeVisible();
    expect(await yash.api.settlements(group.id)).toMatchObject([{ rail: 'upi', amount: 1_495, original: { currency: 'INR', amount: 37_622 } }]);
  });

  test('part of it can be typed in rupees, and paying another way can be in any currency', async ({ person, device }) => {
    const { yash, group, page } = await shared(person, device);
    await button(page, 'Pay by UPI').click();
    await paidIn(page, 'rials', 'Rupees');
    await expect(page.getByText('376.22', { exact: true })).toBeVisible();
    await expect(page.getByText(/^OMR\s1\.545$/)).toHaveCount(2);
    await page.getByRole('radio', { name: 'Part of it' }).click();
    await page.getByRole('textbox', { name: 'How much, in rupees' }).fill('100');
    await expect(page.getByText(/^The other OMR\s1\.134 stays owed\.$/)).toBeVisible();
    await button(page, 'I’ve paid').click();
    await expect(page.getByText(/^Om paid Yash ₹100 for OMR\s0\.411, and OMR\s1\.134 is still owed\./)).toBeVisible();

    // Dollars can't go by UPI or Lightning, so there it's rials again, with nothing typed.
    await button(page, 'Mark as paid').click();
    await paidIn(page, 'rials', 'Dollars');
    await expect(page.getByText('2.95', { exact: true })).toBeVisible();
    await button(page, 'Pay with Lightning').click();
    await expect(page.getByRole('button', { name: /^Paid in/ })).toHaveCount(0);
    await expect(page.getByText(/^OMR\s1\.134$/)).toHaveCount(2);

    await button(page, 'Mark as paid').click();
    await paidIn(page, 'rials', 'Dollars');
    await button(page, 'Yes, I’ve paid').click();
    await expect(page.getByText(/^Om paid Yash \$2\.95 for OMR\s1\.134\./)).toBeVisible();
    expect((await yash.api.settlements(group.id)).map((s) => [s.rail, s.amount, s.original?.currency]).sort()).toEqual([
      ['manual', 1_134, 'USD'],
      ['upi', 411, 'INR'],
    ]);
  });

  test('over Lightning, asks for the rials in sats', async ({ person, device }) => {
    const { yash, group, page } = await shared(person, device);
    await button(page, 'Pay with Lightning').click();
    await button(page, 'Continue').click();
    await expect(page.getByText('Om, you owe Yash')).toBeVisible();
    await expect(page.getByText('Paid', { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(await yash.api.settlements(group.id)).toMatchObject([{ status: 'confirmed', amount: 1_545, quote: { currency: 'OMR', amountSat: 4_179 } }]);
  });

  test('can’t be paid by UPI without a rate, and asks again', async ({ person, device }) => {
    const { page, state } = await shared(person, device);
    state.up = false;
    await button(page, 'Pay by UPI').click();
    await expect(page.getByText('Couldn’t get today’s rate.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy UPI ID' })).toHaveCount(0);
    await expect(button(page, 'I’ve paid')).toHaveCount(0);
    state.up = true;
    await button(page, 'Try again').click();
    await expect(page.getByText('₹376.22', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy UPI ID' })).toBeVisible();
  });
});

/**
 * A group kept in dollars. Sattle keeps the count and moves no money, so
 * nothing in one settles by itself: no Lightning, no UPI. The first screen
 * takes dollars alone, with no UPI step and nothing asked about getting
 * paid; a dollar debt has Settle, whose sheet offers Mark as settled and
 * nothing else, even to someone who uses bitcoin; and the group's page
 * offers only Mark as paid, which the person owed confirms.
 */

import { accountPage, button, debtCard, groupTab, makeAccount, openGroup, tab } from '../src/actions';
import { expect, test } from '../src/fixtures';
import { groupLinkToken, groupWhereGhostOwesMe, openGroupPage } from '../src/links.helpers';
import { duo, intoGroup } from '../src/settle.helpers';

test.describe('a group kept in dollars', () => {
  test('the first screen takes dollars alone: no UPI step, a tour in dollars, nothing asked about getting paid', async ({
    device,
  }) => {
    const { page } = await device({ toured: false, getPaidDone: false });
    await page.goto('/');
    await makeAccount(page, 'Sam', { currencies: ['USD'], toured: false });

    // The tour's split, in dollars.
    await expect(page.getByText('$240', { exact: true })).toBeVisible();
    await expect(page.getByText('₹2,400')).toHaveCount(0);
    await button(page, 'Next').click();
    await button(page, 'Next').click();
    await expect(page.getByText('Cash, a bank transfer, any app', { exact: true })).toBeVisible();
    await expect(page.getByText('Bitcoin, over Lightning')).toHaveCount(0);
    await expect(page.getByText('UPI', { exact: true })).toHaveCount(0);
    await button(page, 'Continue').click();

    await expect(page.getByText('What are you splitting?')).toBeVisible();
    await expect(page.getByText('How should people pay you?')).toHaveCount(0);

    await tab(page, 'Account');
    await expect(page.getByText('Dollars', { exact: true })).toBeVisible();
    await expect(page.getByText('Get paid', { exact: true })).toHaveCount(0);
    await expect(page.getByText('UPI ID', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Lightning wallet', { exact: true })).toHaveCount(0);
    await accountPage(page, 'Currencies');
    await expect(page.getByText(/^Your groups are in dollars\. Pay each other however you like, then mark it settled/)).toBeVisible();

    await tab(page, 'Groups');
    await button(page, 'New group').click();
    // The one currency they use: nothing to choose.
    await expect(page.getByText('Dollars $', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Kept in / })).toHaveCount(0);
  });

  test('a debt is settled by marking it, from the Settle sheet, at once, with no way to pay offered', async ({
    api,
    device,
  }) => {
    // Neither device has chosen, so both use bitcoin and rupees too: a dollar group shows neither all the same.
    const { a, b, group, groupName } = await duo(api, device, {
      group: 'NYC',
      currency: 'USD',
      spends: [{ description: 'Dinner', amount: 8_000, paidBy: 'Priya' }],
    });

    // The person owed: Remind and Mark as settled, and no card asking them to set up getting paid.
    await intoGroup(b, groupName, 'Settle up');
    const owed = debtCard(b.page, 'Yash pays you');
    await expect(owed.getByText('$40')).toBeVisible();
    await expect(button(owed, 'Remind')).toBeVisible();
    await expect(owed.getByText('Paid you back?', { exact: true })).toBeVisible();
    await expect(b.page.getByText(/can’t pay you yet/)).toHaveCount(0);

    // The payer: Settle, not Pay.
    await intoGroup(a, groupName, 'Settle up');
    const owe = debtCard(a.page, 'You pay Priya');
    await expect(owe.getByText('$40')).toBeVisible();
    await expect(button(owe, 'Pay')).toHaveCount(0);
    await button(owe, 'Settle').click();
    await expect(
      a.page.getByText(
        'Pay Priya however you like: cash, a bank transfer, any app. Sattle doesn’t move dollars, so once you’ve paid, mark it settled.'
      )
    ).toBeVisible();
    await expect(button(a.page, 'Pay with Lightning')).toHaveCount(0);
    await expect(button(a.page, 'Pay by UPI')).toHaveCount(0);
    await button(a.page, 'Mark as settled').click();
    await expect(a.page.getByText('Settled', { exact: true })).toBeVisible();
    await expect(a.page.getByText('$40 to Priya is settled.')).toBeVisible();
    await button(a.page, 'Done').click();
    await expect(a.page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible();

    const [settlement] = await b.api.settlements(group.id);
    expect(settlement).toMatchObject({ currency: 'USD', amount: 4_000, rail: 'manual', status: 'manually_confirmed' });
  });

  test('someone who uses dollars alone is still shown UPI in a rupee group, not told there is no UPI ID', async ({
    api,
    device,
  }) => {
    const { a, b, groupName } = await duo(api, device, {
      a: { currencies: ['USD'] },
      spends: [{ description: 'Villa', amount: 60_000, paidBy: 'Priya' }],
    });
    await b.api.setUpiId('priya@okaxis');
    await intoGroup(a, groupName, 'Settle up');
    const owe = debtCard(a.page, 'You pay Priya');
    await expect(owe.getByText('₹300')).toBeVisible();
    await expect(a.page.getByText(/hasn’t added a UPI ID/)).toHaveCount(0);
    await button(owe, 'Pay').click();
    await expect(button(a.page, 'Pay by UPI')).toBeVisible();
    // Bitcoin stays out of their way.
    await expect(button(a.page, 'Pay with Lightning')).toHaveCount(0);
  });

  test('the group’s page offers only Mark as paid, which the person owed confirms', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'NYC', me: 'Yash', debtor: 'Om', spent: 6_000, currency: 'USD' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(guest.page.getByText('Pay Yash however you like, then mark it as paid.')).toBeVisible();
    await expect(button(guest.page, 'Pay with Lightning')).toHaveCount(0);
    await expect(button(guest.page, 'Pay by UPI')).toHaveCount(0);
    await button(guest.page, 'Mark as paid').click();
    await expect(guest.page.getByText('Paid Yash?', { exact: true })).toBeVisible();
    await expect(
      guest.page.getByText(
        'Cash, a bank transfer, any app. If you paid Yash the $30, say so here. Yash confirms it arrived, and then it’s settled.'
      )
    ).toBeVisible();
    await button(guest.page, 'Yes, I’ve paid').click();
    await expect(guest.page.getByText('Someone said this was paid. Waiting for Yash to confirm it arrived.')).toBeVisible();

    // A word from the page, not a payment: the debt stands until Yash says it arrived.
    await openGroup(yash.page, 'NYC', { reload: true });
    await groupTab(yash.page, 'Settle up');
    await expect(yash.page.getByText('Someone on the group’s link says Om paid you $30', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(yash.page.getByText(/ · Like cash or a bank transfer$/)).toBeVisible();
    await button(yash.page, 'Got it').click();
    await expect(yash.page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeVisible({ timeout: 15_000 });
  });
});

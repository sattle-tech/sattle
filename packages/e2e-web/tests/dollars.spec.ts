/**
 * A group kept in dollars. Sattle moves none, so marking a debt settled is an
 * ordinary way to settle it: there is no UPI, and Lightning is only for
 * someone who uses bitcoin. The first screen takes dollars alone, with no UPI
 * step and nothing asked about getting paid; a dollar debt has Settle, whose
 * sheet offers Mark as settled; and so does the group's page, with Lightning
 * beside it when the person owed can be paid that way.
 */

import { accountPage, button, debtCard, groupTab, makeAccount, openGroup, sheet, tab } from '../src/actions';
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
    const { a, b, group, groupName } = await duo(api, device, {
      a: { currencies: ['USD'] },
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
    await expect(sheet(a.page).getByText('$40', { exact: true })).toBeVisible();
    await button(a.page, 'Mark as settled').click();
    await expect(a.page.getByText('Settled', { exact: true })).toBeVisible();
    await expect(a.page.getByText('$40 to Priya is settled.')).toBeVisible();
    await button(a.page, 'Done').click();
    await expect(a.page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible();

    const [settlement] = await b.api.settlements(group.id);
    expect(settlement).toMatchObject({ currency: 'USD', amount: 4_000, rail: 'manual', status: 'manually_confirmed' });
  });

  test('a debt is paid over Lightning by someone who uses bitcoin, at a dollar’s price', async ({ api, device }) => {
    // Neither device has chosen, so both use bitcoin.
    const { a, b, group, groupName } = await duo(api, device, {
      group: 'NYC',
      currency: 'USD',
      spends: [{ description: 'Dinner', amount: 8_000, paidBy: 'Priya' }],
    });
    await intoGroup(a, groupName, 'Settle up');
    await button(debtCard(a.page, 'You pay Priya'), 'Settle').click();
    await expect(button(a.page, 'Mark as settled')).toBeVisible();
    await expect(button(a.page, 'Pay by UPI')).toHaveCount(0);
    await expect(a.page.getByText(/^Pay Priya however you like/)).toHaveCount(0);
    await button(a.page, 'Pay with Lightning').click();
    // $40, at ₹90,00,000 a bitcoin and ₹93.60 a dollar.
    await expect(a.page.getByText('41,600 sats')).toBeVisible();
    await expect(a.page.getByText('1 BTC = $96,154', { exact: true })).toBeVisible();
    await expect(a.page.getByText('$40 to Priya is settled.')).toBeVisible({ timeout: 15_000 });
    const [settlement] = await b.api.settlements(group.id);
    expect(settlement).toMatchObject({ currency: 'USD', amount: 4_000, rail: 'invoice', status: 'confirmed' });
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

  test('the group’s page has Mark as paid beside Lightning, and marking settles it at once', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'NYC', me: 'Yash', debtor: 'Om', spent: 6_000, currency: 'USD' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(button(guest.page, 'Pay with Lightning')).toBeVisible();
    // Yash has given no UPI ID.
    await expect(button(guest.page, 'Pay by UPI')).toHaveCount(0);
    await button(guest.page, 'Mark as paid').click();
    await expect(guest.page.getByText('Paid Yash?', { exact: true })).toBeVisible();
    await expect(guest.page.getByText(/^Cash, a bank transfer, any app\. If you paid/)).toHaveCount(0);
    await button(guest.page, 'Yes, I’ve paid').click();
    await expect(guest.page.getByText('Om paid Yash $30. Yash can undo it if it didn’t arrive.')).toBeVisible();
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeVisible();

    // Settled for Yash too, with nothing for him to confirm.
    await openGroup(yash.page, 'NYC', { reload: true });
    await groupTab(yash.page, 'Settle up');
    await expect(yash.page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  test('the group’s page says how to pay someone who can’t be paid on it', async ({ person, device }) => {
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'NYC', people: ['Om'], currency: 'USD', spends: [{ description: 'Dinner', amount: 6_000, paidBy: 'Om' }] });
    const guest = await device();
    await openGroupPage(guest.page, await groupLinkToken(yash.api, group.id));
    await expect(guest.page.getByText('Pay Om however you like. Someone in the group marks it settled in the app.')).toBeVisible();
    await expect(button(guest.page, 'Pay with Lightning')).toHaveCount(0);
  });
});

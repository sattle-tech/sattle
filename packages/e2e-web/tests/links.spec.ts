/**
 * The group's one link: Add people, which hands it out, Manage where it
 * is replaced or turned off, the page it opens for someone with no app
 * (/g/<token>), paying from that page over Lightning and by UPI, marking a
 * debt there as paid another way, all of it or part, and joining
 * through it: straight in, with someone letting you in, and taking a name
 * back from a device you lost.
 */

import {
  accountPage,
  ancestor,
  back,
  button,
  clipboard,
  closePeople,
  confirm,
  currencyBox,
  debtCard,
  groupHeader,
  groupTab,
  inviteLink,
  memberRow,
  openGroup,
  openManage,
  openPeople,
  sayName,
  section,
  seeAll,
  skipTour,
  tab,
  tokenOf,
  waitingToJoin,
} from '../src/actions';
import { API_PORT, WEB_URL } from '../src/env';
import { expect, test } from '../src/fixtures';
import {
  JOIN_CODE,
  groupLinkToken,
  groupWhereGhostOwesMe,
  historySettled,
  openGroupPage,
  who,
} from '../src/links.helpers';

test.describe('Add people and the group link', () => {
  test('Add people shows the link, copies it, sends the message, and shows a QR code; Manage shows the same link', async ({ person }) => {
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await openGroup(yash.page, 'Goa trip', { reload: true });

    await openPeople(yash.page);
    await expect(yash.page.getByText('to Goa trip', { exact: true })).toBeVisible();
    await expect(yash.page.getByText('Anyone with the link can see the group, pay, and join. No app needed.')).toBeVisible();
    const url = (await yash.page.getByText(/\/g\/[A-Za-z0-9_-]+$/).textContent())!.trim();
    expect(url).toBe(`${WEB_URL}/g/${(await yash.api.groupLink(group.id))!.token}`);

    // Copy is the link alone, to paste anywhere.
    await yash.page.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(yash.page.getByText('Copied. Paste it into any chat.')).toBeVisible();
    expect(await clipboard(yash.page)).toBe(url);

    // More is the whole message, through the share sheet, or copied where there is none.
    await yash.page.getByRole('button', { name: 'More', exact: true }).click();
    const copied = await clipboard(yash.page);
    expect(copied).toContain('Here’s what we’ve split in "Goa trip"');
    expect(copied).toContain('pick your name');
    expect(copied).toContain(url);

    await expect(yash.page.locator('svg path[fill="#000000"]')).toHaveCount(0);
    await button(yash.page, 'Show QR code').click();
    await expect(yash.page.locator('svg path[fill="#000000"]').first()).toBeVisible();

    await closePeople(yash.page);

    // Opening it again hands out the same link, not a new one that kills the one in the chat.
    expect(await inviteLink(yash.page)).toBe(url);

    await openManage(yash.page);
    const link = section(yash.page, 'Group link');
    await expect(link.getByText(url)).toBeVisible();
    await button(link, 'Learn more').click();
    await expect(
      link.getByText(
        'Anyone holding this link can see the group’s spends and who owes what, and pay a debt, with no app. They can’t change anything. They can join the group, or ask to, as Joining below says.'
      )
    ).toBeVisible();
  });

  test('with approving joins on, the link says you let them in', async ({ person }) => {
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await yash.api.setApproveJoins(group.id, true);
    await openGroup(yash.page, 'Goa trip', { reload: true });
    await openPeople(yash.page);
    await expect(yash.page.getByText('Anyone with the link can see the group and pay. To join, someone here lets them in.')).toBeVisible();
    await yash.page.getByRole('button', { name: 'More', exact: true }).click();
    expect(await clipboard(yash.page)).toContain('I’ll let you in');
  });

  test('a share sheet closed without sending says so and keeps the link on screen', async ({ person }) => {
    const yash = await person('Yash', { shareSheet: 'dismissed' });
    await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await openGroup(yash.page, 'Goa trip', { reload: true });
    const url = await inviteLink(yash.page, { done: false });
    await yash.page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(yash.page.getByText('Not sent.', { exact: true })).toBeVisible();
    await expect(yash.page.getByText(url)).toBeVisible();
    expect(await clipboard(yash.page)).not.toContain(url);
  });

  test('a new link replaces the old one, which stops working', async ({ person, device }) => {
    const yash = await person('Yash');
    await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await openGroup(yash.page, 'Goa trip', { reload: true });
    const oldUrl = await inviteLink(yash.page);

    const guest = await device();
    await openGroupPage(guest.page, tokenOf(oldUrl));
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();

    await openManage(yash.page);
    const link = section(yash.page, 'Group link');
    await button(link, 'Make a new link').click();
    await expect(link.getByText('The old one stops working for everyone who has it.')).toBeVisible();
    await button(link, 'Yes, replace the link').click();
    await expect(link.getByText(oldUrl)).toBeHidden();
    const newUrl = (await link.getByText(/\/g\/[A-Za-z0-9_-]+$/).textContent())!.trim();
    expect(newUrl).not.toBe(oldUrl);

    await guest.page.reload();
    await expect(guest.page.getByText('This link is no longer valid.')).toBeVisible();
    await expect(guest.page.getByText('Try again')).toBeHidden();

    const other = await device();
    await openGroupPage(other.page, tokenOf(newUrl));
    await expect(other.page.getByText('Goa trip', { exact: true })).toBeVisible();
  });

  test('turning the link off kills it, and Add people makes a fresh one', async ({ person, device }) => {
    const yash = await person('Yash');
    await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await openGroup(yash.page, 'Goa trip', { reload: true });
    const oldUrl = await inviteLink(yash.page);

    await openManage(yash.page);
    const link = section(yash.page, 'Group link');
    await button(link, 'Turn off the link').click();
    await expect(
      link.getByText('Nobody can open the group with it or join, until someone shares the group again.')
    ).toBeVisible();
    await button(link, 'Yes, turn it off').click();
    await expect(link.getByText('No link yet. Add people, on the group screen, makes one.')).toBeVisible();

    const guest = await device();
    await guest.page.goto(`/g/${tokenOf(oldUrl)}`);
    await expect(guest.page.getByText('This link is no longer valid.')).toBeVisible();

    await back(yash.page);
    await expect(groupHeader(yash.page)).toBeVisible();
    const fresh = await inviteLink(yash.page);
    expect(fresh).not.toBe(oldUrl);
    await openGroupPage(guest.page, tokenOf(fresh));
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
  });
});

test.describe('The group page', () => {
  test('shows the spends, who owes whom, and how to join', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group, owed } = await groupWhereGhostOwesMe(yash, { name: 'Goa trip', me: 'Yash', debtor: 'Om', others: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);

    const guest = await device({ toured: false });
    await openGroupPage(guest.page, token);
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('1 spend · shared by link')).toBeVisible();

    await expect(guest.page.getByText('Who owes what')).toBeVisible();
    await expect(guest.page.getByText('Om owes Yash', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('₹300', { exact: true }).first()).toBeVisible();
    void owed;
    await expect(button(guest.page, 'Pay with Lightning')).toBeVisible();
    await expect(button(guest.page, 'Pay by UPI')).toBeHidden();

    await expect(guest.page.getByText('Spends', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Dinner', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Yash paid', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Yash ₹300 · Om ₹300')).toBeVisible();

    // The way in is at the top, beside the group's name, and nothing else on the page is about joining.
    const join = guest.page.locator(`a[href="/join/${token}"]`);
    await expect(join).toBeVisible();
    await expect(join).toContainText('Join group');
    await expect(guest.page.getByText('In this group?')).toHaveCount(0);
    // No note at the foot of the page about what the link can and can't do.
    await expect(guest.page.getByText(/^You’re seeing this group through its shared link/)).toHaveCount(0);
    // No tour on this page, and nothing of the app around it.
    await expect(guest.page.getByText('Skip', { exact: true })).toBeHidden();
    await expect(guest.page.getByText('Groups', { exact: true })).toBeHidden();
  });

  test('says when nothing has been added and nobody owes anything', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Flat 4B', people: ['Om'] });
    const token = await groupLinkToken(yash, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(guest.page.getByText('0 spends · shared by link')).toBeVisible();
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeVisible();
    await expect(guest.page.getByText('Nothing has been added yet.')).toBeVisible();
  });

  test('a debt owed to someone who never joined can’t be paid here', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({
      name: 'Goa trip',
      people: ['Om'],
      spends: [{ description: 'Villa', amount: 80_000, paidBy: 'Om' }],
    });
    const token = await groupLinkToken(yash, group.id);
    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(guest.page.getByText('Yash owes Om', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Om can’t be paid here yet. Settle with them directly.')).toBeVisible();
    await expect(button(guest.page, 'Pay with Lightning')).toBeHidden();
    await expect(button(guest.page, 'Pay by UPI')).toBeHidden();
    // Om has no account to undo a payment wrongly marked, so the page can't mark it paid either.
    await expect(button(guest.page, 'Mark as paid')).toBeHidden();
  });

  test('keeps itself current: a spend added in the app shows up without a reload', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group, idOf } = await yash.seedGroup({ name: 'Goa trip', people: ['Om'] });
    const token = await groupLinkToken(yash, group.id);
    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(guest.page.getByText('Nothing has been added yet.')).toBeVisible();

    await yash.addExpense({
      groupId: group.id,
      description: 'Cabs',
      amount: 45_000,
      paidByMemberId: idOf('Yash'),
      splitMode: 'equal',
      parts: [{ memberId: idOf('Yash') }, { memberId: idOf('Om') }],
    });
    await expect(guest.page.getByText('Cabs', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(guest.page.getByText('1 spend · shared by link')).toBeVisible();
    await expect(guest.page.getByText('Om owes Yash', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('₹225', { exact: true }).first()).toBeVisible();
  });
});

test.describe('Paying from the group page over Lightning', () => {
  test('goes back from the pay page to the group with the browser’s back button, without leaving the page', async ({ person, device }) => {
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await button(guest.page, 'Pay with Lightning').click();
    await button(guest.page, 'Continue').click();
    await expect(button(guest.page, 'Back to Goa trip')).toBeVisible();
    // The pay page is a step of its own in the browser's history, which going back takes off.
    const step = () => guest.page.evaluate(() => (history.state as { sattleDepth?: number } | null)?.sattleDepth ?? 0);
    await expect.poll(step).toBe(1);

    await guest.page.goBack();
    await expect(button(guest.page, 'Back to Goa trip')).toBeHidden();
    await expect(guest.page.getByText(/shared by link$/)).toBeVisible();
    await expect(guest.page).toHaveURL(new RegExp(`/g/${token}$`));
  });

  test('opens the pay page in place, pays, and comes back to a settled group', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await button(guest.page, 'Pay with Lightning').click();
    // It asks how much first, all of it to start with.
    await expect(guest.page.getByRole('radio', { name: 'All of it' })).toBeChecked();
    await expect(guest.page.getByText('₹300', { exact: true })).toHaveCount(2);
    await button(guest.page, 'Continue').click();

    await expect(guest.page.getByText('Om, you owe Yash')).toBeVisible();
    await expect(button(guest.page, 'Back to Goa trip')).toBeVisible();
    await expect(guest.page.getByText('No account needed.', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Getting a fresh invoice…')).toBeVisible();

    await expect(button(guest.page, 'Open your wallet')).toBeVisible({ timeout: 15_000 });
    await expect(guest.page.getByText('Works with any Lightning wallet.')).toBeVisible();
    await expect(guest.page.getByText(/Rate and invoice locked for 1:[0-5]\d/)).toBeVisible();
    await expect(button(guest.page, 'Copy invoice')).toBeVisible();
    await expect(guest.page.getByText('Demo rate. No real money moves')).toBeVisible();

    await expect(guest.page.getByText('Paid', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(guest.page.getByText('Yash has been paid. Nothing else to do — you can close this.')).toBeVisible();
    await expect(guest.page.getByText('Payment proof', { exact: true })).toBeVisible();

    await button(guest.page, 'Back to Goa trip').click();
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeVisible();

    // The group in the app agrees.
    await openGroup(yash.page, 'Goa trip', { reload: true });
    await expect(yash.page.getByText('All square', { exact: true })).toBeVisible({ timeout: 15_000 });
    const settlements = await yash.api.settlements(group.id);
    expect(settlements).toHaveLength(1);
    expect(settlements[0]).toMatchObject({ status: 'confirmed', rail: 'invoice', amount: 30_000 });
  });

  test('two quick taps start one payment, and other debts wait while one starts', async ({ api, device }) => {
    test.slow();
    const yash = api.as((await api.account('Yash')).token);
    // Two people owe Yash, so there are two cards with a button each.
    const { group, idOf } = await yash.seedGroup({
      name: 'Goa trip',
      people: ['Om', 'Priya'],
      spends: [{ description: 'Dinner', amount: 90_000, paidBy: 'Yash' }],
    });
    void idOf;
    const token = await groupLinkToken(yash, group.id);
    const guest = await device();
    await openGroupPage(guest.page, token);

    // Hold the request that starts the payment, so what the page does meanwhile can be seen.
    let hold: (() => void) | null = null;
    let held = false;
    await guest.page.route(
      (u) => /\/g\/[^/]+\/debts\/[^/]+\/pay-link$/.test(u.pathname),
      async (route) => {
        if (held) return route.continue();
        held = true;
        await new Promise<void>((r) => (hold = r));
        await route.continue();
      }
    );
    const buttons = button(guest.page, 'Pay with Lightning');
    await expect(buttons).toHaveCount(2);
    await buttons.first().click();
    const go = button(guest.page, 'Continue');
    await go.dblclick();
    // The one tapped is busy, its label gone for a spinner; the other debt's button is greyed out.
    await expect(go).toHaveCount(0);
    await expect(ancestor(buttons.last(), 1)).toHaveCSS('opacity', '0.4');
    await expect.poll(() => hold !== null).toBe(true);
    hold!();

    await expect(guest.page.getByText(/, you owe Yash$/)).toBeVisible();
    await expect(guest.page.getByText('Paid', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await yash.settlements(group.id)).length, { timeout: 10_000 }).toBe(1);
  });
});

test.describe('Joining through the link on a brand-new device', () => {
  test('Join goes straight to the join page, which lists the group, with the tour left for after', async ({
    api,
    device,
  }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya', 'Om'] });
    const token = await groupLinkToken(yash, group.id);

    const guest = await device({ toured: false });
    await openGroupPage(guest.page, token);
    await guest.page.locator(`a[href="/join/${token}"]`).click();
    await expect(guest.page).toHaveURL(`/join/${token}`);

    // Their own name first, and nothing else: who they are in the group comes after it.
    await expect(guest.page.getByText('Who are you?')).toHaveCount(0);
    await expect(ancestor(button(guest.page, 'Continue'), 1)).toHaveCSS('opacity', '0.4');
    await sayName(guest.page, 'Kabir Rao');
    await expect(guest.page.getByText('Split bills with friends. Only one of you needs the app.')).toBeVisible();
    await expect(guest.page.getByText('Split bills without the maths')).toHaveCount(0);
    await expect(guest.page.getByText('You’re joining', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Who are you?')).toBeVisible();
    await expect(who(guest.page, 'Priya')).toBeVisible();
    await expect(who(guest.page, 'Om')).toBeVisible();
    // Yash has joined, and is a choice like anyone: picking him joins as him on this device too.
    await expect(who(guest.page, 'Yash')).toBeVisible();
    await expect(guest.page.getByText('Joined', { exact: true })).toHaveCount(0);
    await expect(guest.page.getByText('I’m not on this list')).toBeVisible();
    await expect(guest.page.getByText('Pick who you are in this group.')).toBeVisible();
    await expect(
      guest.page.getByText(
        'You’re in as soon as you tap Join, and can see everything in the group and add to it. No email, phone or password: your account lives on this device. Save your sign-in key from Account to use it anywhere else.'
      )
    ).toBeVisible();
    // Nothing picked: there's nobody to join as yet, so there's no button.
    await expect(button(guest.page, 'Join')).toHaveCount(0);

    await who(guest.page, 'Yash').click();
    await expect(
      guest.page.getByText(
        'Yash has already joined on another device. You’ll be Yash here too, with the same balance, and both devices stay in.'
      )
    ).toBeVisible();
    await expect(button(guest.page, 'Join as Yash')).toBeVisible();

    await who(guest.page, 'Priya').click();
    await expect(guest.page.getByText('You’ll take over that name as it is, with the balance already on it.')).toBeVisible();
    await expect(button(guest.page, 'Join as Priya')).toBeVisible();

    await guest.page.getByText('I’m not on this list').click();
    // The name they gave is offered, and the group can have another for them.
    await expect(guest.page.getByPlaceholder('Your name')).toHaveValue('Kabir Rao');
    await expect(button(guest.page, 'Join as Kabir Rao')).toBeVisible();
    await expect(
      guest.page.getByText('You’ll be added to the group as a new member, with nothing owed either way.')
    ).toBeVisible();
    // With none, the button has none either, and does nothing.
    await guest.page.getByPlaceholder('Your name').fill('');
    const join = button(guest.page, 'Join');
    await expect(join).toBeVisible();
    await expect(ancestor(join, 1)).toHaveCSS('opacity', '0.4');
    await guest.page.getByPlaceholder('Your name').fill('Kabir');
    await expect(button(guest.page, 'Join as Kabir')).toBeVisible();

    // Back is to the name, to put it right.
    await back(guest.page);
    await expect(guest.page.getByPlaceholder('Your name')).toHaveValue('Kabir Rao');
    expect(await guest.page.evaluate(() => localStorage.getItem('sattle.token'))).toBeNull();
  });

  test('with a long list, Join stays on screen once a name is picked', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const people = ['Om', 'Saurabh', 'Digant', 'Shambhavi', 'Varun', 'Abhijay', 'Rishit', 'Dinesh', 'Priya', 'Kabir'];
    const { group } = await yash.seedGroup({ name: 'Jaipur', people });
    const token = await groupLinkToken(yash, group.id);
    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Om');
    // The list runs past the bottom of a phone's screen.
    await expect(who(guest.page, 'Kabir')).not.toBeInViewport();

    await who(guest.page, 'Om').click();
    await expect(button(guest.page, 'Join as Om')).toBeInViewport();
  });

  test('picking a name joins as that member, and the group sees them arrive', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Priya' });
    const token = await groupLinkToken(yash.api, group.id);
    await openGroup(yash.page, 'Goa trip', { reload: true });
    await groupTab(yash.page, 'Members');
    await expect(memberRow(yash.page, 'Priya').getByText('Hasn’t joined · pays from links')).toBeVisible();

    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Priya Sharma');
    await who(guest.page, 'Priya').click();
    await button(guest.page, 'Join as Priya').click();

    // In: the app opens on the groups list, with the group and the balance already on that name.
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('You owe', { exact: true })).toBeVisible();
    await expect(guest.page).toHaveURL('/');
    await openGroup(guest.page, 'Goa trip');
    await groupTab(guest.page, 'Members');
    await expect(guest.page.getByText('Priya (you)')).toBeVisible();
    await closePeople(guest.page);
    await tab(guest.page, 'Account');
    await expect(guest.page.getByText('Signed in on this device')).toBeVisible();
    // Their own name is as they gave it, whoever they are in the group.
    await expect(guest.page.getByText('Priya Sharma', { exact: true })).toBeVisible();

    await expect(memberRow(yash.page, 'Priya').getByText('Joined', { exact: true })).toBeVisible({ timeout: 15_000 });
    const members = await yash.api.members(group.id);
    expect(members.find((m) => m.displayName === 'Priya')).toMatchObject({ status: 'joined' });
  });

  test('adding yourself appends a new member', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);
    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Kabir');
    await guest.page.getByText('I’m not on this list').click();
    await button(guest.page, 'Join as Kabir').click();
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('3 people', { exact: true })).toBeVisible();
    const members = await yash.members(group.id);
    expect(members.map((m) => m.displayName)).toEqual(['Yash', 'Priya', 'Kabir']);
    expect(members[2]).toMatchObject({ status: 'joined' });
  });

  test('someone new starts on the group’s currency alone, and gets the tour once they’re in', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);
    const guest = await device({ toured: false });
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Kabir');
    // Nothing about currencies on the way in: the group's is theirs.
    await expect(guest.page.getByRole('checkbox')).toHaveCount(0);
    await guest.page.getByText('I’m not on this list').click();
    await button(guest.page, 'Join as Kabir').click();

    await skipTour(guest.page);
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    // A rupee group: rupees alone, so nothing of bitcoin or Nostr, and Account can change that.
    await tab(guest.page, 'Account');
    await expect(guest.page.getByText('Nostr', { exact: true })).toHaveCount(0);
    await expect(guest.page.getByText('Lightning wallet', { exact: true })).toHaveCount(0);
    await accountPage(guest.page, 'Currencies');
    await expect(currencyBox(guest.page, 'INR')).toBeChecked();
    await expect(currencyBox(guest.page, 'BTC')).not.toBeChecked();
  });

  test('a typed name that is already on the list, or already joined, is refused with the right words', async ({
    api,
    device,
  }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);
    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Kabir');
    await guest.page.getByText('I’m not on this list').click();
    const name = guest.page.getByPlaceholder('Your name');
    await name.fill('priya');
    await button(guest.page, 'Join as priya').click();
    await expect(guest.page.getByText('Priya is already in this group. Pick that name to join as them.')).toBeVisible();

    await name.fill('Yash');
    await button(guest.page, 'Join as Yash').click();
    await expect(
      guest.page.getByText(
        'Yash has already joined. If that’s you, pick Yash on the list. Otherwise give a name that tells you apart.'
      )
    ).toBeVisible();
    // Still here, still asking: the choice stays.
    await expect(guest.page.getByText('You’re joining', { exact: true })).toBeVisible();
    await expect(guest.page.getByText(/Join as Yash$/)).toBeVisible();
  });

  test('two guests picking the same name: both are in, as that one member', async ({ api, device }) => {
    test.slow();
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);
    const first = await device();
    const second = await device();
    await first.page.goto(`/join/${token}`);
    await sayName(first.page, 'Priya');
    await second.page.goto(`/join/${token}`);
    await sayName(second.page, 'Priya');
    await who(first.page, 'Priya').click();
    await who(second.page, 'Priya').click();
    await button(first.page, 'Join as Priya').click();
    await expect(first.page.getByText('Goa trip', { exact: true })).toBeVisible();

    // The page still reads Priya as nobody's, from before the first joined: joining anyway adds this device to her.
    await button(second.page, 'Join as Priya').click();
    // The join page already says Goa trip, so wait on the server, not on the screen.
    await expect
      .poll(async () => (await yash.memberNamed(group.id, 'Priya')).alsoHeldBy?.length ?? 0, { timeout: 15_000 })
      .toBe(1);
    const priyas = (await yash.members(group.id)).filter((m) => m.displayName === 'Priya');
    expect(priyas).toHaveLength(1);
    expect(priyas[0].claimedByUserId).toEqual(expect.any(String));
    expect(priyas[0].alsoHeldBy).toHaveLength(1);
  });

  test('a name the group turns down is put right with the same account, called what they said', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);
    const { page } = await device();
    await page.goto(`/join/${token}`);
    await sayName(page, 'Yash');
    await page.getByText('I’m not on this list').click();
    await button(page, 'Join as Yash').click();
    await expect(page.getByText(/^Yash has already joined\./)).toBeVisible();
    const key = () => page.evaluate(() => localStorage.getItem('sattle.token'));
    const made = await key();
    expect(made).toBeTruthy();

    await back(page);
    await sayName(page, 'Yash Rao');
    await who(page, 'Priya').click();
    await button(page, 'Join as Priya').click();
    await expect(page.getByText('2 people', { exact: true })).toBeVisible();
    expect(await key()).toBe(made);
    expect((await api.as(made).get<{ displayName: string }>('/me')).displayName).toBe('Yash Rao');
    expect((await yash.memberNamed(group.id, 'Priya')).claimedByUserId).toBeTruthy();
  });

  test('going back while Join is on its way makes no second account', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);
    const { page } = await device();
    let made = 0;
    let go = () => {};
    const told = new Promise<void>((done) => (go = done));
    await page.route(
      (url) => url.port === String(API_PORT) && url.pathname === '/accounts',
      async (route) => {
        if (route.request().method() === 'POST') made++;
        await told;
        await route.continue();
      }
    );
    await page.goto(`/join/${token}`);
    await sayName(page, 'Priya');
    await who(page, 'Priya').click();
    await button(page, 'Join as Priya').click();
    await expect.poll(() => made).toBe(1);
    await back(page);
    await page.waitForTimeout(300);
    await expect(page.getByText('Who are you?', { exact: true })).toBeVisible();
    go();
    await expect(page.getByText('2 people', { exact: true })).toBeVisible();
    expect(made).toBe(1);
    expect(await yash.memberNamed(group.id, 'Priya')).not.toHaveProperty('alsoHeldBy');
  });

  test('a dead link on the join page says so and offers a way on', async ({ device }) => {
    const guest = await device();
    await guest.page.goto('/join/no-such-link-at-all');
    await expect(guest.page.getByText('This link is no longer valid.')).toBeVisible();
    await expect(button(guest.page, 'Try again')).toBeHidden();
    await button(guest.page, 'Start without it').click();
    await expect(guest.page.getByText('What should we call you?')).toBeVisible();
    await expect(guest.page).toHaveURL('/');
    expect(await guest.page.evaluate(() => localStorage.getItem('sattle.token'))).toBeNull();
  });
});

test.describe('Joining with an account already on the device', () => {
  test('Join with a link takes the pasted link, or the whole message, or the token', async ({ person, api }) => {
    test.slow();
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);
    const url = `${WEB_URL}/g/${token}`;

    const priya = await person('Priya');
    await button(priya.page, 'Use a link').click();
    await expect(priya.page.getByText('Join a group')).toBeVisible();
    await expect(priya.page.getByText('Paste the group link you were sent.')).toBeVisible();
    const field = priya.page.getByPlaceholder('https://…/g/…');
    await expect(ancestor(button(priya.page, 'Continue'), 1)).toHaveCSS('opacity', '0.4');
    await field.fill('not a link');
    await button(priya.page, 'Continue').click();
    await expect(priya.page.getByText('That doesn’t look like a group link.')).toBeVisible();

    await field.fill(`Here’s what we’ve split in "Goa trip". See what you owe and pay it, no app needed: ${url}`);
    await button(priya.page, 'Continue').click();
    await expect(priya.page.getByText('You’re joining', { exact: true })).toBeVisible();
    await expect(priya.page.getByText('Goa trip', { exact: true })).toBeVisible();
    // The name they already go by is offered for adding themselves.
    await priya.page.getByText('I’m not on this list').click();
    await expect(priya.page.getByPlaceholder('Your name')).toHaveValue('Priya');

    // A link that leads nowhere offers the way back to pasting another.
    await priya.page.goto('/');
    await button(priya.page, 'Use a link').click();
    await priya.page.getByPlaceholder('https://…/g/…').fill(`${WEB_URL}/g/nothing-here-really`);
    await button(priya.page, 'Continue').click();
    await expect(priya.page.getByText('This link is no longer valid.')).toBeVisible();
    await button(priya.page, 'Use a different link').click();
    await expect(priya.page.getByText('Paste the group link you were sent.')).toBeVisible();
    await priya.page.getByPlaceholder('https://…/g/…').fill(token);
    await button(priya.page, 'Continue').click();
    await who(priya.page, 'Priya').click();
    await button(priya.page, 'Join as Priya').click();
    // In: straight into the group this time.
    await expect(groupHeader(priya.page)).toBeVisible();
    await expect(priya.page.getByText('Goa trip', { exact: true })).toBeVisible();
    expect((await yash.members(group.id)).find((m) => m.displayName === 'Priya')).toMatchObject({
      status: 'joined',
      claimedByUserId: priya.userId,
    });
  });

  test('a member opening the join link gets the group; an outsider gets the join screen with Back', async ({
    person,
    api,
  }) => {
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash.api, group.id);

    await yash.page.goto(`/join/${token}`);
    await expect(groupHeader(yash.page)).toBeVisible();
    await expect(yash.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(yash.page).toHaveURL('/');

    const om = await person('Om');
    await om.page.goto(`/join/${token}`);
    await expect(om.page.getByText('Join a group')).toBeVisible();
    await expect(om.page.getByText('You’re joining', { exact: true })).toBeVisible();
    await back(om.page);
    await expect(om.page.getByText('What are you splitting?')).toBeVisible();
    await expect(om.page).toHaveURL('/');
    void api;
  });
});

test.describe('A group that approves joins', () => {
  test('asking to join waits with a code both sides see, and Let in opens the group', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash.api, group.id);
    await openGroup(yash.page, 'Goa trip', { reload: true });
    await openManage(yash.page);
    await yash.page.getByRole('switch', { name: 'Approve who joins' }).click();
    await expect(yash.page.getByText('Someone here lets each person in, after checking a four-digit code.')).toBeVisible();
    await back(yash.page);

    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Priya');
    await expect(guest.page.getByText('You’re asking to join', { exact: true })).toBeVisible();
    await expect(
      guest.page.getByText(/^Someone in the group lets you in\. Then you can see everything in it and add to it\./)
    ).toBeVisible();
    await who(guest.page, 'Priya').click();
    await button(guest.page, 'Ask to join as Priya').click();

    await expect(guest.page.getByText('Asked to join')).toBeVisible();
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('as Priya')).toBeVisible();
    await expect(guest.page.getByText('Waiting', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Someone in Goa trip has to let you in. If they ask, tell them your code:')).toBeVisible();
    const askerCode = (await guest.page.getByText(JOIN_CODE).textContent())!;
    await expect(guest.page.getByText('Groups', { exact: true }).first()).toBeVisible();
    await expect(guest.page.getByText('What are you splitting?')).toBeHidden();

    await waitingToJoin(yash.page);
    await expect(yash.page.getByText('Someone wants to join as Priya')).toBeVisible();
    await expect(yash.page.getByText(`Check it’s them: their screen shows ${askerCode}`)).toBeVisible();
    await expect(yash.page.getByText('Only let in if it’s Priya. Ask which code they see.')).toBeVisible();

    await button(yash.page, 'Let Priya in').click();
    await expect(yash.page.getByText(/^Waiting to join/)).toBeHidden();
    await groupTab(yash.page, 'Members');
    await expect(memberRow(yash.page, 'Priya').getByText('Joined', { exact: true })).toBeVisible({ timeout: 15_000 });

    await expect(guest.page.getByText('Asked to join')).toBeHidden({ timeout: 15_000 });
    await expect(guest.page.getByText('2 people', { exact: true })).toBeVisible();
    await openGroup(guest.page, 'Goa trip');
    await groupTab(guest.page, 'Members');
    await expect(guest.page.getByText('Priya (you)')).toBeVisible();
  });

  test('someone new to the group asks too, and is turned down', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await yash.api.setApproveJoins(group.id, true);
    const token = await groupLinkToken(yash.api, group.id);
    await openGroup(yash.page, 'Goa trip', { reload: true });

    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Kabir');
    await guest.page.getByText('I’m not on this list').click();
    await button(guest.page, 'Ask to join as Kabir').click();
    await expect(guest.page.getByText('as Kabir')).toBeVisible();

    await waitingToJoin(yash.page);
    await expect(yash.page.getByText('Kabir wants to join', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(yash.page.getByText('Asked to join as a new person · just now', { exact: true })).toBeVisible();
    await expect(yash.page.getByText('They’ll see and add to Goa trip, starting at nothing owed.')).toBeVisible();
    await button(yash.page, 'Decline').click();
    await expect(yash.page.getByText(/^Waiting to join/)).toBeHidden();

    await expect(
      guest.page.getByText(
        'Nobody let you in as Kabir. If that is you, ask again from the group’s link, and tell someone in Goa trip your code.'
      )
    ).toBeVisible({ timeout: 15_000 });
    await expect(guest.page.getByText('Waiting', { exact: true })).toBeHidden();
    await button(guest.page, 'OK').click();
    await expect(guest.page.getByText('Asked to join')).toBeHidden();
    await expect(guest.page.getByText('What are you splitting?')).toBeVisible();
    expect(await yash.api.members(group.id)).toHaveLength(2);
  });

  test('a join page opened before approving was turned off joins at once, with no code', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await yash.api.setApproveJoins(group.id, true);
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Priya');
    await expect(guest.page.getByText('You’re asking to join', { exact: true })).toBeVisible();
    await yash.api.setApproveJoins(group.id, false);

    // The page still says asking; the tap finds the group lets people in now.
    await who(guest.page, 'Priya').click();
    await button(guest.page, 'Ask to join as Priya').click();
    await expect(guest.page.getByText('2 people', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Asked to join')).toBeHidden();
    expect((await yash.api.memberNamed(group.id, 'Priya')).claimedByUserId).toBeDefined();
    expect(await yash.api.pendingJoins(group.id)).toEqual([]);
  });

  test('a request can be taken back, and asking again replaces it', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya', 'Om'] });
    await yash.api.setApproveJoins(group.id, true);
    const token = await groupLinkToken(yash.api, group.id);
    await openGroup(yash.page, 'Goa trip', { reload: true });

    const guest = await device();
    await guest.page.goto(`/join/${token}`);
    await sayName(guest.page, 'Priya');
    await who(guest.page, 'Priya').click();
    await button(guest.page, 'Ask to join as Priya').click();
    await expect(guest.page.getByText('as Priya')).toBeVisible();
    await waitingToJoin(yash.page);
    await expect(yash.page.getByText('Someone wants to join as Priya')).toBeVisible({ timeout: 15_000 });

    await button(guest.page, 'Take back my request').click();
    await expect(guest.page.getByText('Asked to join')).toBeHidden();
    await expect(guest.page.getByText('What are you splitting?')).toBeVisible();
    await expect(yash.page.getByText(/^Waiting to join/)).toBeHidden({ timeout: 15_000 });

    // Picked the wrong name: picking the right one leaves one request, not two.
    await historySettled(guest.page);
    await guest.page.goto(`/join/${token}`);
    await who(guest.page, 'Priya').click();
    await button(guest.page, 'Ask to join as Priya').click();
    await expect(guest.page.getByText('as Priya')).toBeVisible();
    await historySettled(guest.page);
    await guest.page.goto(`/join/${token}`);
    await who(guest.page, 'Om').click();
    await button(guest.page, 'Ask to join as Om').click();
    await expect(guest.page.getByText('as Om')).toBeVisible();
    await expect(guest.page.getByText('as Priya')).toBeHidden();
    await expect.poll(() => yash.api.pendingJoins(group.id)).toHaveLength(1);
    await expect(yash.page.getByText('Someone wants to join as Om')).toBeVisible({ timeout: 15_000 });
    await expect(yash.page.getByText('Someone wants to join as Priya')).toBeHidden();
  });

  test('two people asking to be one name are told apart by their codes, and each gets their own answer', async ({
    person,
    device,
  }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await yash.api.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    await yash.api.setApproveJoins(group.id, true);
    const token = await groupLinkToken(yash.api, group.id);

    const first = await device();
    const second = await device();
    for (const guest of [first, second]) {
      await guest.page.goto(`/join/${token}`);
      await sayName(guest.page, 'Priya');
      await who(guest.page, 'Priya').click();
      await button(guest.page, 'Ask to join as Priya').click();
      await expect(guest.page.getByText('as Priya')).toBeVisible();
    }
    const firstCode = (await first.page.getByText(JOIN_CODE).textContent())!;
    const secondCode = (await second.page.getByText(JOIN_CODE).textContent())!;

    await openGroup(yash.page, 'Goa trip', { reload: true });
    await expect(yash.page.getByRole('button', { name: 'Add people, 2 waiting to join' })).toBeVisible();
    await waitingToJoin(yash.page);
    await expect(yash.page.getByText('Someone wants to join as Priya')).toHaveCount(2);
    await expect(yash.page.getByText('More than one person wants to be Priya. Ask Priya which code they see.')).toHaveCount(2);
    await expect(yash.page.getByText(`Check it’s them: their screen shows ${firstCode}`)).toBeVisible();
    await expect(yash.page.getByText(`Check it’s them: their screen shows ${secondCode}`)).toBeVisible();

    // Let the first one in, by their code. The other is still asking, now to be Priya on another device.
    await ancestor(yash.page.getByText(`Check it’s them: their screen shows ${firstCode}`), 1).getByText('Let Priya in', { exact: true }).click();
    await expect(yash.page.getByText('Someone says they’re Priya, on another device')).toBeVisible();
    await expect(
      yash.page.getByText('Only if you’ve checked with Priya: they’d be Priya too, alongside their other device. Ask which code they see.')
    ).toBeVisible();
    await expect(yash.page.getByText(`Check it’s them: their screen shows ${secondCode}`)).toBeVisible();
    await expect(first.page.getByText('Asked to join')).toBeHidden({ timeout: 15_000 });
    await expect(first.page.getByText('Goa trip', { exact: true })).toBeVisible();

    await button(yash.page, 'Decline').click();
    await expect(yash.page.getByText(/^Waiting to join/)).toBeHidden();
    await expect(second.page.getByText(/^Nobody let you in as Priya\./)).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('Joining from another device', () => {
  test('picking a joined name joins as them on this device too, and both stay in', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Priya' });
    const token = await groupLinkToken(yash.api, group.id);

    const phone = await device();
    await phone.page.goto(`/join/${token}`);
    await sayName(phone.page, 'Priya');
    await who(phone.page, 'Priya').click();
    await button(phone.page, 'Join as Priya').click();
    await expect(phone.page.getByText('Goa trip', { exact: true })).toBeVisible();

    const laptop = await device();
    await laptop.page.goto(`/join/${token}`);
    await sayName(laptop.page, 'Priya');
    await who(laptop.page, 'Priya').click();
    await expect(
      laptop.page.getByText(
        'Priya has already joined on another device. You’ll be Priya here too, with the same balance, and both devices stay in.'
      )
    ).toBeVisible();
    await button(laptop.page, 'Join as Priya').click();
    await expect(laptop.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(laptop.page.getByText('You owe', { exact: true })).toBeVisible();
    await openGroup(laptop.page, 'Goa trip');
    await groupTab(laptop.page, 'Members');
    await expect(laptop.page.getByText('Priya (you)')).toBeVisible();

    // The phone is still Priya too.
    await openGroup(phone.page, 'Goa trip', { reload: true });
    await groupTab(phone.page, 'Members');
    await expect(phone.page.getByText('Priya (you)')).toBeVisible();
    const priyas = (await yash.api.members(group.id)).filter((m) => m.displayName === 'Priya');
    expect(priyas).toHaveLength(1);
    expect(priyas[0].alsoHeldBy).toHaveLength(1);
  });

  test('in a group that approves joins, the device that is already that person can let the other in', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Priya' });
    const token = await groupLinkToken(yash.api, group.id);

    const phone = await device();
    await phone.page.goto(`/join/${token}`);
    await sayName(phone.page, 'Priya');
    await who(phone.page, 'Priya').click();
    await button(phone.page, 'Join as Priya').click();
    await openGroup(phone.page, 'Goa trip');
    await yash.api.setApproveJoins(group.id, true);

    const laptop = await device();
    await laptop.page.goto(`/join/${token}`);
    await sayName(laptop.page, 'Priya');
    await who(laptop.page, 'Priya').click();
    await button(laptop.page, 'Ask to join as Priya').click();
    await expect(laptop.page.getByText('as Priya')).toBeVisible();
    await expect(laptop.page.getByText('Someone in Goa trip has to let you in. If they ask, tell them your code:')).toBeVisible();
    const code = (await laptop.page.getByText(JOIN_CODE).textContent())!;

    await waitingToJoin(phone.page);
    await expect(phone.page.getByText('Someone says they’re you, on another device')).toBeVisible({ timeout: 15_000 });
    await expect(phone.page.getByText('Only if it’s you. They’d be you in Goa trip too, alongside this device.')).toBeVisible();
    await expect(phone.page.getByText(`Check it’s them: their screen shows ${code}`)).toBeVisible();
    await button(phone.page, 'Let Priya in').click();
    await expect(phone.page.getByText(/^Waiting to join/)).toBeHidden();

    await expect(laptop.page.getByText('Asked to join')).toBeHidden({ timeout: 15_000 });
    await openGroup(laptop.page, 'Goa trip');
    await groupTab(laptop.page, 'Members');
    await expect(laptop.page.getByText('Priya (you)')).toBeVisible();
    // Both devices are still in.
    expect((await yash.api.members(group.id)).find((m) => m.displayName === 'Priya')!.alsoHeldBy).toHaveLength(1);
  });
});

test.describe('Paying from the group page by UPI', () => {
  test('I’ve paid settles it at once, and the person owed can undo it from History', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    await yash.api.setUpiId('yash@okaxis');
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(button(guest.page, 'Pay by UPI')).toBeVisible();
    await expect(button(guest.page, 'Pay with Lightning')).toBeVisible();

    await button(guest.page, 'Pay by UPI').click();
    await expect(guest.page.getByText('Scan with any UPI app.')).toBeVisible();
    await expect(guest.page.getByText('Yash’s UPI ID')).toBeVisible();
    await expect(guest.page.getByText('yash@okaxis', { exact: true })).toBeVisible();
    await guest.page.getByRole('button', { name: 'Copy UPI ID' }).click();
    await expect(guest.page.getByText('Copied.', { exact: true })).toBeVisible();
    expect(await clipboard(guest.page)).toBe('yash@okaxis');
    await expect(button(guest.page, 'Open a UPI app on this phone')).toHaveCount(0);
    await expect(
      guest.page.getByText(
        'Copy the ID, open your UPI app, paste it and pay ₹300. Then come back and tap I’ve paid. That settles it, and Yash can undo it if it didn’t arrive.'
      )
    ).toBeVisible();

    // Tapping it again closes the panel; once more opens it.
    await button(guest.page, 'Pay by UPI').click();
    await expect(guest.page.getByText('Yash’s UPI ID')).toBeHidden();
    await button(guest.page, 'Pay by UPI').click();
    await expect(guest.page.getByText('Yash’s UPI ID')).toBeVisible();

    await button(guest.page, 'I’ve paid').click();
    await expect(guest.page.getByText('Marked as paid', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Om paid Yash ₹300. Yash can undo it if it didn’t arrive.')).toBeVisible();
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeVisible();
    await expect(button(guest.page, 'Pay by UPI')).toBeHidden();

    // Settled for Yash too, with nothing to confirm: it's in the history, said on the link.
    await openGroup(yash.page, 'Goa trip', { reload: true });
    await groupTab(yash.page, 'Settle up');
    await expect(yash.page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible({ timeout: 15_000 });
    await seeAll(yash.page);
    await expect(yash.page.getByText(/^Paid by UPI, said on a shared link · /)).toBeVisible();

    // It never arrived: Yash undoes it.
    await yash.page.getByText('Om paid Yash', { exact: true }).click();
    await button(yash.page, 'Undo payment').click();
    await expect(yash.page.getByText('Undo this?', { exact: true })).toBeVisible();
    await button(yash.page, 'Yes, undo it').click();
    await expect(yash.page.getByText('This was undone, so it no longer counts. What it paid is owed again.')).toBeVisible();
    await expect(button(yash.page, 'Undo payment')).toBeHidden();
    await button(yash.page, 'Close').click();
    // Both are kept: the payment where it was, marked undone, and the undoing above it.
    await expect(yash.page.getByText(/^Undone by Yash · /)).toBeVisible();
    await expect(yash.page.getByText(/^Paid by UPI, said on a shared link, since undone · /)).toBeVisible();

    // Om owes it again, and the page offers it again.
    await expect(button(guest.page, 'Pay by UPI')).toBeVisible({ timeout: 15_000 });
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeHidden();
  });

  test('turning UPI off for shared links takes the button off the page', async ({ person, device, api }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    await yash.api.setUpiId('yash@okaxis');
    const token = await groupLinkToken(yash.api, group.id);
    const ref = (await api.groupGuestView(token)).debts[0].ref;

    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(button(guest.page, 'Pay by UPI')).toBeVisible();
    expect((await api.raw('GET', `/g/${token}/debts/${ref}/upi`, undefined, { token: null })).status).toBe(200);

    // For all their groups, from Account.
    await accountPage(yash.page, 'UPI ID');
    const upi = yash.page;
    await button(upi, 'Turn off for shared links').click();
    await expect(upi.getByText('Off. Paying from a shared link can’t use UPI.')).toBeVisible();
    await expect(button(guest.page, 'Pay by UPI')).toBeHidden({ timeout: 15_000 });
    await expect(button(guest.page, 'Pay with Lightning')).toBeVisible();
    const refused = await api.raw<{ code: string }>('GET', `/g/${token}/debts/${ref}/upi`, undefined, { token: null });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('member_cannot_receive');

    // Back on, then off for this group alone, from Manage.
    await button(upi, 'Let shared links show it').click();
    await expect(button(guest.page, 'Pay by UPI')).toBeVisible({ timeout: 15_000 });
    await tab(yash.page, 'Groups');
    await openGroup(yash.page, 'Goa trip', { reload: true });
    await openManage(yash.page);
    const link = section(yash.page, 'Group link');
    await expect(link.getByText('On, as under Account for all your groups.')).toBeVisible();
    await button(link, 'Turn off for this group').click();
    await expect(link.getByText('Off, chosen for this group.')).toBeVisible();
    await expect(button(guest.page, 'Pay by UPI')).toBeHidden({ timeout: 15_000 });
    await button(link, 'Use my Account setting here').click();
    await expect(link.getByText('On, as under Account for all your groups.')).toBeVisible();
    await expect(button(guest.page, 'Pay by UPI')).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('Marking a debt as paid from the group page', () => {
  test('Mark as paid settles it at once, and everyone sees it settled', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    // Yash has no UPI ID: the only ways the page offers are Lightning, which the simulator takes, and this.
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await expect(button(guest.page, 'Pay by UPI')).toBeHidden();
    await button(guest.page, 'Mark as paid').click();
    await expect(guest.page.getByText('Paid Yash another way?')).toBeVisible();
    // The question and its buttons, with no explanation under it.
    await expect(guest.page.getByText(/^Cash, UPI to their number/)).toHaveCount(0);

    await button(guest.page, 'Yes, I’ve paid').click();
    await expect(guest.page.getByText('Marked as paid', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Om paid Yash ₹300. Yash can undo it if it didn’t arrive.')).toBeVisible();
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeVisible();
    await expect(button(guest.page, 'Mark as paid')).toBeHidden();

    await openGroup(yash.page, 'Goa trip', { reload: true });
    await groupTab(yash.page, 'Settle up');
    await expect(yash.page.getByText('Everyone’s square. Nothing to pay.', { exact: true })).toBeVisible({ timeout: 15_000 });
    await seeAll(yash.page);
    await expect(yash.page.getByText('Om settled with Yash', { exact: true })).toBeVisible();
    await expect(yash.page.getByText(/^Marked as settled on a shared link · /)).toBeVisible();
  });

  test('Cancel marks nothing, and once the person owed undoes it the page offers it again', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    await openGroupPage(guest.page, token);
    await button(guest.page, 'Mark as paid').click();
    await button(guest.page, 'Cancel').click();
    await expect(guest.page.getByText('Paid Yash another way?')).toBeHidden();
    expect(await yash.api.settlements(group.id)).toEqual([]);

    await button(guest.page, 'Mark as paid').click();
    await button(guest.page, 'Yes, I’ve paid').click();
    await expect(guest.page.getByText('All settled. Nobody owes anything.')).toBeVisible();
    const [made] = await yash.api.settlements(group.id);
    expect(made).toMatchObject({ rail: 'manual', status: 'manually_confirmed', note: 'Paid another way', viaLink: true });

    await yash.api.post(`/settlements/${made.id}/undo`);
    await expect(button(guest.page, 'Mark as paid')).toBeVisible({ timeout: 15_000 });
    await expect(button(guest.page, 'Pay with Lightning')).toBeVisible();
  });
});

test.describe('Paying part of a debt from the group page', () => {
  test('by UPI: the QR and the copy line are for the part, and a tab reloaded while away still asks about it', async ({
    person,
    device,
  }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    await yash.api.setUpiId('yash@okaxis');
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    const page = guest.page;
    await openGroupPage(page, token);
    await button(page, 'Pay by UPI').click();
    // All of it to start with: the panel is as it always was.
    await expect(page.getByRole('radio', { name: 'All of it' })).toBeChecked();
    await expect(page.getByText(/pay ₹300\. Then come back and tap I’ve paid\. That settles it, and Yash can undo/)).toBeVisible();

    await button(page, 'Part of it').click();
    const field = page.getByLabel('How much, in rupees');
    await expect(field).toBeFocused();
    await expect(page.getByText('Up to ₹300.')).toBeVisible();
    // Nothing to pay until there's an amount that can be.
    await expect(page.getByRole('button', { name: 'Copy UPI ID' })).toHaveCount(0);
    await field.fill('400');
    await expect(page.getByText('That’s more than the ₹300 owed.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy UPI ID' })).toHaveCount(0);
    await field.fill('100');
    await expect(page.getByText('The other ₹200 stays owed.')).toBeVisible();
    await expect(
      page.getByText(
        'Copy the ID, open your UPI app, paste it and pay ₹100. Then come back and tap I’ve paid. Yash can undo it if it didn’t arrive.'
      )
    ).toBeVisible();

    // Copying is leaving for the UPI app. The tab is reloaded while they're away.
    await page.getByRole('button', { name: 'Copy UPI ID' }).click();
    await page.reload();
    await expect(page.getByText('Did the payment go through?')).toBeVisible();
    await expect(
      page.getByText(
        'Your UPI app doesn’t tell this page what happened. If you paid Yash the ₹100, say so here. Yash can undo it if it didn’t arrive.'
      )
    ).toBeVisible();
    await button(page, 'Yes, I’ve paid').click();
    await expect(page.getByText('Marked as paid', { exact: true })).toBeVisible();
    await expect(page.getByText('Om paid Yash ₹100, and ₹200 is still owed. Yash can undo it if it didn’t arrive.')).toBeVisible();
    // The same debt, for what is left.
    await expect(page.getByText('Om owes Yash')).toBeVisible();
    await expect(page.getByText('₹200', { exact: true })).toBeVisible();

    const [made] = await yash.api.settlements(group.id);
    expect(made).toMatchObject({ rail: 'upi', status: 'manually_confirmed', amount: 10_000, viaLink: true });
  });

  test('marking part as paid leaves the rest, and the next Mark as paid starts on all of it again', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    const page = guest.page;
    await openGroupPage(page, token);
    await button(page, 'Mark as paid').click();
    await expect(page.getByText('Paid Yash another way?')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'All of it' })).toBeChecked();
    await button(page, 'Part of it').click();
    await page.getByLabel('How much, in rupees').fill('400');
    await expect(ancestor(button(page, 'Yes, I’ve paid'), 1)).toHaveCSS('opacity', '0.4');
    await page.getByLabel('How much, in rupees').fill('50.50');
    await expect(page.getByText('The other ₹249.50 stays owed.')).toBeVisible();
    await button(page, 'Yes, I’ve paid').click();
    await expect(page.getByText('Om paid Yash ₹50.50, and ₹249.50 is still owed. Yash can undo it if it didn’t arrive.')).toBeVisible();
    await expect(page.getByText('₹249.50', { exact: true })).toBeVisible();

    await button(page, 'Mark as paid').click();
    await expect(page.getByRole('radio', { name: 'All of it' })).toBeChecked();
    await expect(page.getByText('₹249.50', { exact: true })).toHaveCount(2);
    await button(page, 'Yes, I’ve paid').click();
    await expect(page.getByText('Om paid Yash ₹249.50. Yash can undo it if it didn’t arrive.')).toBeVisible();
    await expect(page.getByText('All settled. Nobody owes anything.')).toBeVisible();

    const amounts = (await yash.api.settlements(group.id)).map((x) => x.amount).sort((x, y) => x - y);
    expect(amounts).toEqual([5_050, 24_950]);
  });

  test('over Lightning: the pay page is for the part, and the rest is still owed after', async ({ person, device }) => {
    test.slow();
    const yash = await person('Yash');
    const { group } = await groupWhereGhostOwesMe(yash.api, { name: 'Goa trip', me: 'Yash', debtor: 'Om' });
    const token = await groupLinkToken(yash.api, group.id);

    const guest = await device();
    const page = guest.page;
    await openGroupPage(page, token);
    await button(page, 'Pay with Lightning').click();
    await button(page, 'Part of it').click();
    await expect(ancestor(button(page, 'Continue'), 1)).toHaveCSS('opacity', '0.4');
    await page.getByLabel('How much, in rupees').fill('100');
    await button(page, 'Continue').click();

    await expect(page.getByText('Om, you’re paying Yash')).toBeVisible();
    await expect(page.getByText('₹100', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Paid', { exact: true })).toBeVisible({ timeout: 15_000 });
    await button(page, 'Back to Goa trip').click();
    await expect(page.getByText('Om owes Yash')).toBeVisible();
    await expect(page.getByText('₹200', { exact: true })).toBeVisible();

    const [made] = await yash.api.settlements(group.id);
    expect(made).toMatchObject({ status: 'confirmed', rail: 'invoice', amount: 10_000 });
  });
});

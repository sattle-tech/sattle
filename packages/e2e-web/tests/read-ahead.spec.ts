/**
 * A screen reads ahead for the one it leads to, so that one opens on an
 * answer instead of a loading state (apps/mobile/src/data/reads.ts, and
 * Opening at once in the README).
 *
 * Each test here lets a screen read ahead, then holds the API's answers and
 * goes on to the next screen: what shows there, with the server silent, is
 * what was read ahead. The other half of each is that reading ahead only
 * gives a head start. The screen still asks as it opens, and what the server
 * says then is what stays: a link turned off, a UPI ID changed.
 */

import type { Page, Request, Route } from '@playwright/test';

import { button, debtCard, groupHeader, openGroup, tab } from '../src/actions';
import { API_PORT, WEB_URL } from '../src/env';
import { expect, test } from '../src/fixtures';
import { groupLinkToken, groupWhereGhostOwesMe, openGroupPage, who } from '../src/links.helpers';
import { duo, intoGroup } from '../src/settle.helpers';

const isApi = (url: URL) => url.hostname === '127.0.0.1' && url.port === String(API_PORT);

/**
 * Holds the API's answers to the requests `match` picks until the returned
 * function lets them go. Everything else goes through as usual.
 */
async function hold(page: Page, match: (url: URL, method: string) => boolean = () => true) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(
    (url) => isApi(url),
    async (route: Route) => {
      const req = route.request();
      if (!match(new URL(req.url()), req.method())) return route.continue();
      await gate;
      // A page left while held cancels it: nothing to answer then.
      await route.continue().catch(() => {});
    }
  );
  return release;
}

/** Every GET the page makes to the API from here on, by path. */
function watchGets(page: Page) {
  const asked: string[] = [];
  page.on('request', (req: Request) => {
    const url = new URL(req.url());
    if (isApi(url) && req.method() === 'GET') asked.push(url.pathname);
  });
  return asked;
}

/** The API has answered a GET for a path matching `path`. */
const answered = (page: Page, path: RegExp) =>
  page.waitForResponse((res) => {
    const url = new URL(res.url());
    return isApi(url) && res.request().method() === 'GET' && path.test(url.pathname);
  });

const JOIN_VIEW = /^\/join\/[^/]+$/;
const GROUP_LINK = /^\/groups\/[^/]+\/link$/;
const UPI_PAYEE = /^\/groups\/[^/]+\/members\/[^/]+\/upi$/;
const count = (asked: string[], path: RegExp) => asked.filter((p) => path.test(p)).length;

test.describe('joining, from the group’s page', () => {
  test('the join page opens on the list the group’s page read ahead, with the server silent', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya', 'Om'] });
    const token = await groupLinkToken(yash, group.id);

    const guest = await device();
    const ahead = answered(guest.page, JOIN_VIEW);
    await openGroupPage(guest.page, token);
    await ahead;

    // Join is a real link: the browser loads the app afresh. Nothing the server says gets
    // through from here, so the list on the join page is the one read on the page before.
    const release = await hold(guest.page);
    await guest.page.locator(`a[href="/join/${token}"]`).click();
    await expect(guest.page).toHaveURL(`/join/${token}`);
    await expect(guest.page.getByText('You’re joining', { exact: true })).toBeVisible();
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(who(guest.page, 'Priya')).toBeVisible();
    await expect(who(guest.page, 'Om')).toBeVisible();

    // And it's a list they can join from, once the server is there again.
    release();
    await who(guest.page, 'Priya').click();
    await button(guest.page, 'Join as Priya').click();
    await expect(guest.page.getByText('Goa trip', { exact: true })).toBeVisible();
    await expect(guest.page).toHaveURL('/');
    expect((await yash.members(group.id)).find((m) => m.displayName === 'Priya')).toMatchObject({ status: 'joined' });
  });

  test('what was read ahead gives way to what the server says: someone added since is on the list', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);

    const guest = await device();
    const ahead = answered(guest.page, JOIN_VIEW);
    await openGroupPage(guest.page, token);
    await ahead;
    await yash.addMember(group.id, 'Aman');

    await guest.page.locator(`a[href="/join/${token}"]`).click();
    await expect(who(guest.page, 'Priya')).toBeVisible();
    await expect(who(guest.page, 'Aman')).toBeVisible();
  });

  test('a link turned off after it was read ahead shows as that, not as the list', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);

    const guest = await device();
    const ahead = answered(guest.page, JOIN_VIEW);
    await openGroupPage(guest.page, token);
    await ahead;
    await yash.del(`/groups/${group.id}/link`);

    await guest.page.locator(`a[href="/join/${token}"]`).click();
    await expect(guest.page.getByText('This link is no longer valid.')).toBeVisible();
    await expect(who(guest.page, 'Priya')).toHaveCount(0);
    await expect(button(guest.page, 'Start without it')).toBeVisible();
  });

  test('the group’s page asks for the join list once, however long it stays open', async ({ api, device }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);

    const guest = await device();
    const asked = watchGets(guest.page);
    const ahead = answered(guest.page, JOIN_VIEW);
    await openGroupPage(guest.page, token);
    await ahead;
    // Long enough for the page to have refreshed itself twice (every 4 s).
    await guest.page.waitForTimeout(9_000);
    expect(count(asked, JOIN_VIEW)).toBe(1);
  });
});

test.describe('joining, with an account already on the device', () => {
  test('the join list is asked for alongside the check that they aren’t in the group, not after it', async ({ person, api }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);

    const om = await person('Om');
    // The check is held back. The list is asked for all the same, without waiting on it.
    const release = await hold(om.page, (url) => /^\/links\/[^/]+\/group$/.test(url.pathname));
    const list = answered(om.page, JOIN_VIEW);
    await om.page.goto(`/join/${token}`);
    await list;
    await expect(om.page.getByText('You’re joining', { exact: true })).toHaveCount(0);

    release();
    await expect(om.page.getByText('You’re joining', { exact: true })).toBeVisible();
    await expect(who(om.page, 'Priya')).toBeVisible();
  });

  test('once they’ve joined, the group opens whole, never on a loading screen', async ({ person, api }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await groupWhereGhostOwesMe(yash, { name: 'Goa trip', me: 'Yash', debtor: 'Priya' });
    const token = await groupLinkToken(yash, group.id);

    const priya = await person('Priya');
    await priya.page.goto(`/join/${token}`);
    await who(priya.page, 'Priya').click();
    // Watches for the group's loading screen from here until the group is up.
    await priya.page.evaluate(() => {
      const w = window as unknown as { sawLoading: boolean };
      w.sawLoading = false;
      new MutationObserver(() => {
        if (document.body.innerText.includes('Loading…')) w.sawLoading = true;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await button(priya.page, 'Join as Priya').click();

    await expect(groupHeader(priya.page)).toBeVisible();
    await expect(priya.page.getByText('Dinner', { exact: true })).toBeVisible();
    await expect(priya.page.getByText('You owe', { exact: false }).first()).toBeVisible();
    expect(await priya.page.evaluate(() => (window as unknown as { sawLoading: boolean }).sawLoading)).toBe(false);
  });

  test('a member who opens the link again after joining gets the group, not the list they were shown before', async ({ person, api }) => {
    const yash = api.as((await api.account('Yash')).token);
    const { group } = await yash.seedGroup({ name: 'Goa trip', people: ['Priya'] });
    const token = await groupLinkToken(yash, group.id);

    const priya = await person('Priya');
    await button(priya.page, 'Use a link').click();
    await priya.page.getByPlaceholder('https://…/g/…').fill(token);
    await button(priya.page, 'Continue').click();
    await who(priya.page, 'Priya').click();
    await button(priya.page, 'Join as Priya').click();
    await expect(groupHeader(priya.page)).toBeVisible();

    // The same link again, in the same run of the app: nothing kept from before says "not in it".
    await tab(priya.page, 'Groups');
    await button(priya.page, 'Join with a link').click();
    await priya.page.getByPlaceholder('https://…/g/…').fill(`${WEB_URL}/g/${token}`);
    await button(priya.page, 'Continue').click();
    await expect(groupHeader(priya.page)).toBeVisible();
    await expect(priya.page.getByText('You’re joining', { exact: true })).toHaveCount(0);
  });
});

test.describe('around a group', () => {
  test('Add people opens on the link the group’s screen read ahead, and its QR code', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        const { group } = await api.seedGroup({ name: 'Trip', people: ['Bob'] });
        await api.createGroupLink(group.id);
      },
    });
    const { page } = yash;
    const [group] = await yash.api.groups();
    const token = (await yash.api.groupLink(group.id))!.token;

    const ahead = answered(page, GROUP_LINK);
    await openGroup(page, 'Trip');
    await ahead;

    const release = await hold(page);
    await page.getByRole('button', { name: /^Add people/ }).click();
    await expect(page.getByText('Share the group link', { exact: true })).toBeVisible();
    await expect(page.getByText(`${WEB_URL}/g/${token}`, { exact: true })).toBeVisible();
    await page.getByText('Show QR code', { exact: true }).click();
    await expect(page.getByText('Hide QR code', { exact: true })).toBeVisible();
    release();
    // The sheet's own asking finds the same link, and leaves it as it is.
    await expect(page.getByText(`${WEB_URL}/g/${token}`, { exact: true })).toBeVisible();
  });

  test('reading ahead never makes a link: a group with none has none until Add people is opened', async ({ person }) => {
    const yash = await person('Yash', { seed: (api) => api.seedGroup({ name: 'Trip', people: ['Bob'] }).then(() => {}) });
    const { page } = yash;
    const [group] = await yash.api.groups();

    const ahead = answered(page, GROUP_LINK);
    await openGroup(page, 'Trip');
    await ahead;
    // Past everything the screen reads ahead.
    await page.waitForTimeout(2_500);
    expect(await yash.api.groupLink(group.id)).toBeNull();

    await page.getByRole('button', { name: /^Add people/ }).click();
    await expect(page.getByText(/\/g\/[A-Za-z0-9_-]+$/)).toBeVisible();
    expect(await yash.api.groupLink(group.id)).not.toBeNull();
  });

  test('a link someone else replaced is read again, and Add people opens on the new one', async ({ person, api }) => {
    test.slow();
    const yash = await person('Yash', {
      seed: async (seed) => {
        const { group } = await seed.seedGroup({ name: 'Trip', people: ['Bob'] });
        await seed.createGroupLink(group.id);
      },
    });
    const { page } = yash;
    const [group] = await yash.api.groups();
    const old = (await yash.api.groupLink(group.id))!.token;

    const first = answered(page, GROUP_LINK);
    await openGroup(page, 'Trip');
    await first;

    // Replaced from another device. The group's screen hears of it in its log, at its next sync,
    // and reads the link again.
    const again = answered(page, GROUP_LINK);
    const next = (await yash.api.createGroupLink(group.id)).token;
    expect(next).not.toBe(old);
    await again;

    const release = await hold(page);
    await page.getByRole('button', { name: /^Add people/ }).click();
    await expect(page.getByText(`${WEB_URL}/g/${next}`, { exact: true })).toBeVisible();
    await expect(page.getByText(`${WEB_URL}/g/${old}`, { exact: true })).toHaveCount(0);
    release();
    void api;
  });

  test('Manage opens with the group’s link already on it', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        const { group } = await api.seedGroup({ name: 'Trip', people: ['Bob'] });
        await api.createGroupLink(group.id);
      },
    });
    const { page } = yash;
    const [group] = await yash.api.groups();
    const token = (await yash.api.groupLink(group.id))!.token;

    const ahead = answered(page, GROUP_LINK);
    await openGroup(page, 'Trip');
    await ahead;

    const release = await hold(page);
    await groupHeader(page).click();
    await expect(page.getByText(`${WEB_URL}/g/${token}`, { exact: true })).toBeVisible();
    release();
  });

  test('the Account tab opens with how they’re paid already on its rows', async ({ person }) => {
    const yash = await person('Yash', { currencies: ['INR', 'BTC'] });
    const { page } = yash;
    await yash.api.setUpiId('yash@okhdfcbank');
    // The groups list reads these ahead a moment after it's up.
    const ahead = Promise.all([answered(page, /^\/me\/wallet$/), answered(page, /^\/me\/receive-address$/), answered(page, /^\/me\/upi$/)]);
    await page.reload();
    await ahead;

    const release = await hold(page);
    await tab(page, 'Account');
    await expect(page.getByText('yash@okhdfcbank', { exact: true })).toBeVisible();
    await expect(page.getByText('Connect', { exact: true })).toBeVisible();
    release();
  });
});

test.describe('paying by UPI, in a browser', () => {
  const spends = [{ description: 'Villa', amount: 60_000, paidBy: 'Priya' }];

  /** Yash owes Priya ₹300, and Priya can be paid by UPI. Yash uses rupees alone, so UPI is the way offered. */
  async function owing(api: Parameters<typeof duo>[0], device: Parameters<typeof duo>[1]) {
    const made = await duo(api, device, { spends, a: { currencies: ['INR'] } });
    await made.b.api.setUpiId('priya@okaxis');
    return made;
  }

  test('the sheet reads who to pay as it opens, and Pay by UPI tapped straight away asks nothing more', async ({ api, device }) => {
    const { a, groupName } = await owing(api, device);
    await intoGroup(a, groupName, 'Settle up');
    const asked = watchGets(a.page);

    const ahead = answered(a.page, UPI_PAYEE);
    await button(debtCard(a.page, 'You pay Priya'), 'Pay').click();
    await ahead;
    await button(a.page, 'Pay by UPI').click();
    await expect(a.page.getByText('Pay Priya by UPI')).toBeVisible();
    await expect(a.page.getByText('priya@okaxis', { exact: true })).toBeVisible();
    expect(count(asked, UPI_PAYEE)).toBe(1);
  });

  test('tapped before the read ahead is answered, it waits on that read and doesn’t ask twice', async ({ api, device }) => {
    const { a, groupName } = await owing(api, device);
    await intoGroup(a, groupName, 'Settle up');
    const asked = watchGets(a.page);

    const release = await hold(a.page, (url) => UPI_PAYEE.test(url.pathname));
    await button(debtCard(a.page, 'You pay Priya'), 'Pay').click();
    await expect(button(a.page, 'Pay by UPI')).toBeVisible();
    await expect.poll(() => count(asked, UPI_PAYEE)).toBe(1);
    await button(a.page, 'Pay by UPI').click();
    // Nothing to open on yet: it waits, as it did before anything was read ahead.
    await expect(a.page.getByText('Pay Priya by UPI')).toHaveCount(0);
    release();
    await expect(a.page.getByText('Pay Priya by UPI')).toBeVisible();
    await expect(a.page.getByText('priya@okaxis', { exact: true })).toBeVisible();
    expect(count(asked, UPI_PAYEE)).toBe(1);
  });

  test('a UPI ID changed after it was read ahead is never the one shown: a browser asks again', async ({ api, device }) => {
    const { a, b, groupName } = await owing(api, device);
    await intoGroup(a, groupName, 'Settle up');
    const asked = watchGets(a.page);

    const ahead = answered(a.page, UPI_PAYEE);
    await button(debtCard(a.page, 'You pay Priya'), 'Pay').click();
    await ahead;
    // Priya corrects her UPI ID while Yash is reading the sheet.
    await b.api.setUpiId('priya.new@okaxis');
    await a.page.waitForTimeout(2_200);

    await button(a.page, 'Pay by UPI').click();
    await expect(a.page.getByText('Pay Priya by UPI')).toBeVisible();
    await expect(a.page.getByText('priya.new@okaxis', { exact: true })).toBeVisible();
    await expect(a.page.getByText('priya@okaxis', { exact: true })).toHaveCount(0);
    expect(count(asked, UPI_PAYEE)).toBe(2);
  });

  test('a UPI ID taken away after it was read ahead: Pay by UPI says so, and opens nothing', async ({ api, device }) => {
    const { a, b, groupName } = await owing(api, device);
    await intoGroup(a, groupName, 'Settle up');

    const ahead = answered(a.page, UPI_PAYEE);
    await button(debtCard(a.page, 'You pay Priya'), 'Pay').click();
    await ahead;
    await b.api.del('/me/upi');
    await a.page.waitForTimeout(2_200);

    await button(a.page, 'Pay by UPI').click();
    await expect(a.page.getByText('Priya hasn’t added a UPI ID.')).toBeVisible();
    await expect(a.page.getByText('Pay Priya by UPI')).toHaveCount(0);
  });
});

/**
 * The admin site's messages, in the web app: a popup or a banner when the
 * app opens, once someone is in it, for the platforms, versions and times it
 * was given, as often as it was meant to show. And the link it sets for
 * Account's Donate row. Both go to everyone using the app, so this file runs
 * alone, after the rest (playwright.config.ts), one test at a time, and each
 * leaves neither behind.
 */

import type { Page } from '@playwright/test';

import { button, makeAccount, openGroup, tab } from '../src/actions';
import { coach, expectPointingAt, tip } from '../src/coach.helpers';
import { expect, test, tipsKept } from '../src/fixtures';
import { changeMessage, clearDonate, clearMessages, makeMessage, setDonate } from '../src/messages.helpers';

test.describe.configure({ mode: 'serial' });

test.afterEach(async ({ api }) => {
  await clearMessages(api);
  await clearDonate(api);
});

const popup = (page: Page) => page.getByRole('alert');

/** A popup nobody can close: an update that has to be made. */
const UPDATE = {
  title: 'Update Sattle',
  body: 'This version stops working on 1 January.',
  action: { label: 'Update', url: 'https://example.com/update' },
  dismissible: false,
  dismissLabel: undefined,
  frequency: 'every_open',
} as const;

/** Someone leaving the app and coming back to it: the page hidden, then in front again. */
async function awayAndBack(page: Page) {
  for (const state of ['hidden', 'visible']) {
    await page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  }
}

/** What this browser's app has kept of a message: how often it has shown it, whether its button was tapped. */
const kept = (page: Page, id: string) =>
  page.evaluate(
    (id) => (JSON.parse(localStorage.getItem('sattle.messages') ?? '{}') as { seen?: Record<string, { shows: number }> }).seen?.[id],
    id
  );

test.describe('a message from the admin site', () => {
  test('goes up as a popup when the app opens, Later closes it, and once is once', async ({ api, person }) => {
    await makeMessage(api);
    const { page } = await person('Yash');
    await expect(popup(page).getByText('Sattle has a new look')).toBeVisible();
    await expect(popup(page).getByText('Groups now show who changed what.')).toBeVisible();
    await expect(button(popup(page), 'See what’s new')).toBeVisible();
    await button(popup(page), 'Later').click();
    await expect(popup(page)).toHaveCount(0);

    await page.reload();
    await expect(page.getByText('What are you splitting?')).toBeVisible();
    await expect(popup(page)).toHaveCount(0);
  });

  test('can’t be closed when it says so: only its button, which opens its link and leaves it up', async ({ api, person }) => {
    await makeMessage(api, UPDATE);
    const { page, context } = await person('Yash');
    await expect(popup(page).getByText('Update Sattle')).toBeVisible();
    await expect(button(popup(page), 'Later')).toHaveCount(0);
    await expect(button(popup(page), 'Not now')).toHaveCount(0);
    // Not the backdrop, not Escape.
    await page.mouse.click(10, 10);
    await page.keyboard.press('Escape');
    await expect(popup(page).getByText('Update Sattle')).toBeVisible();

    const opened = context.waitForEvent('page');
    await button(popup(page), 'Update').click();
    expect((await opened).url()).toBe('https://example.com/update');
    await expect(popup(page).getByText('Update Sattle')).toBeVisible();

    // Every open: it's back after a reload.
    await page.reload();
    await expect(popup(page).getByText('Update Sattle')).toBeVisible();
  });

  test('comes down from a browser already showing it once it’s paused, though nobody there can close it', async ({ api, person }) => {
    const update = await makeMessage(api, UPDATE);
    const { page } = await person('Yash');
    await expect(popup(page).getByText('Update Sattle')).toBeVisible();

    await changeMessage(api, update, { live: false });
    // It asks whether it's still meant to be up each time the app comes back to the front.
    await awayAndBack(page);
    await expect(popup(page)).toHaveCount(0);
    // And what was under it is in reach again.
    await button(page, 'New group').click();
    await expect(page.getByText('New group', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('What are you splitting?')).toHaveCount(0);
  });

  test('changes on a browser already showing it when it’s changed, and still counts as shown once', async ({ api, person }) => {
    const update = await makeMessage(api, UPDATE);
    const { page } = await person('Yash');
    await expect(popup(page).getByText('Update Sattle')).toBeVisible();
    await expect(button(popup(page), 'Later')).toHaveCount(0);

    // Put right on the admin site: other words, and it can be closed after all.
    await changeMessage(api, update, { title: 'Update Sattle soon', dismissible: true, dismissLabel: 'Later' });
    await awayAndBack(page);
    await expect(popup(page).getByText('Update Sattle soon')).toBeVisible();
    await button(popup(page), 'Later').click();
    await expect(popup(page)).toHaveCount(0);
    expect((await kept(page, update.id))?.shows).toBe(1);
  });

  test('one with more to say than the screen holds scrolls, and its buttons stay in reach', async ({ api, person }) => {
    const body = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of a long notice about what changed.`).join('\n');
    await makeMessage(api, { title: 'A lot to say', body });
    const { page } = await person('Yash');
    // A small phone, or a big one with its text set large.
    await page.setViewportSize({ width: 360, height: 440 });
    await expect(popup(page).getByText('A lot to say')).toBeInViewport({ ratio: 1 });
    await expect(button(popup(page), 'See what’s new')).toBeInViewport({ ratio: 1 });
    await expect(button(popup(page), 'Later')).toBeInViewport({ ratio: 1 });
    // The card is no taller than the screen, and its words scroll inside it.
    const box = (await popup(page).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(440);
    const scrolls = await popup(page).evaluate((card) =>
      [...card.querySelectorAll('*')].some((el) => el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible')
    );
    expect(scrolls).toBe(true);
    await button(popup(page), 'Later').click();
    await expect(popup(page)).toHaveCount(0);
  });

  test('one whose image can’t be loaded goes without it, leaving no hole', async ({ api, person }) => {
    // The site lets no image in from another address (scripts/web.mjs), as the one in production doesn't.
    await makeMessage(api, { title: 'With a picture', imageUrl: 'https://example.com/picture.png' });
    const { page } = await person('Yash');
    const title = popup(page).getByText('With a picture');
    await expect(title).toBeVisible();
    await expect(popup(page).locator('img')).toHaveCount(0);
    // Nothing above the title but the card's own edge.
    const card = (await popup(page).boundingBox())!;
    const words = (await title.boundingBox())!;
    expect(words.y - card.y).toBeLessThan(40);
  });

  test('the browser’s Back closes one that can be closed, and not the screen under it', async ({ api, person }) => {
    await makeMessage(api);
    const { page } = await person('Yash');
    // A tap first: Chrome's Back passes over what a page did before anyone touched it (backNavigation.ts).
    await popup(page).getByText('Sattle has a new look').click();
    await expect.poll(() => page.evaluate(() => (history.state as { sattleDepth?: number } | null)?.sattleDepth ?? 0)).toBe(1);
    await page.goBack();
    await expect(popup(page)).toHaveCount(0);
    await expect(page.getByText('What are you splitting?')).toBeVisible();
  });

  test('a banner sits along the top, and its × closes it', async ({ api, person }) => {
    await makeMessage(api, {
      style: 'banner',
      title: 'Settle up by UPI',
      body: 'Add your UPI ID under Account.',
      action: undefined,
      frequency: 'every_open',
    });
    const { page } = await person('Yash');
    await expect(page.getByText('Settle up by UPI')).toBeVisible();
    await expect(page.getByText('What are you splitting?')).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText('Settle up by UPI')).toHaveCount(0);
  });

  test('isn’t shown on the welcome screen, only once someone is in the app', async ({ api, device }) => {
    await makeMessage(api, { title: 'Hello from Sattle' });
    await makeMessage(api, { name: 'Banner', style: 'banner', title: 'A banner too', action: undefined, frequency: 'every_open' });
    const { page } = await device({ toured: false });
    await page.goto('/');
    await expect(page.getByText('Hi there.')).toBeVisible();
    // Long enough for an ask at open to have come back, had there been one.
    await page.waitForTimeout(1500);
    await expect(popup(page)).toHaveCount(0);
    await expect(page.getByText('A banner too')).toHaveCount(0);

    await makeAccount(page, 'Riya', { currencies: ['INR'], toured: false });
    // Nor over the first-launch tour.
    await expect(page.getByText('Split bills without the maths')).toBeVisible();
    await expect(popup(page)).toHaveCount(0);
    await button(page, 'Skip').click();
    await expect(popup(page).getByText('Hello from Sattle')).toBeVisible();
    await expect(page.getByText('A banner too')).toBeVisible();
  });

  test('waits while the launch’s own question about getting paid is up', async ({ api, person }) => {
    await makeMessage(api, { title: 'After that' });
    const { page } = await person('Yash', { getPaidDone: false });
    const ask = page.getByText('How should people pay you?');
    await expect(ask).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(popup(page)).toHaveCount(0);
    await button(page, 'Skip').click();
    await expect(ask).toHaveCount(0);
    await expect(popup(page).getByText('After that')).toBeVisible();
  });

  test('doesn’t go up before that question, however long its answer takes, and counts as shown once', async ({ api, device }) => {
    const made = await makeMessage(api, { title: 'After that' });
    const { token } = await api.account('Yash');
    const { page } = await device({ token, getPaidDone: false });
    // Where someone is paid takes a while to come back; what the admin site has to say comes back at once.
    await page.route(
      (url) => /\/me\/(upi|wallet|receive-address)$/.test(url.pathname),
      async (route) => {
        await new Promise((slow) => setTimeout(slow, 1200));
        await route.continue().catch(() => {});
      }
    );
    // A popup on screen before the question is answered, for however short a moment.
    await page.addInitScript(() => {
      const seen = window as unknown as { answered?: boolean; early?: boolean };
      new MutationObserver(() => {
        if (!seen.answered && document.querySelector('[role="alert"]')) seen.early = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto('/');
    await expect(page.getByText('How should people pay you?')).toBeVisible();
    await page.evaluate(() => void ((window as unknown as { answered?: boolean }).answered = true));
    await button(page, 'Skip').click();
    await expect(popup(page).getByText('After that')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { early?: boolean }).early ?? false)).toBe(false);
    expect((await kept(page, made.id))?.shows).toBe(1);
  });

  test('has the screen to itself: the tip about the camera waits for it, and isn’t taken as seen', async ({ api, device }) => {
    await makeMessage(api);
    const { token } = await api.account('Yash');
    await api.as(token).seedGroup({ name: 'Trip', people: ['Bob'] });
    const { page } = await device({ token, scanner: { scans: [], tipped: false } });
    // What the admin site has to say is slow to come, and they're on the group by then.
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(
      (url) => url.pathname === '/messages',
      async (route) => {
        await answered;
        await route.continue().catch(() => {});
      }
    );
    await page.goto('/');
    await openGroup(page, 'Trip');
    const tip = page.locator('[data-coach="spotlight"]');
    await expect(tip).toBeVisible();

    answer();
    await expect(popup(page).getByText('Sattle has a new look')).toBeVisible();
    await expect(tip).toHaveCount(0);
    // One press closes one thing.
    await page.keyboard.press('Escape');
    await expect(popup(page)).toHaveCount(0);
    await expect(tip).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('sattle.tips') ?? '{}') as Record<string, boolean>)).not.toHaveProperty('scanCamera');
  });

  test('its button opens a page of the app, and one that can’t be closed goes with the tap', async ({ api, person }) => {
    await makeMessage(api, { title: 'Get paid by UPI', action: { label: 'Add your UPI ID', screen: 'upi' }, dismissible: false, frequency: 'until_tapped' });
    const { page, context } = await person('Yash');
    await button(popup(page), 'Add your UPI ID').click();
    await expect(popup(page)).toHaveCount(0);
    await expect(page.getByPlaceholder('name@okhdfcbank')).toBeVisible();
    // In the app itself, not in a new tab.
    expect(context.pages()).toHaveLength(1);
    // Back is to where that page is kept.
    await page.goBack();
    await expect(page.getByText('Signed in on this device')).toBeVisible();

    await page.reload();
    await expect(page.getByText('What are you splitting?')).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(popup(page)).toHaveCount(0);
  });

  test('a banner’s button does too, and the FAQ opens without Account having been there', async ({ api, person }) => {
    await makeMessage(api, { style: 'banner', title: 'Questions?', action: { label: 'Read the FAQ', screen: 'faq' } });
    const { page } = await person('Yash');
    await page.getByRole('link', { name: 'Read the FAQ' }).click();
    await expect(page.getByText('FAQ', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Questions?', { exact: true })).toHaveCount(0);
  });

  test('a screen that’s in a group asks which one, and goes straight there when there’s one', async ({ api, person }) => {
    await makeMessage(api, { title: 'See who changed what', action: { label: 'Open History', screen: 'history' }, frequency: 'every_open' });
    const { page, api: theirs } = await person('Yash', { seed: async (api) => void (await api.seedGroup({ name: 'Goa trip', people: ['Bob'] })) });
    await button(popup(page), 'Open History').click();
    await expect(page.getByText('History', { exact: true }).first()).toBeVisible();

    await theirs.seedGroup({ name: 'Flat 4B', people: ['Asha'] });
    await page.reload();
    await button(popup(page), 'Open History').click();
    const which = popup(page).filter({ hasText: 'Which group?' });
    await expect(which.getByRole('button')).toHaveText([/Flat 4B/, /Goa trip/, 'Not now']);
    await which.getByText('Goa trip', { exact: true }).click();
    await expect(page.getByText('History', { exact: true }).first()).toBeVisible();
  });

  test('with no groups yet, says it takes one', async ({ api, person }) => {
    await makeMessage(api, { title: 'See who changed what', action: { label: 'Open History', screen: 'history' } });
    const { page } = await person('Yash');
    await button(popup(page), 'Open History').click();
    await expect(popup(page)).toContainText('You need a group for this.');
    await button(popup(page), 'Not now').click();
    await expect(page.getByText('What are you splitting?')).toBeVisible();
  });

  test('asks before leaving what’s typed on the page it comes up over', async ({ api, person }) => {
    await makeMessage(api, { style: 'banner', title: 'Get paid by UPI', action: { label: 'Add your UPI ID', screen: 'upi' }, frequency: 'every_open' });
    const { page } = await person('Yash');
    const add = page.getByRole('link', { name: 'Add your UPI ID' });
    await expect(add).toBeVisible();
    await button(page, 'New group').click();
    await page.getByPlaceholder('Name your group').fill('Goa trip');
    await add.click();
    await expect(popup(page)).toContainText('Leave this page?');
    await button(popup(page), 'Stay here').click();
    await expect(page.getByPlaceholder('Name your group')).toHaveValue('Goa trip');
  });

  test('asks about a UPI ID half typed too, and a double tap on its button doesn’t answer for them', async ({ api, person }) => {
    await makeMessage(api, { style: 'banner', title: 'Questions?', action: { label: 'Read the FAQ', screen: 'faq' }, frequency: 'every_open' });
    const { page } = await person('Yash');
    const read = page.getByRole('link', { name: 'Read the FAQ' });
    await expect(read).toBeVisible();
    await tab(page, 'Account');
    await button(page, 'UPI ID').click();
    const field = page.getByPlaceholder('name@okhdfcbank');
    await field.fill('yash@ok');
    await read.click();
    // Straight after it, where Leave has come up: it's the same tap, as far as they know.
    const leave = (await button(popup(page), 'Leave').boundingBox())!;
    await page.mouse.click(leave.x + leave.width / 2, leave.y + leave.height / 2);
    await expect(popup(page)).toContainText('Leave this page?');
    await page.waitForTimeout(500);
    await expect(popup(page)).toContainText('Leave this page?');
    await button(popup(page), 'Leave').click();
    await expect(page.getByText('FAQ', { exact: true }).first()).toBeVisible();
    await expect(popup(page)).toHaveCount(0);
  });

  test('opens a page while a group is being made, and stays on it once that’s done', async ({ api, person }) => {
    await makeMessage(api, { style: 'banner', title: 'Get paid by UPI', action: { label: 'Add your UPI ID', screen: 'upi' }, frequency: 'every_open' });
    const { page, api: theirs } = await person('Yash');
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(
      (url) => url.pathname === '/groups',
      async (route) => {
        if (route.request().method() === 'POST') await held;
        await route.continue();
      }
    );
    await button(page, 'New group').click();
    await page.getByPlaceholder('Name your group').fill('Goa trip');
    await button(page, 'Create').click();
    await page.getByRole('link', { name: 'Add your UPI ID' }).click();
    const field = page.getByPlaceholder('name@okhdfcbank');
    await field.fill('yash@ok');
    answer();
    await expect.poll(async () => (await theirs.groups()).length).toBe(1);
    await page.waitForTimeout(500);
    await expect(field).toHaveValue('yash@ok');
  });

  test('Not now on which group lets the next message through, wherever they are', async ({ api, person }) => {
    await makeMessage(api, { style: 'banner', title: 'See who changed what', action: { label: 'Open History', screen: 'history' } });
    const { page } = await person('Yash', {
      seed: async (api) => {
        for (const name of ['Goa trip', 'Flat 4B']) await api.seedGroup({ name, people: ['Bob'] });
      },
    });
    await expect(page.getByRole('link', { name: 'Open History' })).toBeVisible();
    await tab(page, 'Account');
    await page.getByRole('link', { name: 'Open History' }).click();
    await button(popup(page).filter({ hasText: 'Which group?' }), 'Not now').click();
    await expect(popup(page)).toHaveCount(0);

    // Back after half an hour, still on Account.
    await makeMessage(api, UPDATE);
    await page.evaluate(() => {
      const now = Date.now.bind(Date);
      (window as unknown as { later: () => void }).later = () => (Date.now = () => now() + 31 * 60_000);
    });
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      (window as unknown as { later: () => void }).later();
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(popup(page).getByText('Update Sattle')).toBeVisible();
  });

  test('opens Contact us, and a group’s stats', async ({ api, person }) => {
    const contact = await makeMessage(api, { title: 'Say hello', action: { label: 'Contact us', screen: 'contact' } });
    const { page } = await person('Yash', {
      seed: async (api) =>
        void (await api.seedGroup({ name: 'Goa trip', people: ['Bob'], spends: [{ description: 'Cab', amount: 30_000, paidBy: 'Yash' }] })),
    });
    await button(popup(page), 'Contact us').click();
    await expect(page.getByText('contact@sattle.tech')).toBeVisible();

    await changeMessage(api, contact, { live: false });
    await makeMessage(api, { title: 'New: stats', action: { label: 'See yours', screen: 'stats' } });
    await page.goto('/');
    await button(popup(page), 'See yours').click();
    await expect(page.getByText('Spent together')).toBeVisible();
  });

  test('isn’t sent to an app without the screen its button opens: a browser scans no bill', async ({ api, person }) => {
    await makeMessage(api, { title: 'Scan a bill', action: { label: 'Try it', screen: 'scanBill' }, priority: 5 });
    await makeMessage(api, { title: 'For everyone' });
    const { page } = await person('Yash');
    await expect(popup(page).getByText('For everyone')).toBeVisible();
    await expect(page.getByText('Scan a bill', { exact: true })).toHaveCount(0);
  });

  test('isn’t sent where it isn’t meant to go: another platform, a version, paused, or not yet', async ({ api, person }) => {
    await makeMessage(api, { title: 'For phones', platforms: ['android', 'ios'] });
    // The web app under test says its version is "e2e", which is no version: a message naming versions passes it by.
    await makeMessage(api, { title: 'For old versions', versionBelow: '2.0.0' });
    await makeMessage(api, { title: 'Paused', live: false });
    await makeMessage(api, { title: 'Tomorrow', startsAt: new Date(Date.now() + 86_400_000).toISOString() });
    const { page } = await person('Yash');
    await expect(page.getByText('What are you splitting?')).toBeVisible();
    // Long enough for the ask at open to have come back.
    await page.waitForTimeout(1500);
    await expect(popup(page)).toHaveCount(0);
  });

  test('shows the highest priority one first, and the next at the next open', async ({ api, person }) => {
    await makeMessage(api, { title: 'Second', priority: 1 });
    await makeMessage(api, { title: 'First', priority: 5 });
    const { page } = await person('Yash');
    await expect(popup(page).getByText('First')).toBeVisible();
    await button(popup(page), 'Later').click();
    await page.reload();
    await expect(popup(page).getByText('Second')).toBeVisible();
  });
});

test.describe('Donate, in Account', () => {
  const GIVE = 'https://example.com/give';
  const donate = (page: Page) => page.getByRole('link', { name: 'Donate' });

  test('opens the link the admin site has set, in a tab of its own', async ({ api, person }) => {
    await setDonate(api, { url: GIVE, platforms: ['web'] });
    const { page } = await person('Yash');
    await page.context().route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'Thank you' }));
    await tab(page, 'Account');
    const [opened] = await Promise.all([page.waitForEvent('popup'), donate(page).click()]);
    await expect(opened).toHaveURL(GIVE);
    await expect(donate(page)).toBeVisible();
  });

  test('isn’t there with no link, or where it isn’t meant to show', async ({ api, person }) => {
    const { page } = await person('Yash');
    const asked = () => page.waitForResponse((r) => new URL(r.url()).pathname === '/messages');
    const reopen = async () => {
      await Promise.all([asked(), page.reload()]);
      await tab(page, 'Account');
      await expect(page.getByRole('link', { name: 'Privacy policy' })).toBeVisible();
    };
    await reopen();
    await expect(donate(page)).toHaveCount(0);

    await setDonate(api, { url: GIVE, platforms: ['android', 'ios'] });
    await reopen();
    await expect(donate(page)).toHaveCount(0);

    // Set, and then taken away: each at the next open.
    await setDonate(api, { url: GIVE, platforms: ['web'] });
    await reopen();
    await expect(donate(page)).toBeVisible();
    await setDonate(api, { url: '', platforms: ['web'] });
    await reopen();
    await expect(donate(page)).toHaveCount(0);
  });

  test('is still there offline, from the last open', async ({ api, person }) => {
    await setDonate(api, { url: GIVE, platforms: ['web'] });
    const { page } = await person('Yash');
    await tab(page, 'Account');
    await expect(donate(page)).toBeVisible();
    await page.route((url) => url.pathname === '/messages', (route) => route.abort());
    await page.reload();
    await tab(page, 'Account');
    await expect(donate(page)).toBeVisible();
  });

  /** The tour on Account, which goes down to it: the rest of it is in tips.spec.ts. */
  const tour = (page: Page) => page.getByRole('dialog', { name: 'Help and feedback', exact: true });

  test('is pointed out first, before Report a bug and Contact us, once, and never over a message', async ({ api, person }) => {
    await setDonate(api, { url: GIVE, platforms: ['web'] });
    const { page } = await person('Yash', { tips: ['splitTour'] });
    await expect.poll(() => page.evaluate(() => JSON.stringify({ ...localStorage }))).toContain(GIVE);
    // Opened again, with the link kept from before, and a message that's slow to come.
    await makeMessage(api);
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(
      (url) => url.pathname === '/messages',
      async (route) => {
        await answered;
        await route.continue().catch(() => {});
      }
    );
    await page.goto('/');
    await tab(page, 'Account');
    await expect(tour(page).getByText('1 of 3', { exact: true })).toBeVisible();
    await expect(tour(page).getByText('Enjoying Sattle?', { exact: true })).toBeVisible();
    await expect(coach(page, 'spotlight')).toBeVisible();
    await expectPointingAt(page, donate(page));

    answer();
    await expect(popup(page).getByText('Sattle has a new look')).toBeVisible();
    await expect(tour(page)).toHaveCount(0);
    // One press closes one thing, and it's where it was.
    await page.keyboard.press('Escape');
    await expect(popup(page)).toHaveCount(0);
    await expect(tour(page).getByText('1 of 3', { exact: true })).toBeVisible();
    for (const [step, row] of [['2 of 3', 'Report a bug'], ['3 of 3', 'Contact us']] as const) {
      await tip.next(page).click();
      await expect(tour(page).getByText(step, { exact: true })).toBeVisible();
      await expect(coach(page, 'spotlight')).toBeVisible();
      await expectPointingAt(page, button(page, row));
    }
    await tip.gotIt(page).click();
    await expect(tour(page)).toHaveCount(0);
    await tab(page, 'Groups');
    await tab(page, 'Account');
    await page.waitForTimeout(1000);
    await expect(tour(page)).toHaveCount(0);
  });

  test('is pointed out by itself when its link comes later, and opens from the spotlight', async ({ api, person }) => {
    await setDonate(api, { url: GIVE, platforms: ['web'] });
    const { page } = await person('Yash', { tips: ['contactUs', 'reportBug', 'splitTour'] });
    await page.context().route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'Thank you' }));
    await tab(page, 'Account');
    await expect(tour(page).getByRole('button')).toHaveText(['Got it']);
    await expect(coach(page, 'spotlight')).toBeVisible();
    const [opened] = await Promise.all([page.waitForEvent('popup'), donate(page).click()]);
    await expect(opened).toHaveURL(GIVE);
    await expect(tour(page)).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('sattle.tips'))).toBe(tipsKept('contactUs', 'donate', 'reportBug', 'splitTour'));
  });
});

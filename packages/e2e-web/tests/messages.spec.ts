/**
 * The admin site's messages, in the web app: a popup or a banner when the
 * app opens, once someone is in it, for the platforms, versions and times it
 * was given, as often as it was meant to show. A message goes to everyone
 * using the app, so this file runs alone, after the rest
 * (playwright.config.ts), one test at a time, and each leaves no message
 * behind.
 */

import { button, makeAccount } from '../src/actions';
import { expect, test } from '../src/fixtures';
import { clearMessages, makeMessage } from '../src/messages.helpers';

test.describe.configure({ mode: 'serial' });

test.afterEach(async ({ api }) => {
  await clearMessages(api);
});

const popup = (page: import('@playwright/test').Page) => page.getByRole('alert');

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
    await makeMessage(api, {
      title: 'Update Sattle',
      body: 'This version stops working on 1 January.',
      action: { label: 'Update', url: 'https://example.com/update' },
      dismissible: false,
      dismissLabel: undefined,
      frequency: 'every_open',
    });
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

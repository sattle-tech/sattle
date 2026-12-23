/**
 * A bill that another app shares with this one, a photo or a PDF of it: which
 * group it's for, and then its items, with no camera in between. The phone's
 * side is a stand-in (src/scanner.ts), as in scan.spec.ts.
 */

import type { Page } from '@playwright/test';

import { back, button, expenseForm, groupHeader, openGroup } from '../src/actions';
import { expect, test } from '../src/fixtures';
import { looks, offered, share, sharedIsTaken, startFromShare, taken, takePhoto } from '../src/scanner';

const LUNCH = `
Item               Qty      Amount
Masala Dosa          1       80.00
Filter Coffee        2       60.00
Total                       140.00
`;
const SUPPER = `
Item               Qty      Amount
Veg Thali            1      150.00
Total                       150.00
`;
/** What the camera would find, for telling the two apart. */
const scanner = { scans: [{ bill: SUPPER }] };

const item = (page: Page, n: number) => page.getByRole('textbox', { name: `Item ${n}`, exact: true });
const which = (page: Page) => page.getByRole('alert').filter({ hasText: 'Which group is the bill for?' });

test.describe('A bill shared from another app', () => {
  test('is read onto a new expense in the one group kept in rupees, with no camera', async ({ person }) => {
    const { page, api } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await share(page, { bill: LUNCH });
    await expect(item(page, 1)).toHaveValue('Masala Dosa');
    await expect(item(page, 2)).toHaveValue('2 × Filter Coffee');
    expect(await looks(page)).toBe(0);
    await button(page, 'Everyone had them').click();
    await page.getByRole('textbox', { name: 'What was it for?' }).fill('Lunch');
    await button(page, 'Save ₹140').click();
    await expect(groupHeader(page)).toBeVisible();
    const trip = (await api.groups()).find((g) => g.name === 'Goa trip')!;
    await expect.poll(async () => (await api.expenses(trip.id)).map((e) => e.amount)).toEqual([14_000]);
  });

  test('asks which group, and says it’s new and unstable before the first', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner: { ...scanner, noticed: false },
      seed: async (api) => {
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    // As an iPhone says it.
    await share(page, { bill: LUNCH }, 'iphone');
    await which(page).getByText('Flat 4B', { exact: true }).click();
    const notice = page.getByRole('alert');
    await expect(notice).toContainText('This is new and still unstable: it can miss an item or misread a price.');
    await expect(notice).toContainText('The file isn’t sent or kept.');
    await button(page, 'Continue').click();
    await expect(item(page, 1)).toHaveValue('Masala Dosa');
    expect(await looks(page)).toBe(0);
    await back(page);
    await expect(page.getByRole('heading', { name: 'Flat 4B', exact: true })).toBeVisible();
  });

  test('is each read once, one after another', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    // The first is still waiting for a group when the second comes.
    await share(page, { bill: LUNCH });
    await expect(which(page)).toBeVisible();
    await share(page, { bill: SUPPER });
    await which(page).getByText('Goa trip', { exact: true }).click();
    await expect(item(page, 1)).toHaveValue('Veg Thali');
    await back(page);
    await page.getByRole('button', { name: 'Close without saving', exact: true }).click();
    await expect(groupHeader(page)).toBeVisible();
    // Nothing more comes of it on the group, or by going to add another by hand.
    await button(page, 'Add expense').click();
    await expect(expenseForm.amount(page)).toHaveValue('');
    await page.waitForTimeout(300);
    await expect(page.getByRole('alert')).toHaveCount(0);

    await share(page, { bill: LUNCH });
    await which(page).getByText('Flat 4B', { exact: true }).click();
    await expect(item(page, 1)).toHaveValue('Masala Dosa');
  });

  test('goes on the expense that’s being typed, when it’s in that group', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await openGroup(page, 'Goa trip');
    await button(page, 'Add expense').click();
    await expenseForm.description(page).fill('Lunch by the beach');
    await share(page, { bill: LUNCH });
    await which(page).getByText('Goa trip', { exact: true }).click();
    await expect(item(page, 1)).toHaveValue('Masala Dosa');
    await button(page, 'Everyone had them').click();
    // Back on the form, with what was typed and what the bill came to, and it isn't read again.
    await back(page);
    await expect(expenseForm.description(page)).toHaveValue('Lunch by the beach');
    await expect(expenseForm.amount(page)).toHaveValue('140');
    await button(page, 'Split by item').click();
    await page.waitForTimeout(300);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(item(page, 1)).toHaveValue('Masala Dosa');

    // A second one: in place of what's there, or after it.
    await share(page, { bill: SUPPER });
    await which(page).getByText('Goa trip', { exact: true }).click();
    await button(page, 'Add to them').click();
    await expect(item(page, 3)).toHaveValue('Veg Thali');
    await expect(item(page, 1)).toHaveValue('Masala Dosa');
  });

  test('starts the app on it', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await startFromShare(page, { bill: LUNCH });
    await expect(item(page, 1)).toHaveValue('Masala Dosa');
  });

  test('with no bill in it says so, and has the camera to try next', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await share(page, { bill: 'Sunset at the beach' });
    await expect(page.getByText('Couldn’t find a bill in that')).toBeVisible();
    // One that couldn't be read is no different, and nor is one that isn't there any more.
    await share(page, { code: 'ERR_SCAN_FAILED' });
    await sharedIsTaken(page);
    await expect(page.getByText('Couldn’t find a bill in that')).toBeVisible();
    // One that won't open says so: a bank's statement has a password on it.
    await share(page, { code: 'ERR_BILL_FILE' });
    await expect(page.getByText('Couldn’t open that file', { exact: true })).toBeVisible();
    await expect(page.getByText('It may be damaged, or have a password. You can scan the bill itself instead.')).toBeVisible();
    await button(page, 'Scan the bill').click();
    await takePhoto(page);
    await expect(item(page, 1)).toHaveValue('Veg Thali');
    expect(await taken(page)).toEqual(['camera']);
  });

  test('has its total to use when that’s all there was, or the camera', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await share(page, { bill: 'LAKESIDE FUELS\nTOTAL            1000.00' });
    await expect(page.getByText('Only the total could be read')).toBeVisible();
    await expect(button(page, 'Scan the bill')).toBeVisible();
    await button(page, 'Use the total').click();
    await expect(expenseForm.amount(page)).toHaveValue('1000');
  });

  test('needs a group in rupees, and the app isn’t on the phone’s list until there’s one', async ({ person }) => {
    const { page, api } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
      },
    });
    await expect.poll(() => offered(page)).toBe(false);
    // An iPhone's list is fixed, so it can come all the same.
    await share(page, { bill: LUNCH }, 'iphone');
    await expect(page.getByText('Bills can be read in a group kept in rupees.')).toBeVisible();
    await page.keyboard.press('Escape');
    await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
    await page.reload();
    await expect.poll(() => offered(page)).toBe(true);
  });

  test('on something that can’t read one, says that', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await share(page, { bill: LUNCH }, 'iphone');
    await expect(page.getByText('This phone can’t scan bills')).toBeVisible();
  });
});

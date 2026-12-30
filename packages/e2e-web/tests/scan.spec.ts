/**
 * Scanning a bill, on a phone that can: the camera on the group's screen, the
 * tip that points at it once, the notice before the first scan, the camera's own screen, what's read onto Split
 * by item, and who had what. The scanner is a stand-in (src/scanner.ts) that hands back the words on
 * a bill as a phone's reader does, so reading them is the app's own.
 *
 * The businesses are made up, and so are their numbers.
 */

import type { Page } from '@playwright/test';

import {
  accountPage,
  back,
  button,
  createGroup,
  expectDisabled,
  expenseForm,
  goToGroup,
  groupHeader,
  groupTab,
  joinAs,
  makeAccount,
  openGroup,
  skipTour,
} from '../src/actions';
import { TIPS_SEEN, expect, test, type DeviceOptions, type Person } from '../src/fixtures';
import { fetched, looks, pictureRead, share, showCode, taken, takePhoto } from '../src/scanner';
import { startFromWidget } from '../src/widgets';

/** ₹1,000 of food and drink, and 5% on it. */
const DINNER = `
            THE COPPER LADLE
         12, Mill Road, Bengaluru 560001
          GSTIN: 29ABCDE1234F1Z5
Bill No: 1042             Date: 12/10/2026
Item               Qty    Rate      Amount
Masala Dosa          2   80.00      160.00
Paneer Butter        1  240.00      240.00
Masala
Pint                 4  150.00      600.00
Sub Total                          1000.00
CGST @ 2.5%                          25.00
SGST @ 2.5%                          25.00
Grand Total                        1050.00
         Thank You! Visit Again
`;

/** The same, with a row the reader missed. */
const MISSING_A_ROW = DINNER.replace(/\nPaneer Butter .*\nMasala/, '');

const CARD_SLIP = `
          LAKESIDE FUELS
     Station Road, Bengaluru
  Date: 12/10/2026   Time: 08:15
  TOTAL                 1000.00
`;

const LUNCH = `
            MILL ROAD MESS
Item               Qty      Amount
Veg Thali            1     1000.00
GST @ 5%                     50.00
Total                      1050.00
`;
const BAR = `
            NIGHT OWL BAR
Item               Qty      Amount
Whisky               1     2000.00
VAT @ 20%                   400.00
Total                      2400.00
`;

type Group = { name?: string; people?: string[]; currency?: string };

/** Someone whose phone can scan, on the screen of a group of theirs. */
async function scanning(
  person: (name: string, opts?: DeviceOptions & { seed?: (api: Person['api']) => Promise<void> }) => Promise<Person>,
  scanner: NonNullable<DeviceOptions['scanner']>,
  { name = 'Trip', people = ['Bob', 'Carl'], currency }: Group = {}
) {
  const yash = await person('Yash', {
    scanner,
    seed: async (api) => {
      await api.seedGroup({ name, people, currency });
    },
  });
  await openGroup(yash.page, name);
  return yash;
}

/** From the group: a new expense, then Split by item. */
async function openByItem(page: Page, typed: { description?: string; amount?: string } = {}) {
  await button(page, 'Add expense').click();
  if (typed.description) await expenseForm.description(page).fill(typed.description);
  if (typed.amount) await expenseForm.amount(page).fill(typed.amount);
  await button(page, 'Split by item').click();
  await expect(itemPage(page)).toBeVisible();
}

const camera = (page: Page) => page.getByRole('button', { name: 'Scan bill', exact: true });
/** The camera, and one picture with it. */
async function scan(page: Page) {
  await camera(page).click();
  await takePhoto(page);
}
/** The button on the camera's screen that takes one. */
const shutter = (page: Page) => page.getByRole('button', { name: 'Take photo', exact: true });
const close = (page: Page) => page.getByRole('button', { name: 'Close', exact: true });
const item = (page: Page, n: number) => page.getByRole('textbox', { name: `Item ${n}`, exact: true });
const price = (page: Page, of: string) => page.getByRole('textbox', { name: `Price of ${of}`, exact: true });
const had = (page: Page, who: string, what: string) => page.getByRole('checkbox', { name: `${who} had ${what}`, exact: true });
const itemPage = (page: Page) => page.getByRole('heading', { name: 'Split by item' });
/** What each expense in their one group came to, on the server. */
async function saved({ api }: Person) {
  const [group] = await api.groups();
  await expect.poll(async () => (await api.expenses(group!.id)).length).toBe(1);
  const [expense] = await api.expenses(group!.id);
  const names = new Map((await api.members(group!.id)).map((m) => [m.id, m.displayName]));
  return {
    description: expense!.description,
    amount: expense!.amount,
    parts: Object.fromEntries(expense!.parts.map((p) => [names.get(p.memberId), p.amount])),
  };
}

test.describe('The camera', () => {
  test('is beside Add people on the group, and on Split by item to go again', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    const [scan, people] = await Promise.all([camera(page).boundingBox(), page.getByRole('button', { name: 'Add people', exact: true }).boundingBox()]);
    // The same size as the one it's beside, and just before it.
    expect(scan).toMatchObject({ y: people!.y, width: people!.width, height: people!.height });
    expect(people!.x - (scan!.x + scan!.width)).toBeCloseTo(8, 0);
    await button(page, 'Add expense').click();
    await expect(expenseForm.description(page)).toBeVisible();
    await expect(camera(page)).toHaveCount(0);
    await button(page, 'Split by item').click();
    await expect(camera(page)).toBeVisible();
  });

  test('isn’t there where a bill can’t be scanned', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Trip', people: ['Bob'] });
      },
    });
    await openGroup(page, 'Trip');
    await expect(camera(page)).toHaveCount(0);
    await openByItem(page);
    await expect(camera(page)).toHaveCount(0);
  });

  for (const currency of ['USD', 'BTC'] as const) {
    test(`isn’t there in a group kept in ${currency}`, async ({ person }) => {
      const { page } = await scanning(person, { scans: [{ bill: DINNER }] }, { currency });
      await expect(camera(page)).toHaveCount(0);
      await openByItem(page);
      await expect(camera(page)).toHaveCount(0);
    });
  }

  test('is there to change an expense of theirs, and not one that’s someone else’s', async ({ person }) => {
    const yash = await person('Yash', { scanner: { scans: [{ bill: DINNER }] } });
    const bob = await person('Bob');
    const { group, idOf } = await yash.api.seedGroup({ name: 'Trip', people: ['Bob'], spends: [{ description: 'Taxi', amount: 50_000, paidBy: 'Yash' }] });
    await joinAs(yash, group.id, bob, 'Bob');
    await bob.api.addExpense({
      groupId: group.id,
      description: 'Dinner',
      amount: 30_000,
      paidByMemberId: idOf('Bob'),
      splitMode: 'equal',
      parts: [{ memberId: idOf('Yash') }, { memberId: idOf('Bob') }],
    });
    await goToGroup(yash.page, 'Trip');
    await groupTab(yash.page, 'Expenses');
    await yash.page.getByText('Dinner', { exact: true }).click();
    await expect(yash.page.getByText('Only Bob can change this, because they paid it.')).toBeVisible();
    await expect(button(yash.page, 'Split by item')).toHaveCount(0);
    await expect(camera(yash.page)).toHaveCount(0);
    await back(yash.page);
    await yash.page.getByText('Taxi', { exact: true }).click();
    await button(yash.page, 'Split by item').click();
    await scan(yash.page);
    await expect(item(yash.page, 1)).toHaveValue('2 × Masala Dosa');
    // It had a name already.
    await expect(yash.page.getByText('Taxi · tap who had what', { exact: true })).toBeVisible();
  });
});

/** The tip about the camera, by what a screen reader calls it, and the ring it draws around it. */
const tip = (page: Page) => page.getByRole('dialog', { name: 'Scan a bill', exact: true });
const spotlight = (page: Page) => page.locator('[data-coach="spotlight"]');
/** What the device keeps of the tips it has seen. */
const kept = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('sattle.tips') ?? '{}') as Record<string, boolean>);

test.describe('The tip about the camera', () => {
  const unseen = { scans: [{ bill: DINNER }], noticed: false, tipped: false };

  test('comes up once for someone who’s had Sattle since before it could scan', async ({ person }) => {
    const { page } = await scanning(person, unseen);
    // All that was kept from before: they've been shown the rest.
    expect(await kept(page)).toEqual(JSON.parse(TIPS_SEEN));
    await expect(tip(page).getByText('Add an expense by scanning the bill', { exact: true })).toBeVisible();
    // It's one thing, so there's one way on from it.
    await expect(tip(page).getByRole('button')).toHaveText(['Got it']);
    // Around the camera, and not what's beside it.
    await expect(spotlight(page)).toBeVisible();
    const [ring, icon] = [(await spotlight(page).boundingBox())!, (await camera(page).boundingBox())!];
    expect(ring.x + ring.width / 2).toBeCloseTo(icon.x + icon.width / 2, 0);
    expect(ring.y + ring.height / 2).toBeCloseTo(icon.y + icon.height / 2, 0);
    expect(ring.width).toBeLessThan(icon.width + 16);

    await tip(page).getByRole('button', { name: 'Got it' }).click();
    await expect(tip(page)).toHaveCount(0);
    await expect(groupHeader(page)).toBeVisible();
    expect(await kept(page)).toEqual({ ...JSON.parse(TIPS_SEEN), scanCamera: true });

    // Not on the way back to the group, nor the next time the app's opened.
    await back(page);
    await openGroup(page, 'Trip');
    await page.waitForTimeout(1000);
    await expect(tip(page)).toHaveCount(0);
    await page.reload();
    await openGroup(page, 'Trip');
    await page.waitForTimeout(1000);
    await expect(tip(page)).toHaveCount(0);
  });

  test('has the camera itself in its spotlight: a tap there is a scan', async ({ person }) => {
    const { page } = await scanning(person, unseen);
    await expect(spotlight(page)).toBeVisible();
    await camera(page).click();
    await expect(tip(page)).toHaveCount(0);
    await button(page, 'Continue').click();
    await takePhoto(page);
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    expect(await kept(page)).toMatchObject({ scanCamera: true, scanBill: true });
    await back(page);
    await back(page);
    await expect(groupHeader(page)).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(tip(page)).toHaveCount(0);
  });

  test('is closed by the back button and by Escape, with the group still there', async ({ person }) => {
    for (const leave of [(page: Page) => page.goBack(), (page: Page) => page.keyboard.press('Escape')]) {
      const { page } = await scanning(person, unseen);
      await expect(spotlight(page)).toBeVisible();
      await leave(page);
      await expect(tip(page)).toHaveCount(0);
      await expect(groupHeader(page)).toBeVisible();
      expect(await kept(page)).toMatchObject({ scanCamera: true });
    }
  });

  test('waits for a group with a camera on it', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner: unseen,
      seed: async (api) => {
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
        await api.seedGroup({ name: 'Trip', people: ['Bob'] });
      },
    });
    await openGroup(page, 'Office lunch');
    await page.waitForTimeout(1000);
    await expect(tip(page)).toHaveCount(0);
    await back(page);
    await openGroup(page, 'Trip');
    await expect(tip(page)).toBeVisible();
    await expect(spotlight(page)).toBeVisible();
  });

  test('is on the first group of someone new, and the tour of the form comes after it', async ({ device }) => {
    const { page } = await device({ toured: false, tips: false, getPaidDone: false, scanner: unseen });
    await page.goto('/');
    await makeAccount(page, 'Yash', { toured: false });
    await skipTour(page);
    await createGroup(page, { name: 'Trip', people: ['Bob'], simplifyDebts: false });
    await expect(spotlight(page)).toBeVisible();
    await tip(page).getByRole('button', { name: 'Got it' }).click();
    await button(page, 'Add expense').click();
    await expect(page.getByRole('dialog', { name: 'How splitting works', exact: true })).toBeVisible();
    await expect(tip(page)).toHaveCount(0);
  });

  test('isn’t in the way of a scan the widget was tapped for, or needed after it', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner: { ...unseen, noticed: true },
      seed: async (api) => {
        await api.seedGroup({ name: 'Trip', people: ['Bob'] });
      },
    });
    await startFromWidget(page, 'Scan bill');
    await expect(shutter(page)).toBeEnabled();
    await expect(tip(page)).toHaveCount(0);
    await close(page).click();
    await expect(groupHeader(page)).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(tip(page)).toHaveCount(0);
    expect(await kept(page)).toMatchObject({ scanCamera: true });
  });
});

test.describe('The notice', () => {
  test('comes up once, before the first scan, and says it’s new and unstable', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }], noticed: false });
    await camera(page).click();
    await expect(page.getByText('This is new and still unstable: it can miss an item or misread a price. Check everything before you save.')).toBeVisible();
    await expect(page.getByText('The bill is read on your phone. The photo isn’t sent or kept.')).toBeVisible();
    expect(await looks(page)).toBe(0);
    await button(page, 'Continue').click();
    await expect(shutter(page)).toBeEnabled();
    await expect(button(page, 'Continue')).toHaveCount(0);
    await close(page).click();

    await camera(page).click();
    await expect(shutter(page)).toBeEnabled();
    await expect(button(page, 'Continue')).toHaveCount(0);

    // And not on the next visit, or from Split by item.
    await page.reload();
    await openGroup(page, 'Trip');
    await openByItem(page);
    await camera(page).click();
    await expect(shutter(page)).toBeEnabled();
    await expect(button(page, 'Continue')).toHaveCount(0);
  });

  test('going back from it isn’t having seen it', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }], noticed: false });
    await camera(page).click();
    await expect(button(page, 'Continue')).toBeVisible();
    await page.goBack();
    await expect(button(page, 'Continue')).toHaveCount(0);
    await expect(groupHeader(page)).toBeVisible();
    await camera(page).click();
    await expect(button(page, 'Continue')).toBeVisible();
    expect(await looks(page)).toBe(0);
  });
});

test.describe('The camera’s screen', () => {
  test('reads a bill on one tap, with a torch for the dark and a way out', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await camera(page).click();
    await expect(page.getByText('The whole bill, or a group’s QR code')).toBeVisible();
    await page.getByRole('button', { name: 'Turn the torch on', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Turn the torch off', exact: true })).toBeVisible();
    await close(page).click();
    await expect(shutter(page)).toHaveCount(0);
    await expect(groupHeader(page)).toBeVisible();

    // The back button closes it too, and nothing else.
    await camera(page).click();
    await expect(shutter(page)).toBeEnabled();
    await page.goBack();
    await expect(shutter(page)).toHaveCount(0);
    await expect(groupHeader(page)).toBeVisible();
    expect(await taken(page)).toEqual([]);

    await scan(page);
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    await expect(shutter(page)).toHaveCount(0);
    expect(await taken(page)).toEqual(['camera']);
  });

  for (const [way, said] of [['Photos', 'photo'], ['Files', 'file']] as const) {
    test(`has ${way} beside the button, for a bill that’s on the phone already`, async ({ person }) => {
      const { page } = await scanning(person, { scans: [{ closed: true }, { bill: DINNER }] });
      await camera(page).click();
      await button(page, way).click();
      // Closed with nothing chosen, it's the camera again.
      await expect.poll(() => taken(page)).toEqual([said]);
      await expect(shutter(page)).toBeEnabled();
      await button(page, way).click();
      await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
      expect(await taken(page)).toEqual([said, said]);
      await expect(shutter(page)).toHaveCount(0);
    });
  }

  test('still has photos and files when the camera is off', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }], camera: 'ERR_CAMERA_OFF' });
    await camera(page).click();
    await expect(page.getByText('The camera is off for Sattle', { exact: true })).toBeVisible();
    await expect(page.getByText('Turn it on in Settings, or choose a photo or a file.', { exact: true })).toBeVisible();
    await expect(button(page, 'Open Settings')).toBeVisible();
    await expect(shutter(page)).toBeDisabled();
    expect(await looks(page)).toBe(0);
    await button(page, 'Files').click();
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
  });

  test('says when there’s no camera, and when it isn’t theirs to turn on', async ({ person }) => {
    for (const [code, title] of [['ERR_NO_CAMERA', 'There’s no camera here'], ['ERR_CAMERA_RESTRICTED', 'This phone doesn’t let Sattle use the camera']] as const) {
      const { page } = await scanning(person, { scans: [{ bill: DINNER }], camera: code });
      await camera(page).click();
      await expect(page.getByText(title, { exact: true })).toBeVisible();
      await expect(button(page, 'Open Settings')).toHaveCount(0);
      await button(page, 'Photos').click();
      await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    }
  });
});

test.describe('A bill that’s read', () => {
  test('has each item to link to people, and shares the GST by what they had', async ({ person }) => {
    const yash = await scanning(person, { scans: [{ bill: DINNER }] });
    const { page } = yash;
    await scan(page);
    await expect(itemPage(page)).toBeVisible();
    await expect(page.getByText('Matches the bill’s total, ₹1,050.')).toBeVisible();
    await expect(expenseForm.description(page)).toHaveValue('The Copper Ladle');
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    await expect(price(page, '2 × Masala Dosa')).toHaveValue('160');
    await expect(item(page, 2)).toHaveValue('Paneer Butter Masala');
    await expect(item(page, 3)).toHaveValue('4 × Pint');
    await expect(page.getByRole('textbox', { name: 'What was charged' })).toHaveValue('GST 5%');
    await expect(page.getByRole('textbox', { name: 'Amount of GST 5%' })).toHaveValue('50');
    await expect(page.getByText('3 items have nobody on them yet.')).toBeVisible();
    await expectDisabled(page, 'Save ₹1,050');

    // The dosas were Bob's, and the pints Yash's and Carl's. Everyone had the paneer.
    await had(page, 'Bob', '2 × Masala Dosa').click();
    await expect(page.getByText('Nobody yet', { exact: true })).toHaveCount(1);
    await expect(page.getByText(/ each$/)).toHaveCount(0);
    await had(page, 'Yash', '4 × Pint').click();
    await had(page, 'Carl', '4 × Pint').click();
    await expect(page.getByText('₹300 each', { exact: true })).toBeVisible();
    await expect(page.getByText('Paneer Butter Masala has nobody on it yet. Tap whoever had it.')).toBeVisible();
    await button(page, 'Everyone had it').click();
    await expect(page.getByText('Everyone had Paneer Butter Masala. Tap whoever didn’t.')).toBeVisible();

    await button(page, 'Save ₹1,050').click();
    await expect(groupHeader(page)).toBeVisible();
    // 380 for Yash and Carl, and 240 for Bob, each with 5% on it.
    expect(await saved(yash)).toEqual({ description: 'The Copper Ladle', amount: 105_000, parts: { Yash: 39_900, Bob: 25_200, Carl: 39_900 } });
  });

  test('keeps a name that was typed, and leaves the amount until it’s saved', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await openByItem(page, { description: 'Team lunch', amount: '900' });
    await scan(page);
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    await expect(page.getByText('Team lunch · tap who had what', { exact: true })).toBeVisible();
    // Half done, going back changes nothing.
    await had(page, 'Bob', '4 × Pint').click();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('900');
    await expect(expenseForm.description(page)).toHaveValue('Team lunch');
    await expect(page.getByText('Split equally between 3', { exact: true })).toBeVisible();
  });

  test('that doesn’t come to its total says by how much, and matches once it’s put right', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: MISSING_A_ROW }] });
    await scan(page);
    await expect(page.getByText('This is ₹240 less than the bill’s total, ₹1,050. Check the prices, or add what’s missing.')).toBeVisible();
    // What's added starts at what's missing.
    await button(page, 'Add item').click();
    await expect(item(page, 3)).toBeVisible();
    await expect(price(page, 'Item 3')).toHaveValue('240');
    await expect(page.getByText('Matches the bill’s total, ₹1,050.')).toBeVisible();
  });

  test('can be saved without matching: it’s said, and theirs to decide', async ({ person }) => {
    const yash = await scanning(person, { scans: [{ bill: DINNER }] });
    const { page } = yash;
    await scan(page);
    await button(page, 'Everyone had them').click();
    await page.getByRole('button', { name: 'Remove GST 5%', exact: true }).click();
    // One that matched until they changed it isn't told to check the prices.
    await expect(page.getByText('This is ₹50 less than the bill’s total, ₹1,050.', { exact: true })).toBeVisible();
    await expect(page.getByText('Removed GST 5%.', { exact: true })).toBeVisible();
    await button(page, 'Save ₹1,000').click();
    await expect(groupHeader(page)).toBeVisible();
    expect((await saved(yash)).amount).toBe(100_000);
  });

  test('has no name to save under when it says none, and asks for one there', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: 'Item     Amount\nDosa     80.00\nTotal    80.00' }] });
    await scan(page);
    await expect(item(page, 1)).toHaveValue('Dosa');
    await button(page, 'Everyone had it').click();
    await button(page, 'Save ₹80').click();
    await expect(page.getByText('Give it a name, then save.')).toBeVisible();
    await expect(expenseForm.description(page)).toBeFocused();
    await expenseForm.description(page).fill('Breakfast');
    await button(page, 'Save ₹80').click();
    await expect(groupHeader(page)).toBeVisible();
  });

  test('can be read again from Split by item, in place of what’s there or after it', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await openByItem(page);
    await expect(page.getByText('Scan the bill or add what was on it, then tap who had each thing.')).toBeVisible();
    await item(page, 1).fill('Taxi');
    await price(page, 'Taxi').fill('200');

    await scan(page);
    await expect(page.getByText('3 items read', { exact: true })).toBeVisible();
    await expect(page.getByText('You already have 1 item here.')).toBeVisible();
    await button(page, 'Keep what’s here').click();
    await expect(item(page, 1)).toHaveValue('Taxi');
    await expect(item(page, 2)).toHaveCount(0);

    await scan(page);
    await button(page, 'Add to them').click();
    await expect(item(page, 1)).toHaveValue('Taxi');
    await expect(item(page, 4)).toHaveValue('4 × Pint');
    await expectDisabled(page, 'Save ₹1,250');
    // Each has its own heading, and the one that says its total is still checked against it.
    await expect(page.getByRole('heading', { name: 'Bill 1', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'The Copper Ladle', exact: true })).toBeVisible();
    await expect(page.getByText('Matches the bill’s total, ₹1,050.')).toBeVisible();

    await scan(page);
    await expect(page.getByText('You already have 4 items here.')).toBeVisible();
    await button(page, 'Replace them').click();
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    await expect(item(page, 4)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'The Copper Ladle', exact: true })).toHaveCount(0);
  });

  test('beside another keeps its taxes to itself: whoever only ate pays none of the bar’s', async ({ person }) => {
    const yash = await scanning(person, { scans: [{ bill: LUNCH }, { bill: BAR }] });
    const { page } = yash;
    await scan(page);
    await expect(page.getByText('Matches the bill’s total, ₹1,050.')).toBeVisible();
    await had(page, 'Bob', 'Veg Thali').click();
    await scan(page);
    await button(page, 'Add to them').click();
    await expect(page.getByText('Matches the bill’s total, ₹2,400.')).toBeVisible();
    await expect(page.getByText('Whisky has nobody on it yet. Tap whoever had it.')).toBeVisible();
    await had(page, 'Carl', 'Whisky').click();
    await button(page, 'Save ₹3,450').click();
    await expect(groupHeader(page)).toBeVisible();
    expect((await saved(yash)).parts).toEqual({ Bob: 105_000, Carl: 240_000 });
  });

  test('chosen together with another is a bill of its own, under its own name', async ({ person }) => {
    const yash = await scanning(person, { scans: [{ bills: [LUNCH, BAR] }] });
    const { page } = yash;
    await camera(page).click();
    await button(page, 'Photos').click();
    await expect(page.getByText('Matches the bill’s total, ₹1,050.')).toBeVisible();
    await expect(page.getByText('Matches the bill’s total, ₹2,400.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove Night Owl Bar', exact: true })).toBeVisible();
    await had(page, 'Bob', 'Veg Thali').click();
    await had(page, 'Carl', 'Whisky').click();
    await button(page, 'Save ₹3,450').click();
    await expect(groupHeader(page)).toBeVisible();
    expect(await saved(yash)).toEqual({ description: 'Mill Road Mess', amount: 345_000, parts: { Bob: 105_000, Carl: 240_000 } });
  });

  test('beside another can be taken away whole, and put back', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: LUNCH }, { bill: BAR }] });
    await scan(page);
    await expect(item(page, 1)).toHaveValue('Veg Thali');
    await scan(page);
    await button(page, 'Add to them').click();
    await page.getByRole('button', { name: 'Remove Night Owl Bar', exact: true }).click();
    await expect(item(page, 2)).toHaveCount(0);
    await expectDisabled(page, 'Save ₹1,050');
    await button(page, 'Undo').click();
    // By its only line, it's the same.
    await page.getByRole('button', { name: 'Remove Whisky', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Amount of VAT 20%' })).toHaveCount(0);
    await expectDisabled(page, 'Save ₹1,050');
  });
});

test.describe('Going through a bill', () => {
  test('four pints can be a line each', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await page.getByRole('button', { name: 'Split 4 × Pint into 4', exact: true }).click();
    for (const n of [3, 4, 5, 6]) await expect(item(page, n)).toHaveValue('Pint');
    await expect(item(page, 7)).toHaveCount(0);
    await expect(page.getByText('Matches the bill’s total, ₹1,050.')).toBeVisible();
  });

  test('what was just done to several lines, or took one away, can be undone', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await had(page, 'Bob', '4 × Pint').click();
    await button(page, 'Everyone had them').click();
    await expect(page.getByText('Everyone had those 2. Tap whoever didn’t.')).toBeVisible();
    // Beside what there always is: here, that there's nothing left to do.
    await expect(page.getByText('Paid by you.', { exact: true })).toBeVisible();
    await expect(had(page, 'Carl', '2 × Masala Dosa')).toHaveAttribute('aria-checked', 'true');
    await expect(had(page, 'Carl', '4 × Pint')).toHaveAttribute('aria-checked', 'false');
    await button(page, 'Undo').click();
    await expect(had(page, 'Carl', '2 × Masala Dosa')).toHaveAttribute('aria-checked', 'false');
    await expect(had(page, 'Bob', '4 × Pint')).toHaveAttribute('aria-checked', 'true');

    await page.getByRole('button', { name: 'Remove 4 × Pint', exact: true }).click();
    await expect(page.getByText('Removed 4 × Pint.')).toBeVisible();
    await expect(page.getByText('2 items have nobody on them yet.')).toBeVisible();
    await expect(item(page, 3)).toHaveCount(0);
    await button(page, 'Undo').click();
    await expect(item(page, 3)).toHaveValue('4 × Pint');
    await expect(had(page, 'Bob', '4 × Pint')).toHaveAttribute('aria-checked', 'true');
  });

  test('a double tap on a line’s × takes that line, and not the one that moves up into its place', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await page.getByRole('button', { name: 'Remove 2 × Masala Dosa', exact: true }).dblclick();
    await expect(item(page, 1)).toHaveValue('Paneer Butter Masala');
    await expect(item(page, 2)).toHaveValue('4 × Pint');
    await button(page, 'Undo').click();
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
  });

  test('someone taken off by a slip is back on what they had', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    const there = page.getByRole('checkbox', { name: 'Carl was there', exact: true });
    await had(page, 'Bob', '4 × Pint').click();
    await had(page, 'Carl', '4 × Pint').click();
    await there.click();
    await expect(had(page, 'Carl', '4 × Pint')).toHaveCount(0);
    // However late it's noticed.
    await button(page, 'Everyone had them').click();
    await there.click();
    await expect(had(page, 'Carl', '4 × Pint')).toHaveAttribute('aria-checked', 'true');
    await expect(had(page, 'Bob', '4 × Pint')).toHaveAttribute('aria-checked', 'true');
    await expect(had(page, 'Carl', '2 × Masala Dosa')).toHaveAttribute('aria-checked', 'false');
  });

  test('Everyone had them tapped twice doesn’t save it', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    const everyone = (await button(page, 'Everyone had them').boundingBox())!;
    for (const across of [0.1, 0.5, 0.9]) {
      const at = [everyone.x + across * everyone.width, everyone.y + everyone.height / 2] as const;
      await page.mouse.click(...at);
      await page.mouse.click(...at);
      await expect(button(page, 'Save ₹1,050')).toBeEnabled();
      await expect(button(page, 'Everyone had them')).toBeDisabled();
      await button(page, 'Undo').click();
      await expect(button(page, 'Everyone had them')).toBeEnabled();
    }
  });

  test('a line with no price is said, once the rest are done', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await button(page, 'Everyone had them').click();
    await button(page, 'Add item').click();
    await item(page, 4).fill('Lassi');
    await expect(page.getByText('Lassi has no price yet.')).toBeVisible();
    await price(page, 'Lassi').fill('0');
    await expect(page.getByText('Paid by you.', { exact: true })).toBeVisible();
  });

  test('someone who wasn’t there is on nothing, and isn’t part of everyone', async ({ person }) => {
    const yash = await scanning(person, { scans: [{ bill: DINNER }] });
    const { page } = yash;
    await scan(page);
    await had(page, 'Carl', '4 × Pint').click();
    await page.getByRole('checkbox', { name: 'Carl was there', exact: true }).click();
    await expect(had(page, 'Carl', '4 × Pint')).toHaveCount(0);
    await button(page, 'Everyone had them').click();
    await button(page, 'Save ₹1,050').click();
    await expect(groupHeader(page)).toBeVisible();
    expect((await saved(yash)).parts).toEqual({ Yash: 52_500, Bob: 52_500 });
  });

  test('with more people than fit, each line says who had it and opens to change that', async ({ person }) => {
    const people = ['Asha', 'Aman', 'Priya', 'Rahul Sharma', 'Rahul Verma', 'Neha', 'Dev'];
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] }, { people });
    await scan(page);
    const line = (what: string, who: string) => page.getByRole('button', { name: `Who had ${what}: ${who}`, exact: true });
    // The first is open to start with, and one at a time.
    await expect(line('2 × Masala Dosa', 'Nobody yet')).toHaveAttribute('aria-expanded', 'true');
    await had(page, 'Asha', '2 × Masala Dosa').click();
    await had(page, 'Rahul Verma', '2 × Masala Dosa').click();
    await expect(line('2 × Masala Dosa', 'Asha and Rahul Verma')).toBeVisible();
    await expect(had(page, 'Asha', '4 × Pint')).toHaveCount(0);
    await line('4 × Pint', 'Nobody yet').click();
    await expect(had(page, 'Asha', '2 × Masala Dosa')).toHaveCount(0);
    await expect(had(page, 'Asha', '4 × Pint')).toHaveText('As');
    await expect(had(page, 'Aman', '4 × Pint')).toHaveText('Am');
    await expect(had(page, 'Rahul Sharma', '4 × Pint')).toHaveText('RS');
    await expect(had(page, 'Dev', '4 × Pint')).toHaveText('D');
    await button(page, 'Everyone had them').click();
    await expect(line('Paneer Butter Masala', 'Everyone')).toBeVisible();
  });
});

test.describe('Going back to the form', () => {
  test('takes a split that’s whole with it, to save from there', async ({ person }) => {
    const yash = await scanning(person, { scans: [{ bill: DINNER }] });
    const { page } = yash;
    await scan(page);
    await button(page, 'Everyone had them').click();
    await had(page, 'Yash', '4 × Pint').click();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1050');
    await expect(page.getByText('Split by amount between 3', { exact: true })).toBeVisible();
    // A third of the dosas and the paneer, ₹133.33⅓, and 5% on it.
    await expect(expenseForm.exact(page, 'Yash')).toHaveValue('140');
    // To say who paid, which is what someone would go back for.
    await expenseForm.paidBy(page, 'Bob').click();
    await button(page, 'Split by item').click();
    await expect(had(page, 'Yash', '4 × Pint')).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByText('Paid by Bob.')).toBeVisible();
    await back(page);
    await button(page, 'Save').click();
    await expect(groupHeader(page)).toBeVisible();
    expect(await saved(yash)).toEqual({ description: 'The Copper Ladle', amount: 105_000, parts: { Yash: 14_000, Bob: 45_500, Carl: 45_500 } });
  });

  test('takes what it comes to when nobody’s on any of it', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await expect(itemPage(page)).toBeVisible();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1050');
    await expect(expenseForm.description(page)).toHaveValue('The Copper Ladle');
    await expect(page.getByText('Split equally between 3', { exact: true })).toBeVisible();
    await expect(page.getByText('₹350 each', { exact: true })).toBeVisible();
  });

  test('takes what it comes to now, every time, until an amount is typed over it', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: MISSING_A_ROW }, { bill: BAR }] });
    await scan(page);
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('810');
    await button(page, 'Split by item').click();
    // The row it missed.
    await button(page, 'Add item').click();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1050');
    await expect(page.getByText('₹350 each', { exact: true })).toBeVisible();

    // Another bill in its place: its total, and the name it came with.
    await button(page, 'Split by item').click();
    await button(page, 'Everyone had them').click();
    await back(page);
    await expect(page.getByText('Split by amount between 3', { exact: true })).toBeVisible();
    await button(page, 'Split by item').click();
    await scan(page);
    await button(page, 'Replace them').click();
    await expect(item(page, 1)).toHaveValue('Whisky');
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('2400');
    await expect(expenseForm.description(page)).toHaveValue('Night Owl Bar');
    // What each had of the first says nothing of this one.
    await expect(page.getByText('Split equally between 3', { exact: true })).toBeVisible();

    await expenseForm.amount(page).fill('2000');
    await button(page, 'Split by item').click();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('2000');
  });

  test('leaves out whoever wasn’t there', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await page.getByRole('checkbox', { name: 'Carl was there', exact: true }).click();
    await back(page);
    await expect(page.getByText('Split equally between 2', { exact: true })).toBeVisible();
    await expect(page.getByText('₹525 each', { exact: true })).toBeVisible();
  });

  test('after only a look at the bill, keeps what was changed by hand', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await button(page, 'Everyone had them').click();
    await back(page);
    await expenseForm.amount(page).fill('1200');
    await expenseForm.exact(page, 'Yash').fill('500');
    await button(page, 'Split by item').click();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1200');
    await expect(expenseForm.exact(page, 'Yash')).toHaveValue('500');
    // Changed there, it's the bill's again.
    await button(page, 'Split by item').click();
    await had(page, 'Yash', '4 × Pint').click();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1050');
    await expect(expenseForm.exact(page, 'Yash')).toHaveValue('140');
  });

  test('is split equally again when a split that was whole no longer is', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await scan(page);
    await had(page, 'Bob', '4 × Pint').click();
    await had(page, 'Carl', '2 × Masala Dosa').click();
    await had(page, 'Carl', 'Paneer Butter Masala').click();
    await back(page);
    await expect(expenseForm.exact(page, 'Bob')).toHaveValue('630');
    await expect(expenseForm.exact(page, 'Carl')).toHaveValue('420');
    // The pints weren't Bob's after all, and it isn't known whose they were.
    await button(page, 'Split by item').click();
    await had(page, 'Bob', '4 × Pint').click();
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1050');
    await expect(page.getByText('Split equally between 3', { exact: true })).toBeVisible();
    await expect(page.getByText('₹350 each', { exact: true })).toBeVisible();
  });

  test('has who was there as the form has it, both ways', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] }, { people: ['Bob', 'Carl', 'Dev'] });
    await scan(page);
    const there = (who: string) => page.getByRole('checkbox', { name: `${who} was there`, exact: true });
    await there('Carl').click();
    await had(page, 'Yash', '2 × Masala Dosa').click();
    await had(page, 'Bob', 'Paneer Butter Masala').click();
    await had(page, 'Dev', '4 × Pint').click();
    await back(page);
    await expect(page.getByText('Split by amount between 3', { exact: true })).toBeVisible();
    await expect(expenseForm.exact(page, 'Dev')).toHaveValue('630');
    // It was Carl who came, not Dev.
    await expenseForm.between(page, 'Dev').click();
    await expenseForm.between(page, 'Carl').click();
    await button(page, 'Split by item').click();
    await expect(there('Dev')).toHaveAttribute('aria-checked', 'false');
    await expect(there('Carl')).toHaveAttribute('aria-checked', 'true');
    await price(page, '4 × Pint').fill('700');
    await back(page);
    await expect(expenseForm.between(page, 'Dev')).toHaveAttribute('aria-checked', 'false');
    await expect(expenseForm.between(page, 'Carl')).toHaveAttribute('aria-checked', 'true');
  });

  test('keeps the total of a slip until there’s something on the bill to go by', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: CARD_SLIP }] });
    await scan(page);
    await button(page, 'Use the total').click();
    await expect(expenseForm.amount(page)).toHaveValue('1000');
    await button(page, 'Split by item').click();
    await item(page, 1).fill('Thali');
    await price(page, 'Thali').fill('600');
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1000');
    // Typed over, and then the slip again: it's asked for, so it's the slip's.
    await expenseForm.amount(page).fill('500');
    await button(page, 'Split by item').click();
    await price(page, 'Thali').fill('');
    await item(page, 1).fill('');
    await scan(page);
    await button(page, 'Use the total').click();
    await expect(expenseForm.amount(page)).toHaveValue('1000');
  });
});

test.describe('A scan that comes to nothing', () => {
  test('says what to do when nothing could be made out, and can go again', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: 'thank you\nvisit again' }, { bill: DINNER }] });
    await scan(page);
    await expect(page.getByText('Couldn’t read that bill', { exact: true })).toBeVisible();
    await expect(page.getByText('Fit the whole bill in, flat and in good light.')).toBeVisible();
    await button(page, 'Scan again').click();
    await takePhoto(page);
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    // A camera of its own each time: the first one's picture had stopped.
    expect(await looks(page)).toBe(2);
  });

  test('says a file won’t open, which another go at the same one wouldn’t change', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ code: 'ERR_BILL_FILE' }, { bill: DINNER }] });
    await camera(page).click();
    await button(page, 'Files').click();
    await expect(page.getByText('Couldn’t open that file', { exact: true })).toBeVisible();
    await expect(page.getByText('It may be damaged, or have a password. Try another, or type the items in.')).toBeVisible();
    await button(page, 'Try again').click();
    await button(page, 'Files').click();
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    expect(await taken(page)).toEqual(['file', 'file']);
  });

  test('leaves what’s typed as it was when the camera is closed', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ code: 'ERR_SCAN_FAILED' }] });
    await openByItem(page);
    await item(page, 1).fill('Taxi');
    await scan(page);
    await expect(page.getByText('That didn’t work', { exact: true })).toBeVisible();
    await button(page, 'Try again').click();
    await expect(shutter(page)).toBeEnabled();
    await close(page).click();
    await expect(item(page, 1)).toHaveValue('Taxi');
  });

  test('leads to typing it in', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: 'thank you' }] });
    await scan(page);
    await button(page, 'Type the items in').click();
    await expect(itemPage(page)).toBeVisible();
    await expect(shutter(page)).toHaveCount(0);
    await expect(item(page, 1)).toHaveValue('');
  });

  test('offers the total when that’s all there was, as on a card slip', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: CARD_SLIP }] });
    await scan(page);
    await expect(page.getByText('Only the total could be read', { exact: true })).toBeVisible();
    await expect(page.getByText('It says ₹1,000. The items on it couldn’t be made out.')).toBeVisible();
    await button(page, 'Use the total').click();
    await expect(expenseForm.amount(page)).toHaveValue('1000');
    await expect(expenseForm.description(page)).toHaveValue('Lakeside Fuels');
    // From Split by item it goes back to the form the same way, and leaves a name that was typed.
    await back(page);
    await openByItem(page, { description: 'Petrol' });
    await scan(page);
    await button(page, 'Use the total').click();
    await expect(expenseForm.amount(page)).toHaveValue('1000');
    await expect(expenseForm.description(page)).toHaveValue('Petrol');
  });

  test('gives its total up for the bill, when another scan reads more of it', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: CARD_SLIP }, { bill: DINNER }] });
    await scan(page);
    await button(page, 'Use the total').click();
    await expect(expenseForm.amount(page)).toHaveValue('1000');
    await button(page, 'Split by item').click();
    await scan(page);
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    await back(page);
    await expect(expenseForm.amount(page)).toHaveValue('1050');
    await expect(expenseForm.description(page)).toHaveValue('The Copper Ladle');
  });

  test('has its total as one line more where there’s a bill already', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }, { bill: CARD_SLIP }] });
    await scan(page);
    await expect(item(page, 3)).toHaveValue('4 × Pint');
    await scan(page);
    await expect(page.getByText('Only the total could be read', { exact: true })).toBeVisible();
    await expect(button(page, 'Use the total')).toHaveCount(0);
    await button(page, 'Add it as an item').click();
    await expect(item(page, 4)).toHaveValue('Lakeside Fuels');
    await expect(price(page, 'Lakeside Fuels')).toHaveValue('1000');
    await expect(page.getByText('Matches the bill’s total, ₹1,050.')).toBeVisible();
    await expectDisabled(page, 'Save ₹2,050');
  });
});

test.describe('While it’s working', () => {
  test('says the reader is on its way the first time, and then reads the picture', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }], fetches: true });
    // The camera doesn't wait for it.
    await scan(page);
    await expect(page.getByText('Getting the text reader', { exact: true })).toBeVisible();
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    await fetched(page);
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    expect(await taken(page)).toEqual(['camera']);
  });

  test('says it’s reading, and can be left for another picture', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }], slow: true });
    await scan(page);
    await expect(page.getByText('Reading the bill…', { exact: true })).toBeVisible();
    await button(page, 'Cancel').click();
    await expect(page.getByText('Reading the bill…', { exact: true })).toHaveCount(0);
    await expect(shutter(page)).toBeEnabled();
    await pictureRead(page);
    // What comes back for one that was left is for nobody.
    await page.waitForTimeout(300);
    await expect(itemPage(page)).toHaveCount(0);
    await close(page).click();
    await expect(groupHeader(page)).toBeVisible();
  });
});

test.describe('A photo of the bill', () => {
  test('can be chosen straight from Split by item', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] });
    await openByItem(page);
    await button(page, 'Use a photo of the bill').click();
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
    await expect(button(page, 'Use a photo of the bill')).toHaveCount(0);
    expect([await taken(page), await looks(page)]).toEqual([['photo'], 0]);
  });
});

test.describe('Taxes on a bill typed in', () => {
  test('GST follows what’s on the bill until its amount is typed, and a discount comes off', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Trip', people: ['Bob'] });
      },
    });
    await openGroup(page, 'Trip');
    await openByItem(page, { description: 'Lunch' });
    // Nothing to put tax on yet.
    await expect(button(page, 'Add GST')).toHaveCount(0);
    await item(page, 1).fill('Thali');
    await price(page, 'Thali').fill('600');
    await had(page, 'Bob', 'Thali').click();
    await button(page, 'Add GST').click();
    const gst = page.getByRole('textbox', { name: 'What was charged' });
    await expect(page.getByRole('textbox', { name: 'Amount of GST 5%' })).toHaveValue('30');
    await expect(button(page, 'Save ₹630')).toBeVisible();
    await gst.fill('GST 18%');
    await expect(button(page, 'Save ₹708')).toBeVisible();
    await page.getByRole('textbox', { name: 'Amount of GST 18%' }).fill('100');
    await expect(button(page, 'Save ₹700')).toBeVisible();

    await button(page, 'Add a discount').click();
    await page.getByRole('textbox', { name: 'Discount, taken off' }).fill('150');
    await expect(button(page, 'Save ₹550')).toBeVisible();
    await page.getByRole('textbox', { name: 'Discount, taken off' }).fill('800');
    await expect(page.getByText('More is taken off than there is on the bill.')).toBeVisible();
    await expectDisabled(page, 'Save');
  });

  test('isn’t there in dollars', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER }] }, { currency: 'USD' });
    await openByItem(page);
    await item(page, 1).fill('Tacos');
    await price(page, 'Tacos').fill('12');
    await expect(page.getByText('Tacos has nobody on it yet. Tap whoever had it.')).toBeVisible();
    await expect(button(page, 'Add GST')).toHaveCount(0);
    await expect(button(page, 'Add a discount')).toHaveCount(0);
  });
});

test.describe('A group’s invite', () => {
  test('under the camera leads to that group, as its link would', async ({ person }) => {
    const bob = await person('Bob');
    const { group } = await bob.api.seedGroup({ name: 'Trek', people: ['Yash'] });
    const { token } = await bob.api.createGroupLink(group.id);
    const { page } = await scanning(person, { scans: [] });
    await camera(page).click();
    await expect(shutter(page)).toBeEnabled();
    // One that's to pay by is nothing to it, and it goes on looking.
    await showCode(page, 'upi://pay?pa=ladle@upi&am=1050.00');
    await expect(shutter(page)).toBeEnabled();
    await showCode(page, `https://sattle.tech/g/${token}`);
    // With no picture taken. The page the link is for, and from there on to joining.
    await expect(page.getByText('0 spends · shared by link')).toBeVisible();
    await button(page, 'Join group').click();
    await expect(page.getByText('Who are you?')).toBeVisible();
  });

  test('to a group they’re in already opens it', async ({ person }) => {
    const { page, api } = await person('Yash', {
      scanner: { scans: [{ qr: 'x' }] },
      seed: async (api) => {
        await api.seedGroup({ name: 'Trip', people: ['Bob'] });
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
      },
    });
    const flat = (await api.groups()).find((g) => g.name === 'Flat 4B')!;
    const { token } = await api.createGroupLink(flat.id);
    await openGroup(page, 'Trip');
    // The app's own address, as its own QR code has it.
    await share(page, { qr: `${new URL(page.url()).origin}/g/${token}` });
    await page.getByRole('alert').getByText('Trip', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Flat 4B', exact: true })).toBeVisible();
    await expect(groupHeader(page)).toBeVisible();
  });

  test('can be scanned on Join a group, where a bill is no use', async ({ person }) => {
    const bob = await person('Bob');
    const { group } = await bob.api.seedGroup({ name: 'Trek', people: ['Yash'], currency: 'USD' });
    const { token } = await bob.api.createGroupLink(group.id);
    // With no group of their own yet, and never having scanned a bill.
    const { page } = await person('Yash', {
      scanner: { scans: [{ bill: DINNER, qr: 'upi://pay?pa=ladle@upi&am=1050.00' }, { qr: `https://sattle.tech/g/${token}` }], noticed: false },
    });
    await button(page, 'Use a link').click();
    await page.getByRole('button', { name: 'Scan QR code', exact: true }).click();
    await expect(page.getByText('Point it at the group’s QR code')).toBeVisible();
    // It's picked up by itself. A picture of one, that somebody sent, is in the photos.
    await expect(shutter(page)).toHaveCount(0);
    await expect(button(page, 'Files')).toHaveCount(0);
    await button(page, 'Photos').click();
    await expect(page.getByText('No invite there')).toBeVisible();
    await expect(page.getByText('Type the items in')).toHaveCount(0);
    await button(page, 'Scan again').click();
    await button(page, 'Photos').click();
    await expect(page.getByText('Who are you?')).toBeVisible();
    await expect(page.getByText('Trek', { exact: true })).toBeVisible();
  });

  test('isn’t what a bill’s own QR code is', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ bill: DINNER, qr: 'upi://pay?pa=ladle@upi&am=1050.00' }] });
    await scan(page);
    await expect(item(page, 1)).toHaveValue('2 × Masala Dosa');
  });

  test('isn’t looked for where there’s a bill being typed to lose', async ({ person }) => {
    const { page } = await scanning(person, { scans: [{ qr: 'https://sattle.tech/g/abcdefgh' }] });
    await openByItem(page, { description: 'Dinner' });
    await camera(page).click();
    await expect(page.getByText('Fit the whole bill in', { exact: true })).toBeVisible();
    await showCode(page, 'https://sattle.tech/g/abcdefgh');
    await takePhoto(page);
    await expect(page.getByText('Couldn’t read that bill')).toBeVisible();
  });
});

test.describe('The FAQ', () => {
  const questions = ['How do I scan a bill?', 'How does Sattle read a bill?', 'What if it reads the bill wrong?', 'Does the photo of a bill leave my phone?'];

  test('says how a bill is scanned and read, and that the picture stays on the phone', async ({ person }) => {
    const { page } = await person('Yash', { scanner: { scans: [] }, currencies: ['INR'] });
    await accountPage(page, 'FAQ');
    await expect(page.getByText('Scanning a bill', { exact: true })).toBeVisible();
    for (const question of questions) await page.getByRole('button', { name: question }).click();
    await expect(page.getByText(/^In a group kept in rupees, .* Photos and Files, beside the button that takes it/)).toBeVisible();
    await expect(page.getByText(/tap Share there and choose Sattle/)).toBeVisible();
    await expect(page.getByText(/^On your phone, in two steps\. First Google Play services, which is part of your phone, finds the words/)).toBeVisible();
    await expect(page.getByText('Nothing is sent to a server or an AI service to be read.', { exact: true })).toBeVisible();
    await expect(page.getByText(/^The camera is used only while its screen is open/)).toBeVisible();
    await expect(page.getByText(/^Sattle’s server gets the expense you save: .* It’s also told how many lines were read/)).toBeVisible();
    await expect(page.getByText(/^The top of the page says whether the lines come to the bill’s own total/)).toBeVisible();
    await expect(page.getByText(/^No\. Your phone reads it, and the photo Sattle took/)).toBeVisible();
  });

  test('says nothing of it to someone who doesn’t use rupees, or whose phone can’t', async ({ person }) => {
    const [dollars, browser] = await Promise.all([person('Dee', { scanner: { scans: [] }, currencies: ['USD'] }), person('Yash')]);
    for (const { page } of [dollars, browser]) {
      await accountPage(page, 'FAQ');
      await expect(page.getByText('Groups and your account', { exact: true })).toBeVisible();
      await expect(page.getByText('Scanning a bill', { exact: true })).toHaveCount(0);
    }
  });
});

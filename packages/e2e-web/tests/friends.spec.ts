/**
 * Friends: everyone the user splits with, each once however many groups
 * they're both in, with what's owed in all; what two people split outside
 * every group; settling all of it as one payment; and putting it right when
 * the app, or whoever opened a group's link, took someone for somebody else.
 *
 * Nobody signs in to be someone's friend: who is who comes from the accounts
 * that joined the groups, and from what the user says when that isn't enough
 * (packages/core/src/friends.ts). So most tests here are two people, each on
 * their own device.
 */

import type { Page } from '@playwright/test';

import {
  ancestor,
  back,
  breakdownRow,
  button,
  clipboard,
  closeSheet,
  expenseForm,
  fillExpense,
  goToGroup,
  groupHeader,
  groupTab,
  joinAs,
  makeAccount,
  openGroup,
  openManage,
  openPeople,
  saveExpense,
  sayName,
  sheet,
  skipTour,
  tab,
} from '../src/actions';
import { API_PORT } from '../src/env';
import { TIPS_SEEN, expect, test, type Person } from '../src/fixtures';

/** A screen looks for what others changed every few seconds, and for something new altogether every 15. */
const SOON = { timeout: 25_000 };

/** The row with this name in it: someone on the list, or a group on a friend's page, whose rows come first there. */
const row = (page: Page, name: string) =>
  page.getByRole('button').filter({ has: page.getByText(name, { exact: true }) }).first();

/** What's between just the two of them, under the groups on a friend's page. It isn't a button: it has no page of its own. */
const justYouTwo = (page: Page) => ancestor(page.getByText('Just you two', { exact: true }).first(), 2);

/** Friends, and then someone on it. Resolves on their page. */
async function openFriend(page: Page, name: string) {
  await tab(page, 'Friends');
  await row(page, name).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

/** Something in the menu behind ⋯ on a friend's page. */
async function menu(page: Page, item: string) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** The add button on the list. */
const addButton = (page: Page) => page.getByRole('button', { name: 'Add expense', exact: true });

/** A spend with someone, from the list: who, found or typed into the picker, then the form. Resolves on their page. */
async function addWith(page: Page, name: string, spend: { description: string; amount: string }, someoneNew = false) {
  await tab(page, 'Friends');
  await addButton(page).click();
  if (someoneNew) await page.getByPlaceholder('Name', { exact: true }).fill(name);
  await sheet(page).getByText(someoneNew ? `Add “${name}”` : name, { exact: true }).click();
  await expect(page.getByText('Add expense with', { exact: true })).toBeVisible();
  await fillExpense(page, spend);
  await saveExpense(page);
  await expect(expenseForm.description(page)).toBeHidden();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

/** What an account shares with one other person, outside every group. */
const pairsOf = async (who: Person) => (await who.api.groups()).filter((g) => g.pair);

/** Every request to these paths waits for the function this gives to be called, and then goes. */
async function heldUp(page: Page, path: RegExp) {
  let go = () => {};
  const told = new Promise<void>((done) => (go = done));
  await page.route(
    (url) => url.port === String(API_PORT) && path.test(url.pathname),
    async (route) => {
      await told;
      await route.continue();
    }
  );
  return go;
}

/** The first request to these paths is done as asked, and the app never hears of it. */
async function answerLost(page: Page, path: RegExp) {
  let lost = false;
  await page.route(
    (url) => url.port === String(API_PORT) && path.test(url.pathname),
    async (route) => {
      if (lost) return route.continue();
      lost = true;
      await route.fetch();
      await route.abort();
    }
  );
}

/** The sheet that's up, by what it's about. */
const sheets = (page: Page) => page.locator('[aria-modal="true"]');

/**
 * Yash and Aman, each on their own phone, both in Goa trip and in Flat 4B,
 * which Yash made. For the villa Aman owes Yash ₹300, and for the rent Yash
 * owes Aman ₹100: ₹200 in all.
 */
async function twoGroups(person: (name: string) => Promise<Person>) {
  const yash = await person('Yash');
  const aman = await person('Aman');
  const goa = await yash.api.seedGroup({
    name: 'Goa trip',
    people: ['Aman', 'Riya'],
    simplifyDebts: false,
    spends: [
      { description: 'Villa', amount: 90_000, paidBy: 'Yash' },
      { description: 'Scooters', amount: 80_000, paidBy: 'Riya', between: ['Yash', 'Aman'] },
    ],
  });
  const flat = await yash.api.seedGroup({
    name: 'Flat 4B',
    people: ['Aman'],
    spends: [{ description: 'Rent', amount: 20_000, paidBy: 'Aman' }],
  });
  await joinAs(yash, goa.group.id, aman, 'Aman');
  await joinAs(yash, flat.group.id, aman, 'Aman');
  await Promise.all([yash.page.reload(), aman.page.reload()]);
  return { yash, aman, goa, flat };
}

test.describe('the list', () => {
  test('someone in two groups is there once, with what’s owed in all, and their page has it group by group', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    await tab(page, 'Friends');
    await expect(page.getByText('Aman', { exact: true })).toHaveCount(1);
    await expect(row(page, 'Aman')).toContainText('owes you');
    await expect(row(page, 'Aman')).toContainText('₹200');
    // Riya is in only the one group: ₹400 of Yash's for a scooter, less the ₹300 of the villa that's Riya's.
    await expect(row(page, 'Riya')).toContainText('you owe');
    await expect(row(page, 'Riya')).toContainText('₹100');
    // Under each name, where they know them from.
    await expect(row(page, 'Aman')).toContainText('2 groups');
    await expect(row(page, 'Riya')).toContainText('Goa trip');
    // And over them all, what it comes to: Aman's ₹200, less Riya's ₹100.
    const inAll = ancestor(page.getByText('Across all friends', { exact: true }), 1);
    await expect(inAll).toContainText(/You’re owed\s*₹100/);
    await expect(inAll).toContainText(/Owed to you\D*₹200/);
    await expect(inAll).toContainText(/You owe\D*₹100/);

    await openFriend(page, 'Aman');
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
    await expect(row(page, 'Goa trip')).toContainText('₹300');
    await expect(row(page, 'Goa trip')).toContainText('owes you');
    await expect(row(page, 'Flat 4B')).toContainText('₹100');
    await expect(row(page, 'Flat 4B')).toContainText('you owe');
    // Every spend they were both in, each saying where, and what it came to between the two of them.
    await expect(row(page, 'Villa')).toContainText('Goa trip');
    await expect(row(page, 'Villa')).toContainText('you lent');
    await expect(row(page, 'Villa')).toContainText('₹300');
    await expect(row(page, 'Rent')).toContainText('you borrowed');
    await expect(row(page, 'Rent')).toContainText('₹100');
    await expect(row(page, 'Scooters')).toContainText('Riya paid');

    // Into a group and back is back to the friend, and from there to the list.
    await row(page, 'Goa trip').click();
    await expect(groupHeader(page)).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Aman', exact: true })).toBeVisible();
    await back(page);
    await expect(row(page, 'Riya')).toBeVisible();
  });

  test('in a group that simplifies debts it’s what the group has them settle, and says what the spends came to', async ({ person }) => {
    // Aman owes Yash ₹300 for dinner, and Yash owes Riya ₹300 for the cab: Aman pays Riya, and Yash is out of it.
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({
          name: 'Goa trip',
          people: ['Aman', 'Riya'],
          simplifyDebts: true,
          spends: [
            { description: 'Dinner', amount: 60_000, paidBy: 'Yash', between: ['Yash', 'Aman'] },
            { description: 'Cab', amount: 60_000, paidBy: 'Riya', between: ['Yash', 'Riya'] },
          ],
        });
      },
    });
    await openFriend(page, 'Aman');
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
    await expect(row(page, 'Goa trip')).toContainText('Owes you ₹300 before Simplify debts');
    await expect(row(page, 'Dinner')).toContainText('₹300');
    await expect(button(page, 'Settle up')).toHaveCount(0);
  });

  test('two people by one name are asked about, and the answer is kept, for whoever gave it alone', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Trek', people: ['Priya'], spends: [{ description: 'Bus', amount: 40_000, paidBy: 'Yash' }] });
        await api.seedGroup({ name: 'Office', people: ['Priya', 'Dev'], spends: [{ description: 'Thali', amount: 30_000, paidBy: 'Yash' }] });
      },
    });
    const { page } = yash;
    await tab(page, 'Friends');
    const question = page.getByRole('heading', { name: 'Same Priya?', exact: true });
    await expect(question).toBeVisible();
    // Until it's answered they're two, each with a group that says which.
    await expect(page.getByText('Priya', { exact: true })).toHaveCount(2);

    await button(page, 'Same person').click();
    await expect(question).toBeHidden();
    await expect(page.getByText('Priya', { exact: true })).toHaveCount(1);
    await expect(row(page, 'Priya')).toContainText('₹300');
    await page.reload();
    await tab(page, 'Friends');
    await expect(row(page, 'Priya')).toContainText('₹300');
    await expect(question).toBeHidden();

    // It was wrong after all: taken apart again, and not asked about again.
    await openFriend(page, 'Priya');
    await menu(page, 'Not the same person');
    await sheet(page).getByText('Office', { exact: true }).click();
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
    await expect(row(page, 'Office')).toHaveCount(0);
    await back(page);
    await expect(page.getByText('Priya', { exact: true })).toHaveCount(2);
    await expect(question).toBeHidden();

    // Someone else in the group was told nothing.
    const dev = await person('Dev');
    const office = (await yash.api.groups()).find((g) => g.name === 'Office')!;
    await joinAs(yash, office.id, dev, 'Dev');
    expect(await dev.api.friends()).toEqual({ people: [], kept: [], hidden: [] });
  });

  test('a double tap answers the one question it was made on, not the next one too', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Trek', people: ['Priya', 'Dev'] });
        await api.seedGroup({ name: 'Office', people: ['Priya', 'Dev'] });
      },
    });
    const { page } = yash;
    await tab(page, 'Friends');
    const question = page.getByRole('heading', { name: /^Same .+\?$/ });
    const first = await question.textContent();
    await button(page, 'Same person').dblclick({ delay: 40 });
    await expect(question).not.toHaveText(first!);
    // Longer than the answer takes.
    await page.waitForTimeout(1_000);
    await expect(question).toBeVisible();
    expect((await yash.api.friends()).people).toHaveLength(1);
    await button(page, 'Different').click();
    await expect(question).toHaveCount(0);
  });

  test('nor does a tap made while the answer was on its way, however long that took', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Trek', people: ['Priya', 'Dev'] });
        await api.seedGroup({ name: 'Office', people: ['Priya', 'Dev'] });
      },
    });
    const { page } = yash;
    await tab(page, 'Friends');
    const question = page.getByRole('heading', { name: /^Same .+\?$/ });
    const first = await question.textContent();
    const at = (await button(page, 'Same person').boundingBox())!;
    const press = () => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    const answer = await heldUp(page, /\/me\/friends$/);
    await press();
    await page.waitForTimeout(800);
    answer();
    // As the next question comes up, where the first one was.
    await expect(question).not.toHaveText(first!);
    await press();
    await page.waitForTimeout(1_000);
    await expect(question).toBeVisible();
    expect((await yash.api.friends()).people).toHaveLength(1);
  });

  test('the menu on a friend’s page goes by keyboard too, and on a click beside the app', async ({ person }) => {
    const { page } = await person('Yash');
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await page.setViewportSize({ width: 1280, height: 800 });
    const more = page.getByRole('button', { name: 'More', exact: true });
    const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
    // The form keeps the focus until it has gone.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(item('Share link')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item('Hide')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem')).toHaveCount(0);
    await expect(more).toBeFocused();
    await more.click();
    await expect(item('Hide')).toBeVisible();
    await page.mouse.click(40, 500);
    await expect(page.getByRole('menuitem')).toHaveCount(0);
  });

  test('two phones that joined one group as the same person are one friend, wherever else each has joined', async ({ person }) => {
    const { yash, goa } = await twoGroups(person);
    const laptop = await person('Aman');
    const trek = await yash.api.seedGroup({
      name: 'Trek',
      people: ['Aman'],
      spends: [{ description: 'Bus', amount: 100_000, paidBy: 'Yash' }],
    });
    // The laptop is in only the third group so far: nothing says whose it is.
    await joinAs(yash, trek.group.id, laptop, 'Aman');
    const { page } = yash;
    await page.reload();
    await tab(page, 'Friends');
    await expect(page.getByText('Aman', { exact: true })).toHaveCount(2);
    // It joins Goa trip as the Aman who's in it already.
    await joinAs(yash, goa.group.id, laptop, 'Aman');
    await page.reload();
    await tab(page, 'Friends');
    await expect(row(page, 'Aman')).toContainText('₹700');
    await expect(page.getByText('Aman', { exact: true })).toHaveCount(1);
  });

  test('a friend’s page stays on them when they go from one of the groups meanwhile', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        const flat = await api.seedGroup({ name: 'Flat 4B', people: ['Priya'], spends: [{ description: 'Rent', amount: 20_000, paidBy: 'Yash' }] });
        const trek = await api.seedGroup({ name: 'Trek', people: ['Priya', 'Dev'] });
        await api.setFriends([[flat.idOf('Priya'), trek.idOf('Priya')]]);
      },
    });
    const { page } = yash;
    const trek = (await yash.api.groups()).find((g) => g.name === 'Trek')!;
    // The newest group is the one she's first found by.
    await openFriend(page, 'Priya');
    await row(page, 'Trek').click();
    await expect(page.getByText('You, Priya, Dev', { exact: true })).toBeVisible();
    await yash.api.del(`/groups/${trek.id}/members/${(await yash.api.memberNamed(trek.id, 'Priya')).id}`);
    await expect(page.getByText('You, Dev', { exact: true })).toBeVisible(SOON);
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Priya', exact: true })).toBeVisible();
    await expect(page.getByText('Owes you ₹100', { exact: true })).toBeVisible();
    await expect(row(page, 'Trek')).toHaveCount(0);
  });

  test('money paid back for a spend that was then deleted is owed, wherever it’s looked at', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => {
        const { group, expenses, idOf } = await api.seedGroup({ name: 'Goa trip', people: ['Aman'], spends: [{ description: 'Villa', amount: 100_000, paidBy: 'Yash' }] });
        await api.markSettled({ groupId: group.id, fromMemberId: idOf('Aman'), toMemberId: idOf('Yash'), amount: 50_000 });
        await api.del(`/groups/${group.id}/expenses/${expenses[0]!.id}`);
      },
    });
    await expect(row(page, 'Goa trip')).toContainText('you owe');
    await expect(row(page, 'Goa trip')).toContainText('₹500');
    await openFriend(page, 'Aman');
    await expect(page.getByText('You owe ₹500', { exact: true })).toBeVisible();
    await row(page, 'Goa trip').click();
    await expect(groupHeader(page)).toBeVisible();
    await expect(page.getByText('You owe ₹500', { exact: true })).toBeVisible();
    await expect(page.getByText('No expenses yet', { exact: true })).toHaveCount(0);
    // Nothing to list, and the way to what was there.
    await expect(page.getByText('Nothing yet. Add the first one below.', { exact: true })).toBeVisible();
    await expect(button(page, 'See all')).toBeVisible();
    await groupTab(page, 'Settle up');
    await expect(page.getByText('You pay Aman', { exact: true })).toBeVisible();
  });

  test('opens on what the device kept, before the server has answered', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    await tab(page, 'Friends');
    await expect(row(page, 'Aman')).toContainText('₹200');
    await page.route(
      (url) => url.port === String(API_PORT),
      () => {}
    );
    await page.reload();
    await openFriend(page, 'Aman');
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
    await expect(row(page, 'Villa')).toBeVisible();
  });
});

test.describe('just the two of you', () => {
  test('a first spend with somebody new makes them a friend, and no group', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    await tab(page, 'Friends');
    await expect(page.getByText('No friends yet', { exact: true })).toBeVisible();
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
    await expect(row(page, 'Movie')).toContainText('you lent');

    // It's no group of theirs, and Activity says who it was with.
    await tab(page, 'Groups');
    await expect(page.getByText('What are you splitting?', { exact: true })).toBeVisible();
    await expect(page.getByText('Zoya')).toHaveCount(0);
    await tab(page, 'Activity');
    await expect(row(page, 'Movie')).toContainText('Zoya · Added by you');
    await row(page, 'Movie').click();
    await expect(page.getByRole('heading', { name: 'Zoya', exact: true })).toBeVisible();

    const [pair, ...others] = await yash.api.groups();
    expect(others).toEqual([]);
    expect(pair).toMatchObject({ pair: true, name: 'Yash & Zoya', currency: 'INR' });

    // With nothing else to open on, the app opens on Friends.
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Friends', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(row(page, 'Zoya')).toContainText('₹250');
  });

  test('somebody else by a friend’s name is a friend of their own, and nothing is asked', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    await tab(page, 'Friends');
    await addButton(page).click();
    await page.getByPlaceholder('Name', { exact: true }).fill('Aman');
    await sheet(page).getByText('Someone else called “Aman”', { exact: true }).click();
    await fillExpense(page, { description: 'Movie', amount: '500' });
    await saveExpense(page);
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
    await back(page);
    // Two of them now, each with where they're from.
    await expect(page.getByText('Aman', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Just you two', { exact: true })).toBeVisible();
    await expect(page.getByText('Flat 4B', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Same Aman?', exact: true })).toHaveCount(0);
  });

  test('Enter is a friend by their whole name, or somebody new, and never a guess from half of one', async ({ person }) => {
    const { page } = await person('Yash', { seed: async (api) => void (await api.seedGroup({ name: 'Goa trip', people: ['Aman', 'Priya'] })) });
    await tab(page, 'Friends');
    await addButton(page).click();
    const name = page.getByPlaceholder('Name', { exact: true });
    // Half of Aman, and somebody who isn't Priya: both are left to a tap.
    for (const typed of ['Ama', 'Riya']) {
      await name.fill(typed);
      await name.press('Enter');
      await expect(sheet(page).getByText(`Add “${typed}”`, { exact: true })).toBeVisible();
    }
    await name.fill('aman');
    await name.press('Enter');
    await expect(page.getByText('Add expense with', { exact: true })).toBeVisible();
    await fillExpense(page, { description: 'Movie', amount: '300' });
    await saveExpense(page);
    await expect(page.getByRole('heading', { name: 'Aman', exact: true })).toBeVisible();
    await expect(row(page, 'Goa trip')).toBeVisible();
  });

  test('the next one opens in the currency of the last, whichever was started last', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    const [first] = await pairsOf(yash);
    const add = async (currency: string, description: string) => {
      const { pair } = await yash.api.openPair({ currency, memberId: first!.memberIds[1]! });
      const [me, zoya] = pair.group.memberIds as [string, string];
      await yash.api.addExpense({
        groupId: pair.group.id, description, amount: 800, paidByMemberId: me, splitMode: 'equal', parts: [{ memberId: me }, { memberId: zoya }],
      });
    };
    await add('USD', 'Coffee');
    await page.reload();
    await openFriend(page, 'Zoya');
    await button(page, 'Add expense').click();
    await expect(page.getByText('Dollars $', { exact: true })).toBeVisible();
    await back(page);
    await add('INR', 'Tea');
    await page.reload();
    await openFriend(page, 'Zoya');
    await button(page, 'Add expense').click();
    await expect(page.getByText('Rupees ₹', { exact: true })).toBeVisible();
  });

  test('the currency it’s kept in can be changed on the form, and the amount is in that one', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    const start = async () => {
      await tab(page, 'Friends');
      await addButton(page).click();
      await page.getByPlaceholder('Name', { exact: true }).fill('Zoya');
      await sheet(page).getByText('Add “Zoya”', { exact: true }).click();
      await expect(page.getByText('Rupees ₹', { exact: true })).toBeVisible();
    };
    const chip = page.getByRole('button', { name: /^In .*\. Change$/ });
    await start();
    await fillExpense(page, { description: 'Coffee', amount: '12' });
    await chip.click();
    await expect(page.getByText('Dollars $', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Amount in dollars')).toHaveValue('12');
    await saveExpense(page);
    await expect(expenseForm.description(page)).toBeHidden();
    const [pair] = await pairsOf(yash);
    expect(pair!.currency).toBe('USD');
    expect((await yash.api.expenses(pair!.id)).map((e) => [e.amount, e.original])).toEqual([[1200, undefined]]);
  });

  test('with a friend of the user’s own name, the form says which of the two is the user', async ({ person }) => {
    const { page } = await person('Aman');
    await tab(page, 'Friends');
    await addButton(page).click();
    await page.getByPlaceholder('Name', { exact: true }).fill('Aman');
    await sheet(page).getByText('Add “Aman”', { exact: true }).click();
    await expect(expenseForm.paidBy(page, 'Aman (you)')).toBeChecked();
    // Their circle has the letter it has everywhere.
    await expect(page.getByText('A(', { exact: true })).toHaveCount(0);
    await fillExpense(page, { description: 'Chai', amount: '100', paidBy: 'Aman' });
    await saveExpense(page);
    await expect(page.getByText('You owe ₹50', { exact: true })).toBeVisible();
    // The same once it's there, where the two have the names it's kept under.
    await row(page, 'Chai').click();
    await expect(expenseForm.paidBy(page, 'Aman')).toBeChecked();
    await expect(expenseForm.paidBy(page, 'Aman (you)')).not.toBeChecked();
  });

  test('going back from the form leaves nobody behind', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    await tab(page, 'Friends');
    await addButton(page).click();
    await page.getByPlaceholder('Name', { exact: true }).fill('Zoya');
    await page.getByPlaceholder('Name', { exact: true }).press('Enter');
    await expect(page.getByText('Add expense with', { exact: true })).toBeVisible();
    await back(page);
    await expect(page.getByText('No friends yet', { exact: true })).toBeVisible();
    expect(await yash.api.groups()).toEqual([]);
  });

  test('a spend with a friend who has joined shows for both, and either can change it', async ({ person }) => {
    const { yash, aman } = await twoGroups(person);
    await openFriend(yash.page, 'Aman');
    await addButton(yash.page).click();
    await expect(yash.page.getByText('Add expense with', { exact: true })).toBeVisible();
    await fillExpense(yash.page, { description: 'Chai', amount: '100' });
    // However many times Save is tapped, it's saved once.
    await button(yash.page, 'Save').last().dblclick();
    await expect(yash.page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
    await expect(justYouTwo(yash.page)).toContainText('₹50');

    const { page } = aman;
    await page.reload();
    await tab(page, 'Friends');
    await expect(row(page, 'Yash')).toContainText('₹250');
    await openFriend(page, 'Yash');
    await expect(page.getByText('You owe ₹250', { exact: true })).toBeVisible();
    await expect(row(page, 'Chai')).toContainText('you borrowed');
    await tab(page, 'Groups');
    await expect(row(page, 'Goa trip')).toBeVisible();
    await expect(page.getByText('Yash & Aman')).toHaveCount(0);

    // Aman isn't who added it, so it's Yash who puts the amount right.
    await row(yash.page, 'Chai').click();
    await expect(yash.page.getByText('Edit expense with', { exact: true })).toBeVisible();
    await expenseForm.amount(yash.page).fill('300');
    await saveExpense(yash.page, 'Save changes');
    await expect(yash.page.getByText('Owes you ₹350', { exact: true })).toBeVisible();
    await openFriend(page, 'Yash');
    await expect(page.getByText('You owe ₹350', { exact: true })).toBeVisible(SOON);

    const [pair, ...more] = await pairsOf(yash);
    expect(more).toEqual([]);
    expect(await yash.api.expenses(pair!.id)).toHaveLength(1);
    expect((await aman.api.members(pair!.id)).every((m) => m.claimedByUserId)).toBe(true);
  });

  test('both adding the first one at once share the one place', async ({ person }) => {
    const { yash, aman } = await twoGroups(person);
    for (const [who, other, description] of [[yash, 'Aman', 'Chai'], [aman, 'Yash', 'Samosa']] as const) {
      await openFriend(who.page, other);
      await addButton(who.page).click();
      await fillExpense(who.page, { description, amount: '100' });
    }
    await Promise.all([saveExpense(yash.page), saveExpense(aman.page)]);
    for (const { page } of [yash, aman]) {
      await expect(row(page, 'Chai')).toBeVisible(SOON);
      await expect(row(page, 'Samosa')).toBeVisible(SOON);
    }
    const [pair, ...more] = await pairsOf(yash);
    expect(more).toEqual([]);
    expect((await pairsOf(aman)).map((g) => g.id)).toEqual([pair!.id]);
    expect(await yash.api.expenses(pair!.id)).toHaveLength(2);
  });

  test('with no connection the first one stays on the form until it can be saved', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    const pairs = (url: URL) => url.port === String(API_PORT) && url.pathname === '/pairs';
    await page.route(pairs, (route) => route.abort());
    await tab(page, 'Friends');
    await addButton(page).click();
    await page.getByPlaceholder('Name', { exact: true }).fill('Zoya');
    await button(page, 'Add “Zoya”').click();
    await fillExpense(page, { description: 'Movie', amount: '500' });
    await saveExpense(page);
    await expect(page.getByText(/Couldn’t reach|connection/i).first()).toBeVisible();
    await expect(expenseForm.description(page)).toHaveValue('Movie');
    await page.unroute(pairs);
    await saveExpense(page);
    await expect(page.getByRole('heading', { name: 'Zoya', exact: true })).toBeVisible();
    await expect(row(page, 'Movie')).toContainText('₹250');
    expect(await pairsOf(yash)).toHaveLength(1);
  });

  test('nor is it lost on Split by item, which says why it didn’t save', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    const pairs = (url: URL) => url.port === String(API_PORT) && url.pathname === '/pairs';
    await page.route(pairs, (route) => route.abort());
    await tab(page, 'Friends');
    await addButton(page).click();
    await page.getByPlaceholder('Name', { exact: true }).fill('Zoya');
    await button(page, 'Add “Zoya”').click();
    await expenseForm.description(page).fill('Lunch');
    await button(page, 'Split by item').click();
    await page.getByRole('textbox', { name: 'Item 1', exact: true }).fill('Thali');
    await page.getByRole('textbox', { name: 'Price of Thali', exact: true }).fill('640');
    const had = page.getByRole('checkbox', { name: 'Zoya had Thali', exact: true });
    await had.click();
    const why = page.getByText(/Couldn’t reach|connection/i).first();
    await button(page, 'Save ₹640').click();
    await expect(why).toBeVisible();
    // Until something is changed. What was there still is.
    await page.getByRole('checkbox', { name: 'Yash had Thali', exact: true }).click();
    await expect(why).toHaveCount(0);
    await expect(had).toHaveAttribute('aria-checked', 'true');
    await page.unroute(pairs);
    await button(page, 'Save ₹640').click();
    await expect(page.getByRole('heading', { name: 'Zoya', exact: true })).toBeVisible();
    await expect(row(page, 'Lunch')).toContainText('₹320');
    expect(await pairsOf(yash)).toHaveLength(1);
  });

  test('while the first one is being saved the form stays up, and then it’s their page', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    const answer = await heldUp(page, /^\/pairs$/);
    await tab(page, 'Friends');
    await addButton(page).click();
    await page.getByPlaceholder('Name', { exact: true }).fill('Zoya');
    await button(page, 'Add “Zoya”').click();
    await fillExpense(page, { description: 'Movie', amount: '500' });
    await saveExpense(page);
    // It can't be taken back by now, so neither way out says it has been.
    const close = page.getByRole('button', { name: 'Close without saving', exact: true });
    await expect(close).toHaveAttribute('aria-disabled', 'true');
    await close.click({ force: true });
    await page.goBack();
    await expect(expenseForm.description(page)).toHaveValue('Movie');
    answer();
    await expect(page.getByRole('heading', { name: 'Zoya', exact: true })).toBeVisible();
    await expect(row(page, 'Movie')).toContainText('₹250');
    await back(page);
    await expect(row(page, 'Zoya')).toContainText('₹250');
    expect(await pairsOf(yash)).toHaveLength(1);
  });

  /** Each of the two starts one without seeing the other's: ₹50 for chai in Yash's, less ₹20 for samosas in Aman's. */
  async function startedApart(person: (name: string) => Promise<Person>) {
    const { yash, aman, goa } = await twoGroups(person);
    // Yash's is with the Aman who hadn't joined yet: he finds none, and starts another. Yash's next lets him into that too.
    const ghost = await yash.api.seedGroup({ name: 'Office', people: ['Aman'] });
    await yash.api.setFriends([[goa.idOf('Aman'), ghost.idOf('Aman')]]);
    const mine = (await yash.api.openPair({ currency: 'INR', name: 'Aman' })).pair;
    const his = (await aman.api.openPair({ currency: 'INR', memberId: goa.idOf('Yash') })).pair;
    const them = mine.members.find((m) => m.displayName === 'Aman')!.id;
    await yash.api.setFriends([[goa.idOf('Aman'), ghost.idOf('Aman'), them]]);
    const spend = (api: Person['api'], { group: { id }, members }: typeof mine, by: string, amount: number, description: string) =>
      api.addExpense({
        groupId: id,
        description,
        amount,
        paidByMemberId: members.find((m) => m.displayName === by)!.id,
        splitMode: 'equal',
        parts: members.map((m) => ({ memberId: m.id })),
      });
    await spend(yash.api, mine, 'Yash', 10_000, 'Chai');
    await spend(aman.api, his, 'Aman', 4_000, 'Samosa');
    await yash.page.reload();
    await openFriend(yash.page, 'Aman');
    return yash;
  }

  test('two that were started apart, one by each of them, are one line, and each has its link', async ({ person }) => {
    const { page } = await startedApart(person);
    await expect(justYouTwo(page)).toContainText('₹30');
    await expect(page.getByText('Owes you ₹230', { exact: true })).toBeVisible();
    await menu(page, 'Share link');
    const url = sheet(page).getByText(/\/g\/[A-Za-z0-9_-]+$/);
    await expect(url).toBeVisible();
    const one = await url.textContent();
    await sheet(page).getByRole('radio', { name: 'Rupees 2', exact: true }).click();
    await expect(url).not.toHaveText(one!);
    await expect(sheet(page).getByRole('radio', { checked: true })).toHaveCount(1);
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    // Asked where it's a different Aman, each is a place of its own, told from the other the same way.
    await menu(page, 'Not the same person');
    await expect(sheet(page).getByText('Just you two', { exact: true })).toHaveCount(2);
    await expect(sheet(page).getByText('Rupees', { exact: true })).toHaveCount(1);
    await expect(sheet(page).getByText('Rupees 2', { exact: true })).toHaveCount(1);
  });

  test('and one place wherever what’s owed is listed: the reminder, and what was settled', async ({ person }) => {
    const yash = await startedApart(person);
    const { page } = yash;
    await yash.api.setUpiId('yash@okaxis');
    await page.reload();
    await openFriend(page, 'Aman');
    await button(page, 'Settle up').click();
    await expect(breakdownRow(sheet(page), 'Just you two')).toContainText('₹30');
    await button(sheet(page), 'Remind Aman').click();
    await expect(
      sheet(page).getByText(
        'Hey Aman, you owe me ₹230 in all: ₹300 for Goa trip and ₹30 between us, less ₹100 I owe you. Pay me back whenever you get a sec.'
      )
    ).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await button(page, 'Settle up').click();
    await button(sheet(page), 'Mark as settled').click();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
    const paid = row(page, 'Aman settled with you');
    await expect(paid.getByText('Flat 4B, Goa trip, Just you two', { exact: true })).toBeVisible();
    await paid.click();
    await expect(sheet(page).getByText('Just you two', { exact: true })).toHaveCount(1);
    await expect(breakdownRow(sheet(page), 'Just you two')).toContainText('₹30');
  });

  test('its link says only what’s so for whoever gets it: to pay, if they owe something', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    /** The whole message, which More copies where there's no share sheet. */
    const message = async () => {
      await menu(page, 'Share link');
      await button(sheet(page), 'More').click();
      await expect(sheets(page)).toHaveCount(0);
      return clipboard(page);
    };
    expect(await message()).toMatch(
      /^Here’s what we’ve split, just the two of us\. See what you owe and pay it, no app needed\. To join, tap Join there: http/
    );
    const [pair] = await pairsOf(yash);
    const [me, zoya] = pair!.memberIds as [string, string];
    await yash.api.addExpense({
      groupId: pair!.id,
      description: 'Dinner',
      amount: 90_000,
      paidByMemberId: zoya,
      splitMode: 'equal',
      parts: [{ memberId: me }, { memberId: zoya }],
    });
    await expect(page.getByText('You owe ₹200', { exact: true })).toBeVisible(SOON);
    expect(await message()).toMatch(/^Here’s what we’ve split, just the two of us\. See it all, no app needed\. To join/);
  });

  test('its link turned off opens nothing, and sharing again makes another', async ({ person, device }) => {
    const { page } = await person('Yash');
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    const link = sheet(page).getByText(/\/g\/[A-Za-z0-9_-]+$/);
    await menu(page, 'Share link');
    const old = (await link.textContent())!.trim();
    await button(sheet(page), 'Turn off the link').click();
    await button(sheet(page), 'Yes, turn it off').click();
    await expect(page.getByText('Link turned off', { exact: true })).toBeVisible();
    await expect(sheets(page)).toHaveCount(0);

    const guest = await device();
    await guest.page.goto(new URL(old).pathname);
    await expect(guest.page.getByText('This link is no longer valid.')).toBeVisible();

    await menu(page, 'Share link');
    const fresh = (await link.textContent())!.trim();
    expect(fresh).not.toBe(old);
    await guest.page.goto(new URL(fresh).pathname);
    await expect(guest.page.getByText('Movie', { exact: true })).toBeVisible();
  });

  test('a payment in it can be undone, with no word of a history it doesn’t have', async ({ person }) => {
    const { page } = await person('Yash');
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await button(page, 'Settle up').click();
    await button(sheet(page), 'Mark as settled').click();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
    await row(page, 'Zoya settled with you').click();
    await button(sheet(page), 'Undo payment').click();
    await expect(sheet(page).getByText('What it paid will be owed again.', { exact: true })).toBeVisible();
    await button(sheet(page), 'Yes, undo it').click();
    await button(sheet(page), 'Close').click();
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
  });

  test('hidden, it’s out of what’s owed, and back when it’s shown again; the friend keeps it all along', async ({ person }) => {
    const { yash, aman } = await twoGroups(person);
    const { page } = yash;
    await addWith(page, 'Aman', { description: 'Chai', amount: '100' });
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
    await menu(page, 'Hide “Just you two”');
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
    await expect(page.getByText('Chai', { exact: true })).toHaveCount(0);
    await page.reload();
    await openFriend(page, 'Aman');
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
    await openFriend(aman.page, 'Yash');
    await expect(row(aman.page, 'Chai')).toBeVisible(SOON);
    await menu(page, 'Show “Just you two”');
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();

    // With nothing else shared, hiding it takes them off the list, to where they can be found again.
    await back(page);
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await menu(page, 'Hide');
    await expect(row(page, 'Aman')).toBeVisible();
    await expect(page.getByText('Zoya', { exact: true })).toHaveCount(0);
    await button(page, 'Hidden').last().click();
    await page.getByRole('button', { name: 'Show Zoya', exact: true }).click();
    await expect(row(page, 'Zoya')).toContainText('₹250');
  });

  test('can’t be hidden with a spend in it that didn’t save, which would be nowhere to be seen', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    await addWith(page, 'Aman', { description: 'Chai', amount: '100' });
    await expect.poll(async () => (await yash.api.expenses((await pairsOf(yash))[0]!.id)).length).toBe(1);
    const spends = (url: URL) => url.port === String(API_PORT) && /\/expenses$/.test(url.pathname);
    await page.route(spends, (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 400, json: { code: 'invalid_input', message: 'That isn’t right.' }, headers: { 'access-control-allow-origin': '*' } })
        : route.continue()
    );
    await button(page, 'Add expense').click();
    await fillExpense(page, { description: 'Samosa', amount: '60' });
    await saveExpense(page);
    await expect(page.getByText(/Not saved\./)).toBeVisible();
    await menu(page, 'Hide “Just you two”');
    await expect(page.getByText('Try again or delete what isn’t saved first.', { exact: true })).toBeVisible();
    await expect(page.getByText(/Not saved\./)).toBeVisible();
    expect((await yash.api.friends()).hidden).toEqual([]);

    await page.getByRole('button', { name: 'Delete Samosa', exact: true }).click();
    await menu(page, 'Hide “Just you two”');
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
    await expect(justYouTwo(page)).toHaveCount(0);
  });

  test('hidden, and then opened by its link, it’s back in sight', async ({ person }) => {
    const { page } = await person('Yash');
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await menu(page, 'Share link');
    const link = (await sheet(page).getByText(/\/g\/[A-Za-z0-9_-]+$/).textContent())!.trim();
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await menu(page, 'Hide');
    await expect(row(page, 'Zoya')).toBeHidden();
    await page.goto(new URL(link).pathname);
    await button(page, 'Join').click();
    await expect(page.getByRole('heading', { name: 'Zoya', exact: true })).toBeVisible();
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
  });

  test('hidden on another device a moment ago, its link still brings it back in sight', async ({ person }) => {
    const yash = await person('Yash');
    const { page } = yash;
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await menu(page, 'Share link');
    const link = (await sheet(page).getByText(/\/g\/[A-Za-z0-9_-]+$/).textContent())!.trim();
    // The app opens on its own copy, from before it was hidden, and is on the page before it hears otherwise.
    const answer = await heldUp(page, /\/sync$/);
    await yash.api.hidePair((await pairsOf(yash))[0]!.id, true);
    await page.goto(new URL(link).pathname);
    await button(page, 'Join').click();
    await expect(page.getByRole('heading', { name: 'Zoya', exact: true })).toBeVisible();
    answer();
    await expect.poll(async () => (await yash.api.friends()).hidden).toEqual([]);
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
  });

  test('hiding it moves nobody who has gone on to something else by the time it’s done', async ({ person }) => {
    const yash = await person('Yash', { seed: async (api) => void (await api.seedGroup({ name: 'Goa trip', people: ['Riya'] })) });
    const { page } = yash;
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    const answer = await heldUp(page, /\/hidden$/);
    await menu(page, 'Hide');
    await back(page);
    await tab(page, 'Groups');
    await openGroup(page, 'Goa trip');
    await button(page, 'Add expense').click();
    await expenseForm.amount(page).fill('90');
    answer();
    await expect(page.getByText('Hidden', { exact: true })).toBeVisible();
    await expect(expenseForm.amount(page)).toHaveValue('90');
    expect((await yash.api.friends()).hidden).toHaveLength(1);
  });

  test('hidden again after the first time’s answer was lost, it stays hidden', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    await addWith(page, 'Aman', { description: 'Chai', amount: '100' });
    await answerLost(page, /\/hidden$/);
    await menu(page, 'Hide “Just you two”');
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible(SOON);
    await menu(page, 'Show “Just you two”');
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
    await menu(page, 'Hide “Just you two”');
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
    expect((await yash.api.friends()).hidden).toEqual((await pairsOf(yash)).map((g) => g.id));
  });

  test('hidden from another of the user’s devices with its link up, the sheet goes and the page stays', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    await addWith(page, 'Aman', { description: 'Chai', amount: '100' });
    await menu(page, 'Share link');
    await expect(sheet(page).getByText(/\/g\/[A-Za-z0-9_-]+$/)).toBeVisible();
    const [pair] = await pairsOf(yash);
    await yash.api.hidePair(pair!.id, true);
    await expect(sheets(page)).toHaveCount(0, SOON);
    await expect(page.getByText('Owes you ₹200', { exact: true })).toBeVisible();
  });

  test('its link not sent after all, the sheet stays up for another way', async ({ person }) => {
    const { page } = await person('Yash', { shareSheet: 'dismissed' });
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await menu(page, 'Share link');
    await button(sheet(page), 'More').click();
    await expect(sheet(page).getByText('Not sent.', { exact: true })).toBeVisible();
    await button(sheet(page), 'Copy').click();
    await expect(page.getByText('Copied. Paste it into any chat.', { exact: true })).toBeVisible();
    await expect(sheets(page)).toHaveCount(0);
  });

  test('and so does a reminder', async ({ person }) => {
    const { yash } = await twoGroups((name) => person(name, { shareSheet: 'dismissed' }));
    const { page } = yash;
    await yash.api.setUpiId('yash@okaxis');
    await page.reload();
    await openFriend(page, 'Aman');
    await button(page, 'Settle up').click();
    await button(sheet(page), 'Remind Aman').click();
    await button(sheet(page), 'More').click();
    await expect(sheet(page).getByText('Not sent.', { exact: true })).toBeVisible();
    await button(sheet(page), 'Copy').click();
    await expect(page.getByText('Copied. Paste it into any chat.', { exact: true })).toBeVisible();
    await expect(sheets(page)).toHaveCount(0);
  });

  test('its link lets them in as the name they are, on a device that has nothing', async ({ person, device }) => {
    const yash = await person('Yash');
    await addWith(yash.page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    await menu(yash.page, 'Share link');
    const url = yash.page.getByText(/\/g\/[A-Za-z0-9_-]+$/);
    await expect(url).toBeVisible();
    const link = new URL((await url.textContent())!.trim());

    const { page } = await device({ toured: false, tips: false, getPaidDone: false });
    await page.goto(link.pathname);
    await expect(page.getByText('Movie', { exact: true })).toBeVisible();
    await button(page, 'Join').click();
    await sayName(page, 'Zoya');
    // It could be either of them, on another phone. Nothing is picked for them, and nobody else can be added.
    await expect(page.getByRole('radio')).toHaveCount(2);
    await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
    await page.getByRole('radio', { name: /Zoya/ }).click();
    await button(page, 'Join as Zoya').click();
    await skipTour(page);
    await expect(row(page, 'Yash')).toContainText('₹250');
    await expect(row(page, 'Yash')).toContainText('you owe');
    const [pair] = await pairsOf(yash);
    expect((await yash.api.members(pair!.id)).filter((m) => m.claimedByUserId)).toHaveLength(2);
  });
});

test.describe('settling up', () => {
  /** Two groups, and ₹50 for chai: Aman owes Yash ₹250 in all, in three places. */
  async function threePlaces(person: (name: string) => Promise<Person>) {
    const both = await twoGroups(person);
    await addWith(both.yash.page, 'Aman', { description: 'Chai', amount: '100' });
    await expect(both.yash.page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
    return both;
  }

  test('all of it goes as one payment, for both of them, and one undo brings it all back', async ({ person }) => {
    const { yash, aman, goa, flat } = await threePlaces(person);
    const { page } = yash;
    await button(page, 'Settle up').click();
    const settle = sheet(page);
    await expect(settle.getByText('Aman owes you ₹250', { exact: true })).toBeVisible();
    await expect(breakdownRow(settle, 'Goa trip')).toContainText('₹300');
    await expect(breakdownRow(settle, 'Flat 4B')).toContainText('−₹100');
    await expect(breakdownRow(settle, 'Just you two')).toContainText('₹50');
    await expect(breakdownRow(settle, 'In all')).toContainText('₹250');
    await button(settle, 'Mark as settled').dblclick();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
    const paid = row(page, 'Aman settled with you');
    await expect(paid).toContainText('Flat 4B, Goa trip, Just you two');
    await expect(paid).toContainText('₹250');

    // The same for Aman, and nothing left in either group.
    await openFriend(aman.page, 'Yash');
    await expect(aman.page.getByText('All square', { exact: true })).toBeVisible(SOON);
    // As one payment once Aman's phone has heard of the chai too, and what it's in.
    await expect(row(aman.page, 'You settled with Yash')).toContainText('₹250', SOON);
    const [pair] = await pairsOf(yash);
    const places = [goa.group.id, flat.group.id, pair!.id];
    const parts = (await Promise.all(places.map((id) => yash.api.settlements(id)))).flat();
    expect(parts).toHaveLength(3);
    expect(new Set(parts.map((s) => s.batchId)).size).toBe(1);
    expect(parts.map((s) => s.batchOf)).toEqual([3, 3, 3]);

    // In a group's own history it's that group's part, and says it was one of several.
    await goToGroup(aman.page, 'Goa trip');
    await button(aman.page, 'See all').click();
    await aman.page.getByRole('button', { name: /^Aman settled with Yash/ }).click();
    await expect(sheet(aman.page).getByText('₹300', { exact: true })).toBeVisible();
    await expect(breakdownRow(sheet(aman.page), 'Settled together')).toContainText('₹250 in all');

    // Undone from the friend's page: every part of it, in one go.
    await paid.click();
    await expect(sheet(page).getByText('₹250', { exact: true })).toBeVisible();
    await button(sheet(page), 'Undo payment').click();
    await expect(
      sheet(page).getByText('Everything settled together will be owed again, in Flat 4B, Goa trip and Just you two.')
    ).toBeVisible();
    await button(sheet(page), 'Yes, undo it').click();
    await expect(sheet(page).getByText('This was undone, so it no longer counts. What it paid is owed again.')).toBeVisible();
    await button(sheet(page), 'Close').click();
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();
    for (const id of places) {
      expect((await yash.api.settlements(id)).map((s) => s.status)).toEqual(['undone']);
      expect(await aman.api.debts(id)).toHaveLength(id === goa.group.id ? 3 : 1);
    }
  });

  test('two debts that come to the same are cleared with nobody paying', async ({ person }) => {
    const { yash, flat } = await twoGroups(person);
    const [me, aman] = flat.group.memberIds as [string, string];
    await yash.api.addExpense({
      groupId: flat.group.id,
      description: 'Deposit',
      amount: 40_000,
      paidByMemberId: aman,
      splitMode: 'equal',
      parts: [{ memberId: me }, { memberId: aman }],
    });
    const { page } = yash;
    await page.reload();
    await openFriend(page, 'Aman');
    await button(page, 'Settle up').click();
    await expect(sheet(page).getByText('You and Aman are even', { exact: true })).toBeVisible();
    await expect(sheet(page).getByText(/UPI/)).toHaveCount(0);
    await button(sheet(page), 'Mark as settled').click();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
    for (const g of await yash.api.groups()) expect((await yash.api.settlements(g.id)).map((s) => s.status)).toEqual(['manually_confirmed']);
  });

  test('with some of it hidden since, each part that shows opens as itself', async ({ person }) => {
    const { yash } = await threePlaces(person);
    const { page } = yash;
    await button(page, 'Settle up').click();
    await button(sheet(page), 'Mark as settled').click();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
    await menu(page, 'Hide “Just you two”');
    // What was paid in all can't be told from these two, and one of them went the other way.
    await expect(row(page, 'Aman settled with you')).toContainText('₹300');
    await row(page, 'You settled with Aman').click();
    await expect(sheet(page).getByText('Yash settled with Aman', { exact: true })).toBeVisible();
    await expect(sheet(page).getByText('₹100', { exact: true })).toBeVisible();
    await expect(breakdownRow(sheet(page), 'Settled together')).toContainText('₹250 in all, from Aman');
  });

  test('by UPI, whoever owes pays the difference, once', async ({ person }) => {
    const { yash, aman, goa, flat } = await twoGroups(person);
    await yash.api.setUpiId('yash@okaxis');
    const { page } = aman;
    await page.reload();
    await openFriend(page, 'Yash');
    await button(page, 'Settle up').click();
    await expect(sheet(page).getByText('Pay Yash', { exact: true })).toBeVisible();
    await expect(breakdownRow(sheet(page), 'Flat 4B')).toContainText('−₹100');
    await button(sheet(page), 'Pay by UPI').click();
    await expect(sheet(page).getByText('yash@okaxis')).toBeVisible();
    await expect(sheet(page).getByText('₹200', { exact: true })).toBeVisible();
    await button(sheet(page), 'I’ve paid').click();
    await expect(sheet(page).getByText('₹200 to Yash is settled. Yash has nothing to confirm.')).toBeVisible();
    await button(sheet(page), 'Done').click();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();

    const [[there], [here]] = [await aman.api.settlements(goa.group.id), await aman.api.settlements(flat.group.id)];
    expect(there).toMatchObject({ rail: 'upi', amount: 30_000, upi: { byPayer: true } });
    // What Yash owed was taken off, and never moved.
    expect(here).toMatchObject({ rail: 'manual', amount: 10_000, batchId: there!.batchId });
  });

  test('paid by UPI, it’s kept once and in full, though what’s owed changed while they were paying', async ({ person }) => {
    const { yash, aman, goa, flat } = await twoGroups(person);
    await yash.api.setUpiId('yash@okaxis');
    const { page } = aman;
    const goToPay = async () => {
      await page.reload();
      await openFriend(page, 'Yash');
      await button(page, 'Settle up').click();
      await button(sheet(page), 'Pay by UPI').click();
      await expect(sheet(page).getByText('yash@okaxis')).toBeVisible();
    };
    // Yash sees the money come in, and marks it settled in Goa trip before Aman is back in the app.
    await goToPay();
    await expect(sheet(page).getByText('₹200', { exact: true })).toBeVisible();
    await yash.api.markSettled({ groupId: goa.group.id, fromMemberId: goa.idOf('Aman'), toMemberId: goa.idOf('Yash'), amount: 30_000 });
    await button(sheet(page), 'I’ve paid').click();
    await expect(sheet(page).getByText(/^₹200 to Yash is settled\./)).toBeVisible();
    await button(sheet(page), 'Done').click();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
    expect((await aman.api.settlements(goa.group.id)).map((s) => [s.rail, s.amount])).toEqual([['manual', 30_000]]);
    expect((await aman.api.settlements(flat.group.id)).map((s) => [s.rail, s.amount])).toEqual([['manual', 10_000]]);

    // The next time, the spend it was for is taken out. The money has gone, so it's owed back.
    const cab = await yash.api.addExpense({
      groupId: goa.group.id,
      description: 'Cab',
      amount: 5_000,
      paidByMemberId: goa.idOf('Yash'),
      splitMode: 'equal',
      parts: [{ memberId: goa.idOf('Aman') }],
    });
    await goToPay();
    await expect(sheet(page).getByText('₹50', { exact: true })).toBeVisible();
    await yash.api.del(`/groups/${goa.group.id}/expenses/${cab.id}`);
    await button(sheet(page), 'I’ve paid').click();
    await expect(sheet(page).getByText('₹50 to Yash is settled. Yash has nothing to confirm.')).toBeVisible();
    await button(sheet(page), 'Done').click();
    await expect(page.getByText('Owes you ₹50', { exact: true })).toBeVisible();
  });

  test('what’s owed having changed before they pay by UPI, it says so and no money goes', async ({ person }) => {
    const { yash, aman, goa } = await twoGroups(person);
    await yash.api.setUpiId('yash@okaxis');
    const { page } = aman;
    await page.reload();
    await openFriend(page, 'Yash');
    // Aman gave Yash ₹120 in cash, and this phone hasn't heard that Yash put it in.
    await yash.api.markSettled({ groupId: goa.group.id, fromMemberId: goa.idOf('Aman'), toMemberId: goa.idOf('Yash'), amount: 12_000 });
    await button(page, 'Settle up').click();
    await expect(breakdownRow(sheet(page), 'In all')).toContainText('₹200');
    await expect(page.getByText('You owe ₹80', { exact: true })).toBeVisible(SOON);
    await button(sheet(page), 'Pay by UPI').click();
    await expect(sheet(page).getByText('What you owe has changed. Close this and try again.')).toBeVisible();
    await expect(sheet(page).getByText('yash@okaxis')).toHaveCount(0);
    await closeSheet(page);
    await button(page, 'Settle up').click();
    await button(sheet(page), 'Pay by UPI').click();
    await expect(sheet(page).getByText('yash@okaxis')).toBeVisible();
    await expect(sheet(page).getByText('₹80', { exact: true })).toBeVisible();
  });

  test('with one debt it’s as its group settles it, part of it too', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Trek', people: ['Priya'], spends: [{ description: 'Bus', amount: 40_000, paidBy: 'Yash' }] });
      },
    });
    const { page } = yash;
    await openFriend(page, 'Priya');
    await button(page, 'Settle up').click();
    await expect(sheet(page).getByText('How much did Priya pay you?', { exact: true })).toBeVisible();
    await button(sheet(page), 'Part of it').click();
    await sheet(page).getByLabel('How much, in rupees').fill('50');
    await button(sheet(page), 'Mark as settled').click();
    await expect(page.getByText('Owes you ₹150', { exact: true })).toBeVisible();
    await expect(row(page, 'Priya settled with you')).toContainText('₹50');
  });

  test('something changed meanwhile: nothing is settled, and it says so', async ({ person }) => {
    const { yash, aman, goa, flat } = await threePlaces(person);
    const { page } = yash;
    await button(page, 'Settle up').click();
    await expect(sheet(page).getByText('Aman owes you ₹250', { exact: true })).toBeVisible();
    await aman.api.markSettled({
      groupId: flat.group.id,
      fromMemberId: flat.idOf('Yash'),
      toMemberId: flat.idOf('Aman'),
      amount: 10_000,
    });
    await button(sheet(page), 'Mark as settled').click();
    await expect(sheet(page).getByText('What you owe each other has changed. Close this and try again.')).toBeVisible();
    expect(await yash.api.settlements(goa.group.id)).toEqual([]);
    // Closed and opened again, it's what's owed now.
    await button(sheet(page), 'Cancel').click();
    await expect(page.getByText('Owes you ₹350', { exact: true })).toBeVisible(SOON);
    await button(page, 'Settle up').click();
    await button(sheet(page), 'Mark as settled').click();
    await expect(page.getByText('All square', { exact: true })).toBeVisible();
  });
});

test.describe('putting friends in a group', () => {
  test('New group offers them, and whoever is picked is the same friend there', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    await tab(page, 'Groups');
    await button(page, 'New group').click();
    await page.getByPlaceholder('Name your group').fill('Trek');
    await page.getByRole('button', { name: 'Add Aman', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Add Aman', exact: true })).toHaveCount(0);
    await button(page, 'Create').click();
    await expect(groupHeader(page)).toBeVisible();
    // Said to the server behind it, a moment later.
    await expect.poll(async () => (await yash.api.friends()).people.length).toBe(1);
    await openFriend(page, 'Aman');
    await expect(row(page, 'Trek')).toBeVisible();
    await back(page);
    await expect(page.getByText('Aman', { exact: true })).toHaveCount(1);
  });

  test('a double tap adds only the one that was tapped, though the rest move up under it', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => void (await api.seedGroup({ name: 'Office', people: ['Aman', 'Riya', 'Kabir', 'Zoya', 'Dev', 'Neha'] })),
    });
    await button(page, 'New group').click();
    await page.getByPlaceholder('Name your group').fill('Trek');
    const chips = page.getByRole('button', { name: /^Add (Aman|Riya|Kabir|Zoya|Dev|Neha)$/ });
    await expect(chips).toHaveCount(6);
    const middles = async () =>
      (await Promise.all((await chips.all()).map((chip) => chip.boundingBox()))).map(
        (box) => [box!.x + box!.width / 2, box!.y + box!.height / 2] as const
      );
    const removes = page.getByRole('button', { name: /^Remove / });
    // The lowest chip: adding a name pushes the row above it down to where this one is.
    const at = (await middles()).reduce((low, chip) => (chip[1] > low[1] ? chip : low));
    await page.mouse.click(...at);
    await page.waitForTimeout(80);
    await page.mouse.click(...at);
    await expect(removes).toHaveCount(1);
    await expect(chips).toHaveCount(5);
    // One somewhere else is another friend, however soon after. The furthest: how the rest wrap is
    // up to the font, and with some of them the lowest is in the same place again.
    const away = (chip: readonly [number, number]) => Math.hypot(chip[0] - at[0], chip[1] - at[1]);
    await page.mouse.click(...(await middles()).reduce((far, chip) => (away(chip) > away(far) ? chip : far)));
    await expect(removes).toHaveCount(2);
  });

  test('Add people offers whoever isn’t in the group yet, and typing narrows it', async ({ person }) => {
    const yash = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Aman', 'Riya'] });
        await api.seedGroup({ name: 'Flat 4B', people: ['Aman'] });
      },
    });
    const { page } = yash;
    // Two friends called Aman, as far as the app knows; only Riya can't already be in the flat.
    await tab(page, 'Friends');
    await button(page, 'Same person').click();
    await tab(page, 'Groups');
    await openGroup(page, 'Flat 4B');
    await openPeople(page);
    const chips = sheet(page).getByRole('button', { name: /^Add (Aman|Riya)/ });
    await expect(chips).toHaveCount(1);
    await sheet(page).getByRole('button', { name: 'Add Riya', exact: true }).click();
    await expect(chips).toHaveCount(0);
    const flat = (await yash.api.groups()).find((g) => g.name === 'Flat 4B')!;
    await expect.poll(async () => (await yash.api.members(flat.id)).map((m) => m.displayName)).toContain('Riya');
  });
});

test.describe('the one-time tour', () => {
  const tour = (page: Page) => page.getByRole('dialog', { name: 'Friends', exact: true });
  /** Up, and pointing at something. */
  const upOn = async (page: Page, title: string) => {
    await expect(tour(page).getByText(title, { exact: true })).toBeVisible();
    await expect(page.locator('[data-coach="spotlight"]')).toBeVisible();
  };
  const kept = (page: Page) => page.evaluate(() => localStorage.getItem('sattle.tips'));
  const WELCOME_TOUR = 'Split bills without the maths';
  /** Someone who's had the app since before Friends, and been shown all it had. */
  const before = ['contactUs', 'donate', 'reportBug', 'splitTour', 'statsButton', 'statsTour'] as const;

  const withAFriend = { seed: async (api: Person['api']) => void (await api.seedGroup({ name: 'Goa trip', people: ['Riya'] })) };

  test('someone who had the app already gets it once, and never the welcome tour again', async ({ person }) => {
    const { page } = await person('Yash', { tips: before, ...withAFriend });
    await upOn(page, 'Friends');
    await expect(tour(page).getByText('1 of 2', { exact: true })).toBeVisible();
    await expect(page.getByText(WELCOME_TOUR)).toHaveCount(0);
    await tour(page).getByRole('button', { name: 'Next tip', exact: true }).click();
    await upOn(page, 'Just you two');
    await expect(tour(page).getByText('2 of 2', { exact: true })).toBeVisible();
    // It isn't seen until it's over.
    expect(await kept(page)).not.toBe(TIPS_SEEN);
    await tour(page).getByRole('button', { name: 'Got it', exact: true }).click();
    await expect(tour(page)).toHaveCount(0);
    expect(await kept(page)).toBe(TIPS_SEEN);
    await page.reload();
    await expect(row(page, 'Goa trip')).toBeVisible();
    // Longer than it takes to go up.
    await page.waitForTimeout(1_200);
    await expect(tour(page)).toHaveCount(0);
    await expect(page.getByText(WELCOME_TOUR)).toHaveCount(0);
  });

  test('taps through the spotlight walk it: the tab, then the button', async ({ person }) => {
    const { page } = await person('Yash', { tips: before, ...withAFriend });
    await upOn(page, 'Friends');
    await page.getByRole('tab', { name: 'Friends', exact: true }).click();
    await upOn(page, 'Just you two');
    await addButton(page).click();
    await expect(tour(page)).toHaveCount(0);
    await expect(sheet(page).getByText('Add expense with', { exact: true })).toBeVisible();
    expect(await kept(page)).toBe(TIPS_SEEN);
  });

  test('the back button ends it, and stays in the app', async ({ person }) => {
    const { page } = await person('Yash', { tips: before, ...withAFriend });
    await upOn(page, 'Friends');
    // Until the page has been tapped, Back is the browser's: it came up by itself.
    await page.mouse.click(200, 300);
    await expect.poll(() => page.evaluate(() => history.state?.sattleDepth)).toBe(1);
    await page.goBack();
    await expect(tour(page)).toHaveCount(0);
    await expect(row(page, 'Goa trip')).toBeVisible();
    expect(await kept(page)).toBe(TIPS_SEEN);
  });

  test('a phone’s very first run has the welcome tour alone; this one comes the next time it opens', async ({ device }) => {
    const { page } = await device({ toured: false, tips: before });
    await page.goto('/');
    await makeAccount(page, 'Yash', { toured: false });
    await skipTour(page);
    await button(page, 'New group').click();
    await page.getByPlaceholder('Name your group').fill('Goa trip');
    await page.getByPlaceholder('Add a name').fill('Riya');
    await button(page, 'Create').click();
    await expect(groupHeader(page)).toBeVisible();
    await back(page);
    await expect(row(page, 'Goa trip')).toBeVisible();
    await page.waitForTimeout(1_200);
    await expect(tour(page)).toHaveCount(0);
    // Nor on the tab itself.
    await tab(page, 'Friends');
    await expect(row(page, 'Riya')).toBeVisible();
    await page.waitForTimeout(1_200);
    await expect(tour(page)).toHaveCount(0);
    await page.reload();
    await upOn(page, 'Friends');
  });

  test('waits for there to be a friend, and whoever finds the tab first gets only what’s on it', async ({ person }) => {
    const { page, api } = await person('Yash', { tips: before });
    await expect(page.getByText('What are you splitting?', { exact: true })).toBeVisible();
    await page.waitForTimeout(1_200);
    await expect(tour(page)).toHaveCount(0);
    await tab(page, 'Friends');
    await expect(page.getByText('No friends yet', { exact: true })).toBeVisible();
    await api.seedGroup({ name: 'Goa trip', people: ['Riya'] });
    await expect(row(page, 'Riya')).toBeVisible(SOON);
    await upOn(page, 'Just you two');
    await expect(tour(page).getByText('of 2')).toHaveCount(0);
    await tour(page).getByRole('button', { name: 'Got it', exact: true }).click();
    expect(await kept(page)).toBe(TIPS_SEEN);
  });

  test('says nothing to someone who has already found the button', async ({ person }) => {
    const { page } = await person('Yash', { tips: before });
    await expect(page.getByText('What are you splitting?', { exact: true })).toBeVisible();
    await addWith(page, 'Zoya', { description: 'Movie', amount: '500' }, true);
    expect(await kept(page)).toBe(TIPS_SEEN);
    await back(page);
    await expect(row(page, 'Zoya')).toBeVisible();
    await page.waitForTimeout(1_200);
    await expect(tour(page)).toHaveCount(0);
  });

  test('isn’t followed by the group form’s on a friend’s, which is ready to type; a group’s still has it', async ({ person }) => {
    const { page } = await person('Yash', { tips: [], ...withAFriend });
    const guide = page.getByRole('dialog', { name: 'How splitting works', exact: true });
    await upOn(page, 'Friends');
    await tour(page).getByRole('button', { name: 'Next tip', exact: true }).click();
    await upOn(page, 'Just you two');
    await addButton(page).click();
    await sheet(page).getByText('Riya', { exact: true }).click();
    await expect(page.getByText('Add expense with', { exact: true })).toBeVisible();
    // Picked from a sheet that takes the focus back as it slides away.
    await expect(expenseForm.amount(page)).toBeFocused();
    await page.waitForTimeout(1_200);
    await expect(guide).toHaveCount(0);
    await page.keyboard.type('300');
    await expect(expenseForm.amount(page)).toHaveValue('300');
    await page.getByRole('button', { name: 'How splitting works', exact: true }).click();
    await expect(guide).toBeVisible();
    await page.reload();

    await openGroup(page, 'Goa trip');
    await button(page, 'Add expense').click();
    await expect(guide.getByText('Who paid?', { exact: true })).toBeVisible();
  });
});

test.describe('the wrong name', () => {
  test('is put right in one step, and what was owed stays with the name', async ({ person }) => {
    const om = await person('Om');
    const goa = await om.api.seedGroup({
      name: 'Goa trip',
      people: ['Aman', 'Bob'],
      spends: [
        { description: 'Villa', amount: 90_000, paidBy: 'Om' },
        { description: 'Dinner', amount: 60_000, paidBy: 'Aman', between: ['Om', 'Aman'] },
      ],
    });
    const bob = await person('Bob');
    // Bob taps Aman on the list, by mistake.
    await joinAs(om, goa.group.id, bob, 'Aman');
    const { page } = bob;
    await goToGroup(page, 'Goa trip');
    await expect(page.getByText('You, Om, Bob', { exact: true })).toBeVisible();
    await openManage(page);
    await button(page, 'Not you?').click();
    const who = sheet(page);
    await expect(who.getByRole('radio')).toHaveCount(3);
    await who.getByRole('radio', { name: 'Om', exact: true }).click();
    await expect(who.getByText('Om has already joined. Switch only if that’s you.')).toBeVisible();
    await who.getByRole('radio', { name: 'Bob', exact: true }).click();
    await button(who, 'Switch to Bob').click();
    await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
    await back(page);
    await expect(page.getByText('You, Om, Aman', { exact: true })).toBeVisible();
    await expect(page.getByText('You owe ₹300', { exact: true })).toBeVisible();

    // Aman is a name nobody has taken again, with what was always Aman's.
    const members = await om.api.members(goa.group.id);
    expect(members.find((m) => m.displayName === 'Aman')).toMatchObject({ status: 'ghost' });
    expect(members.find((m) => m.displayName === 'Bob')).toMatchObject({ status: 'joined', claimedByUserId: bob.userId });
    const debts = await om.api.debts(goa.group.id);
    expect(debts.map((d) => d.amount)).toEqual([30_000]);
    expect(debts[0]!.fromMemberId).toBe(goa.idOf('Bob'));
    const aman = await person('Aman');
    await joinAs(om, goa.group.id, aman, 'Aman');
    await goToGroup(aman.page, 'Goa trip');
    await expect(aman.page.getByText('You, Om, Bob', { exact: true })).toBeVisible();

    // Whoever made the group didn't pick their name from a list, so there's nothing to put right.
    await goToGroup(om.page, 'Goa trip');
    await openManage(om.page);
    await expect(button(om.page, 'Not you?')).toHaveCount(0);
  });

  test('makes nobody one person with whose name it is, and what’s added for either goes to that one', async ({ person }) => {
    const { yash, aman, goa } = await twoGroups(person);
    const eve = await person('Eve');
    const trek = await yash.api.seedGroup({ name: 'Trek', people: ['Eve'] });
    await joinAs(yash, trek.group.id, eve, 'Eve');
    await yash.api.openPair({ memberId: trek.idOf('Eve'), currency: 'INR' });
    // Eve opens Goa trip's link and taps Aman, who joined before her.
    await joinAs(yash, goa.group.id, eve, 'Aman');
    const { page } = yash;
    await page.reload();
    await tab(page, 'Friends');
    await expect(row(page, 'Eve')).toBeVisible();
    await expect(row(page, 'Aman')).toContainText('₹200');
    await addWith(page, 'Aman', { description: 'Cab', amount: '100' });
    await expect(page.getByText('Owes you ₹250', { exact: true })).toBeVisible();

    const spends = async (who: Person) => (await Promise.all((await pairsOf(who)).map((g) => who.api.expenses(g.id)))).flat();
    expect((await spends(aman)).map((e) => e.description)).toEqual(['Cab']);
    expect(await spends(eve)).toEqual([]);
  });

  /** Yash shares a ₹100 cab with Aman alone. Aman opens its link on his laptop, and taps Yash. */
  async function wrongOneOfTwo(person: (name: string) => Promise<Person>) {
    const { yash, goa } = await twoGroups(person);
    const { pair } = await yash.api.openPair({ memberId: goa.idOf('Aman'), currency: 'INR' });
    const [yashId, amanId] = pair.group.memberIds as [string, string];
    await yash.api.addExpense({
      groupId: pair.group.id,
      description: 'Cab',
      amount: 10_000,
      paidByMemberId: yashId,
      splitMode: 'equal',
      parts: [{ memberId: yashId }, { memberId: amanId }],
    });
    const laptop = await person('Aman');
    await joinAs(yash, pair.group.id, laptop, 'Yash');
    await laptop.page.reload();
    await openFriend(laptop.page, 'Aman');
    return { yash, page: laptop.page };
  }

  test('in what two people share, is switched to the other one’s from the friend’s page', async ({ person }) => {
    const { yash, page } = await wrongOneOfTwo(person);
    await expect(page.getByText('Owes you ₹50', { exact: true })).toBeVisible();
    // What he'd add is kept under the name he's on, and the form says so.
    await button(page, 'Add expense').click();
    await expect(expenseForm.paidBy(page, 'Yash')).toBeChecked();
    await expect(expenseForm.paidBy(page, 'Aman')).not.toBeChecked();
    await back(page);
    await menu(page, 'Not Yash?');
    await expect(sheet(page).getByRole('radio')).toHaveCount(2);
    await sheet(page).getByRole('radio', { name: 'Aman', exact: true }).click();
    await expect(sheet(page).getByText('Aman has already joined. Switch only if that’s you.')).toBeVisible();
    await button(sheet(page), 'Switch to Aman').click();
    // He's Aman there now, so the page is about Yash.
    await expect(page.getByRole('heading', { name: 'Yash', exact: true })).toBeVisible();
    await expect(page.getByText('You owe ₹50', { exact: true })).toBeVisible();
    await expect(sheets(page)).toHaveCount(0);

    // Yash made it, and is the only one on his name now: nothing to put right.
    await yash.page.reload();
    await openFriend(yash.page, 'Aman');
    await yash.page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(yash.page.getByRole('menuitem', { name: 'Share link', exact: true })).toBeVisible();
    await expect(yash.page.getByRole('menuitem', { name: 'Not Yash?', exact: true })).toHaveCount(0);
  });

  test('and the page is about the other one all the same when the answer was lost', async ({ person }) => {
    const { page } = await wrongOneOfTwo(person);
    await menu(page, 'Not Yash?');
    await sheet(page).getByRole('radio', { name: 'Aman', exact: true }).click();
    await answerLost(page, /\/groups\/[^/]+\/me$/);
    await button(sheet(page), 'Switch to Aman').click();
    await expect(page.getByRole('heading', { name: 'Yash', exact: true })).toBeVisible(SOON);
    await expect(page.getByText('You owe ₹50', { exact: true })).toBeVisible();
    await expect(sheets(page)).toHaveCount(0);
  });

  test('and somebody who is neither of the two leaves it', async ({ person }) => {
    const { yash, aman, goa } = await twoGroups(person);
    const { pair } = await yash.api.openPair({ memberId: goa.idOf('Aman'), currency: 'INR' });
    const eve = await person('Eve');
    await joinAs(yash, pair.group.id, eve, 'Aman');
    const { page } = eve;
    await page.reload();
    await openFriend(page, 'Yash');
    await menu(page, 'Not Aman?');
    await sheet(page).getByRole('radio', { name: 'I’m not on this list', exact: true }).click();
    await expect(sheet(page).getByText('Everything stays with Aman. Only this device leaves.')).toBeVisible();
    // Nobody is added to it, so there's no name to give.
    await expect(sheet(page).getByRole('textbox')).toHaveCount(0);
    await button(sheet(page), 'Leave').click();
    // There was nothing else, so there's no page to stay on.
    await expect(page.getByRole('tab', { name: 'Friends', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(row(page, 'Yash')).toHaveCount(0);
    await expect(sheets(page)).toHaveCount(0);
    expect(await pairsOf(eve)).toEqual([]);
    expect(await pairsOf(aman)).toHaveLength(1);
  });

  test('a page whose last shared thing goes while it’s open says so', async ({ person }) => {
    const { yash, goa } = await twoGroups(person);
    const { pair } = await yash.api.openPair({ memberId: goa.idOf('Aman'), currency: 'INR' });
    const eve = await person('Eve');
    await joinAs(yash, pair.group.id, eve, 'Aman');
    const { page } = eve;
    await page.reload();
    await openFriend(page, 'Yash');
    await yash.api.del(`/groups/${pair.group.id}`);
    await expect(page.getByText('You don’t share anything with Yash any more.')).toBeVisible(SOON);
    await back(page);
    await expect(row(page, 'Yash')).toHaveCount(0);
  });
});

test.describe('the back button on the tabs', () => {
  test('goes to Groups from the other three', async ({ person }) => {
    const { yash } = await twoGroups(person);
    const { page } = yash;
    for (const name of ['Friends', 'Activity', 'Account'] as const) {
      await tab(page, name);
      await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
      await page.goBack();
      await expect(page.getByRole('tab', { name: 'Groups', exact: true })).toHaveAttribute('aria-selected', 'true');
    }
  });
});

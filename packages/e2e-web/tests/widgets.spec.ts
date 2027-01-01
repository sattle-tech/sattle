/**
 * What a tap on a home screen widget leads to: a new expense, or the camera on
 * a bill, in the group it's for. The widgets themselves are the phones' own;
 * here a stand-in opens the app on their links (src/widgets.ts).
 */

import type { Page } from '@playwright/test';

import { button, expectDisabled, expenseForm, groupHeader, groupTab, openGroup, openManage, sheet, tab } from '../src/actions';
import { expect, test, type Person } from '../src/fixtures';
import { looks, offered, share, takePhoto, taken } from '../src/scanner';
import { startFromWidget, tapWidget, widgetsSeen, withWidgets, type Phone } from '../src/widgets';

const BILL = `
Item               Qty      Amount
Masala Dosa          1       80.00
Total                        80.00
`;
const scanner = { scans: [{ bill: BILL }] };

test.describe('Add expense', () => {
  test('opens a new expense at once in the one group there is', async ({ person }) => {
    const { page, api } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await tapWidget(page, 'Add expense');
    await expect(page.getByRole('heading', { name: 'Goa trip', exact: true })).toBeVisible();
    await expect(expenseForm.amount(page)).toBeFocused();
    await expenseForm.amount(page).fill('120');
    await expenseForm.description(page).fill('Taxi');
    await button(page, 'Save').click();
    // It's the group they're on afterwards, as from the group's own button.
    await expect(groupHeader(page)).toBeVisible();
    const [group] = await api.groups();
    await expect.poll(async () => (await api.expenses(group!.id)).length).toBe(1);
  });

  test('asks which group when there are more, the one used last first', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
        const { group } = await api.seedGroup({ name: 'Goa trip', people: ['Asha', 'Carl'] });
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
        const members = await api.members(group.id);
        await api.addExpense({
          groupId: group.id,
          description: 'Taxi',
          amount: 30_000,
          paidByMemberId: members[0]!.id,
          splitMode: 'equal',
          parts: members.map((m) => ({ memberId: m.id })),
        });
      },
    });
    await tapWidget(page, 'Add expense');
    const which = page.getByRole('alert').filter({ hasText: 'Which group is it for?' });
    await expect(which.getByRole('button')).toHaveText([/Goa trip.*3 people/, /Office lunch.*2 people/, /Flat 4B.*2 people/, 'Not now']);

    // Closed, they're where they were.
    await page.keyboard.press('Escape');
    await expect(which).toHaveCount(0);
    await expect(page.getByText('Across all groups')).toBeVisible();

    await tapWidget(page, 'Add expense');
    await which.getByText('Flat 4B', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Flat 4B', exact: true })).toBeVisible();
    await expect(page.getByText('Split equally between 2', { exact: true })).toBeVisible();
  });

  test('leaves an expense that’s being typed as it is', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
      },
    });
    await openGroup(page, 'Goa trip');
    await button(page, 'Add expense').click();
    await expenseForm.amount(page).fill('640');
    await tapWidget(page, 'Add expense');
    await page.waitForTimeout(300);
    await expect(page.getByText('Which group is it for?')).toHaveCount(0);
    await expect(expenseForm.amount(page)).toHaveValue('640');
  });

  test('starts the app on it, before anything a launch would ask', async ({ person }) => {
    // Nowhere to be paid yet, which a launch on the groups list asks about.
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
      },
    });
    await page.evaluate(() => localStorage.removeItem('sattle.getPaidDone'));
    await startFromWidget(page, 'Add expense');
    await expect(page.getByText('Which group is it for?')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByText('How should people pay you?')).toHaveCount(0);
    await button(page, 'Goa trip').last().click();
    await expect(expenseForm.amount(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Goa trip', exact: true })).toBeVisible();
  });

  test('with no groups yet, says it takes one, wherever they are, and goes on to it once it’s made', async ({ person }) => {
    const { page } = await person('Yash');
    await page.getByRole('tab', { name: 'Account' }).click();
    await tapWidget(page, 'Add expense');
    const none = page.getByRole('alert').filter({ hasText: 'No groups yet' });
    await expect(none).toContainText('An expense goes in a group.');
    await none.getByText('Not now', { exact: true }).click();
    await expect(none).toHaveCount(0);
    await tapWidget(page, 'Add expense');
    await none.getByText('New group', { exact: true }).click();
    await newGroup(page, 'Goa trip');
    await expect(expenseForm.amount(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Goa trip', exact: true })).toBeVisible();
  });
});

/** Fills in the new group's page, and makes it. */
async function newGroup(page: Page, name: string) {
  await page.getByPlaceholder('Name your group').fill(name);
  await button(page, 'Create').click();
}

test.describe('With something else up', () => {
  const goa = async (api: Person['api']) => void (await api.seedGroup({ name: 'Goa trip', people: ['Bob'] }));

  test('asks before leaving what’s typed, though there’s only one group it could be for', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await goa(api);
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
      },
    });
    const leave = page.getByRole('alert').filter({ hasText: 'Leave this page?' });
    await openGroup(page, 'Office lunch');
    await button(page, 'Add expense').click();
    // Nothing typed yet: nothing to ask.
    await tapWidget(page, 'Scan bill');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Goa trip', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back', exact: true }).click();

    await openGroup(page, 'Office lunch');
    await button(page, 'Add expense').click();
    await expenseForm.description(page).fill('Tacos for the team');
    await tapWidget(page, 'Scan bill');
    await expect(leave).toContainText('What you’ve typed here isn’t saved, and won’t be kept.');
    await button(page, 'Stay here').click();
    await expect(expenseForm.description(page)).toHaveValue('Tacos for the team');
    await share(page, { bill: BILL });
    await leave.getByText('Read the bill', { exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Item 1', exact: true })).toHaveValue('Masala Dosa');
  });

  test('asks before leaving an expense being changed, or a group being made', async ({ person }) => {
    const { page } = await person('Yash', {
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'], spends: [{ description: 'Scooter rental', amount: 240_000, paidBy: 'Yash' }] });
      },
    });
    await openGroup(page, 'Goa trip');
    await groupTab(page, 'Expenses');
    await page.getByText('Scooter rental', { exact: true }).click();
    await expenseForm.description(page).fill('Scooter rental and petrol');
    await tapWidget(page, 'Add expense');
    await button(page, 'Stay here').click();
    await expect(expenseForm.description(page)).toHaveValue('Scooter rental and petrol');
    await tapWidget(page, 'Add expense');
    await page.getByRole('alert').getByText('Add an expense', { exact: true }).click();
    await expect(expenseForm.description(page)).toHaveValue('');
    await page.getByRole('button', { name: 'Close without saving', exact: true }).click();
    await page.getByRole('button', { name: 'Back', exact: true }).click();

    await button(page, 'New group').click();
    await page.getByPlaceholder('Name your group').fill('Coorg weekend');
    await tapWidget(page, 'Add expense');
    await button(page, 'Stay here').click();
    await expect(page.getByPlaceholder('Name your group')).toHaveValue('Coorg weekend');
  });

  test('puts a bill on the expense that’s open to be changed, and not on another', async ({ person }) => {
    const { page, api } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'], spends: [{ description: 'Dinner', amount: 8_000, paidBy: 'Yash' }] });
      },
    });
    await openGroup(page, 'Goa trip');
    await groupTab(page, 'Expenses');
    await page.getByText('Dinner', { exact: true }).click();
    await expenseForm.description(page).fill('Dinner at the Ladle');
    await share(page, { bill: BILL });
    await expect(page.getByText('Dinner at the Ladle · tap who had what', { exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Bob had Masala Dosa', exact: true }).click();
    await button(page, 'Save ₹80').click();
    await expect(groupHeader(page)).toBeVisible();
    const [group] = await api.groups();
    await expect.poll(async () => (await api.expenses(group!.id)).map((e) => [e.description, e.parts.length])).toEqual([['Dinner at the Ladle', 1]]);
  });

  for (const pick of ['a new one', 'the one that’s open'] as const) {
    test(`with an expense open and nothing changed on it, asks what a bill is for: ${pick}`, async ({ person }) => {
      const { page, api } = await person('Yash', {
        scanner,
        seed: async (api) => {
          await api.seedGroup({ name: 'Goa trip', people: ['Bob'], spends: [{ description: 'Cab', amount: 120_000, paidBy: 'Yash' }] });
        },
      });
      await openGroup(page, 'Goa trip');
      await groupTab(page, 'Expenses');
      await page.getByText('Cab', { exact: true }).click();
      await share(page, { bill: `  MILL ROAD MESS\n${BILL}` });
      const question = page.getByRole('alert').filter({ hasText: 'What is the bill for?' });
      await expect(question.getByRole('button', { name: 'Cab The expense you have open' })).toBeVisible();
      await question.getByRole('button', { name: pick === 'a new one' ? /A new expense$/ : /The expense you have open$/ }).click();
      await page.getByRole('checkbox', { name: 'Bob had Masala Dosa', exact: true }).click();
      await button(page, 'Save ₹80').click();
      await expect(groupHeader(page)).toBeVisible();
      const [group] = await api.groups();
      await expect
        .poll(async () => (await api.expenses(group!.id)).map((e) => [e.description, e.amount]))
        .toEqual(pick === 'a new one' ? [['Cab', 120_000], ['Mill Road Mess', 8_000]] : [['Cab', 8_000]]);
    });
  }

  test('closes a sheet of the group’s, which what comes up would be under', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await goa(api);
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
      },
    });
    await openGroup(page, 'Goa trip');
    await page.getByRole('button', { name: 'Add people', exact: true }).click();
    const sheet = page.getByText('to Goa trip', { exact: true });
    await expect(sheet).toBeVisible();
    await tapWidget(page, 'Add expense');
    await expect(sheet).toBeHidden();
    await page.getByRole('alert').filter({ hasText: 'Which group is it for?' }).getByText('Goa trip', { exact: true }).click();
    await expect(expenseForm.amount(page)).toBeVisible();
  });

  test('is finished with a group’s link it was on, so the same link opens again', async ({ person }) => {
    const bob = await person('Bob');
    const { group } = await bob.api.seedGroup({ name: 'Trek', people: ['Yash'] });
    const { token } = await bob.api.createGroupLink(group.id);
    const { page } = await person('Yash', { seed: goa });
    await page.goto(`/join/${token}`);
    await expect(page.getByText('Who are you?')).toBeVisible();
    await tapWidget(page, 'Add expense');
    await expect(expenseForm.amount(page)).toBeVisible();
    // The app has put the address away, so opening it afresh isn't a second visit to the link.
    await expect.poll(() => new URL(page.url()).pathname).not.toContain('/join/');
  });
});

/** What two friends share is kept as a group, and is never shown as one. */
test.describe('With friends', () => {
  /** What Yash shares with a friend outside every group, with a spend in it. */
  const withRiya = async (api: Person['api']) => {
    const { group, members } = (await api.openPair({ currency: 'INR', name: 'Riya' })).pair;
    await api.addExpense({
      groupId: group.id,
      description: 'Movie',
      amount: 50_000,
      paidByMemberId: members[0]!.id,
      splitMode: 'equal',
      parts: members.map((m) => ({ memberId: m.id })),
    });
    return group.id;
  };
  /** Someone on the Friends tab, and then their page. */
  const openFriend = async (page: Page, name: string) => {
    await tab(page, 'Friends');
    await button(page, name).first().click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  };

  test('what’s between two of them isn’t a group to pick, nor one a bill can be shared to', async ({ person }) => {
    const { page, api } = await person('Yash', { scanner, seed: async (api) => void (await withRiya(api)) });
    await expect.poll(() => offered(page)).toBe(false);
    await tapWidget(page, 'Scan bill');
    await expect(page.getByRole('alert').filter({ hasText: 'No groups yet' })).toBeVisible();
    await page.keyboard.press('Escape');
    await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
    await page.reload();
    await expect.poll(() => offered(page)).toBe(true);
    // The one group there is, with nothing to ask.
    await tapWidget(page, 'Add expense');
    await expect(page.getByRole('heading', { name: 'Goa trip', exact: true })).toBeVisible();
    await expect(expenseForm.amount(page)).toBeVisible();
  });

  test('leaves a spend with a friend that’s being typed as it is', async ({ person }) => {
    const { page } = await person('Yash', { seed: async (api) => void (await api.seedGroup({ name: 'Goa trip', people: ['Bob'] })) });
    await openFriend(page, 'Bob');
    await button(page, 'Add expense').click();
    await expenseForm.amount(page).fill('640');
    await tapWidget(page, 'Add expense');
    await page.waitForTimeout(300);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText('Add expense with', { exact: true })).toBeVisible();
    await expect(expenseForm.amount(page)).toHaveValue('640');
  });

  for (const groups of [0, 1]) {
    test(`puts a bill on the spend with a friend that’s open, what’s typed there and all, with ${groups} groups`, async ({ person }) => {
      let pair = '';
      const { page, api } = await person('Yash', {
        scanner,
        seed: async (api) => {
          pair = await withRiya(api);
          if (groups) await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
        },
      });
      await openFriend(page, 'Riya');
      await button(page, 'Movie').click();
      await expenseForm.description(page).fill('Snacks at the movie');
      await share(page, { bill: BILL });
      const question = page.getByRole('alert').filter({ hasText: 'What is the bill for?' });
      await expect(question).toContainText('What you’ve typed here isn’t saved, and won’t be kept if it’s for a new one.');
      await expect(question.getByRole('button', { name: /A new expense$/ })).toHaveCount(groups);
      await question.getByRole('button', { name: /The expense you have open$/ }).click();
      await expect(page.getByText('Snacks at the movie · tap who had what', { exact: true })).toBeVisible();
      await page.getByRole('checkbox', { name: 'Riya had Masala Dosa', exact: true }).click();
      await button(page, 'Save ₹80').click();
      // Back where it was opened from.
      await expect(page.getByRole('heading', { name: 'Riya', exact: true })).toBeVisible();
      await expect
        .poll(async () => (await api.expenses(pair)).map((e) => [e.description, e.amount]))
        .toEqual([['Snacks at the movie', 8_000]]);
    });
  }

  test('closes a friend’s sheet, the picker and “Not you?”, which what comes up would be under', async ({ person }) => {
    const bob = await person('Bob');
    const trek = await bob.api.seedGroup({ name: 'Trek', people: ['Yash', 'Carl'] });
    const { page, api } = await person('Yash', {
      seed: async (api) => {
        const { token } = await bob.api.createGroupLink(trek.group.id);
        const { members } = await api.joinView(token);
        await api.join(token, { ref: members.find((m) => m.name === 'Yash')!.ref });
        await api.seedGroup({ name: 'Goa trip', people: ['Dev'] });
        await withRiya(api);
      },
    });
    expect(await api.groups()).toHaveLength(3);
    const which = page.getByRole('alert').filter({ hasText: 'Which group is it for?' });
    const asks = async () => {
      await expect(sheet(page)).toBeVisible();
      await tapWidget(page, 'Add expense');
      await expect(which).toBeVisible();
      await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(which).toHaveCount(0);
    };

    await tab(page, 'Friends');
    await page.getByRole('button', { name: 'Add expense', exact: true }).click();
    await asks();

    await openFriend(page, 'Riya');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Share link', exact: true }).click();
    await asks();

    await tab(page, 'Groups');
    await openGroup(page, 'Trek');
    await openManage(page);
    await button(page, 'Not you?').click();
    await asks();
  });

  test('comes up in place of the tour of friends, which is there at the next launch', async ({ person }) => {
    const { page } = await person('Yash', {
      tips: ['splitTour'],
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
      },
    });
    const tour = page.getByRole('dialog', { name: 'Friends', exact: true });
    const which = page.getByRole('alert').filter({ hasText: 'Which group is it for?' });
    await expect(tour).toBeVisible();
    await tapWidget(page, 'Add expense');
    await expect(which).toBeVisible();
    await expect(tour).toHaveCount(0);
    await which.getByText('Not now', { exact: true }).click();
    await page.waitForTimeout(1_200);
    await expect(tour).toHaveCount(0);
    await page.reload();
    await expect(tour).toBeVisible();
  });
});

test.describe('Scan bill', () => {
  test('opens the camera, and the bill in the one group kept in rupees', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await tapWidget(page, 'Scan bill');
    await takePhoto(page);
    await expect(page.getByRole('textbox', { name: 'Item 1', exact: true })).toHaveValue('Masala Dosa');
    await expectDisabled(page, 'Save ₹80');
    expect(await taken(page)).toEqual(['camera']);
  });

  test('asks which of the groups in rupees, and shows the notice the first time', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner: { ...scanner, noticed: false },
      seed: async (api) => {
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await startFromWidget(page, 'Scan bill');
    const which = page.getByRole('alert').filter({ hasText: 'Which group is the bill for?' });
    await expect(which.getByRole('button')).toHaveText([/Goa trip/, /Flat 4B/, 'Not now']);
    await which.getByText('Flat 4B', { exact: true }).click();
    await expect(page.getByText(/^This is new and still unstable/)).toBeVisible();
    expect(await looks(page)).toBe(0);
    await button(page, 'Continue').click();
    await takePhoto(page);
    await expect(page.getByRole('textbox', { name: 'Item 1', exact: true })).toHaveValue('Masala Dosa');
  });

  test('closing the camera leaves them on the group, and another tap opens it again', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    const close = page.getByRole('button', { name: 'Close', exact: true });
    await tapWidget(page, 'Scan bill');
    await close.click();
    await expect(groupHeader(page)).toBeVisible();
    await tapWidget(page, 'Scan bill');
    await expect.poll(() => looks(page)).toBe(2);
    await close.click();
    // Off to add one by hand and back: it isn't opened again by itself.
    await button(page, 'Add expense').click();
    await page.getByRole('button', { name: 'Close without saving', exact: true }).click();
    await expect(groupHeader(page)).toBeVisible();
    await page.waitForTimeout(300);
    expect(await looks(page)).toBe(2);
  });

  test('with the camera up already is what they’ve come back to: nothing’s asked', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
        await api.seedGroup({ name: 'Flat 4B', people: ['Bob'] });
      },
    });
    await openGroup(page, 'Goa trip');
    await page.getByRole('button', { name: 'Scan bill', exact: true }).click();
    await expect.poll(() => looks(page)).toBe(1);
    await tapWidget(page, 'Scan bill');
    await takePhoto(page);
    await expect(page.getByRole('textbox', { name: 'Item 1', exact: true })).toHaveValue('Masala Dosa');
    await expect(page.getByText('Which group is the bill for?')).toHaveCount(0);
    expect(await looks(page)).toBe(1);
  });

  test('with the camera on Join a group up, which has no use for a bill, opens the one for bills', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Goa trip', people: ['Bob'] });
      },
    });
    await button(page, 'Join with a link').click();
    await page.getByRole('button', { name: 'Scan QR code', exact: true }).click();
    await expect(page.getByText('Point it at the group’s QR code')).toBeVisible();
    await tapWidget(page, 'Scan bill');
    await takePhoto(page);
    await expect(page.getByRole('textbox', { name: 'Item 1', exact: true })).toHaveValue('Masala Dosa');
  });

  test('with no group in rupees, has one made, and goes on to it', async ({ person }) => {
    const { page } = await person('Yash', {
      scanner,
      seed: async (api) => {
        await api.seedGroup({ name: 'Office lunch', people: ['Dev'], currency: 'USD' });
      },
      currencies: ['USD'],
    });
    await tapWidget(page, 'Scan bill');
    await expect(page.getByText('No group in rupees yet')).toBeVisible();
    await expect(page.getByText('Bills can be scanned in a group kept in rupees.')).toBeVisible();
    await page.getByRole('alert').getByText('New group', { exact: true }).click();
    expect(await looks(page)).toBe(0);
    // In rupees to start with, though new ones start in dollars here.
    await newGroup(page, 'Goa trip');
    await takePhoto(page);
    await expect(page.getByRole('textbox', { name: 'Item 1', exact: true })).toHaveValue('Masala Dosa');
  });
});

test.describe('Account, Widgets', () => {
  const openPage = async ({ page }: Person, phone?: Phone) => {
    await withWidgets(page, phone);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Account' }).click();
    await button(page, 'Widgets').click();
    await expect(page.getByText(/^One tap from your home screen/)).toBeVisible();
  };
  const put = (person: Person, name: string) => person.page.getByRole('button', { name: `Put ${name} on your home screen`, exact: true });
  const byHand = (person: Person) => person.page.getByText(/^To add one, touch and hold/);

  test('puts one on the home screen, where the phone lets an app do that', async ({ person }) => {
    const yash = await person('Yash', { scanner });
    await openPage(yash, { pins: 'asks' });
    await put(yash, 'Scan bill').click();
    await put(yash, 'Add expense').click();
    await expect.poll(() => widgetsSeen(yash.page)).toEqual({ pinned: ['scan', 'add'], offered: true });
    await expect(byHand(yash)).toHaveCount(0);
  });

  test('says how it’s done by hand when the phone won’t after all', async ({ person }) => {
    const yash = await person('Yash', { scanner });
    await openPage(yash, { pins: 'refuses' });
    await expect(byHand(yash)).toHaveCount(0);
    await put(yash, 'Add expense').click();
    await expect(byHand(yash)).toBeVisible();
    await expect(put(yash, 'Add expense')).toHaveCount(0);
  });

  test('says how from the start where an app can’t, and leaves out Scan bill on a phone that can’t scan', async ({ person }) => {
    const yash = await person('Yash');
    await openPage(yash);
    await expect(byHand(yash)).toBeVisible();
    await expect(yash.page.getByText('Opens a new expense', { exact: true })).toBeVisible();
    await expect(yash.page.getByText('Scan bill', { exact: true })).toHaveCount(0);
    expect((await widgetsSeen(yash.page)).offered).toBe(false);
  });

  test('isn’t there in a browser, which has none', async ({ person }) => {
    const { page } = await person('Yash');
    await page.getByRole('tab', { name: 'Account' }).click();
    await expect(button(page, 'FAQ')).toBeVisible();
    await expect(button(page, 'Widgets')).toHaveCount(0);
  });
});

/**
 * The split guide, the first time a device adds an expense: a tour of who
 * paid and how it's split, right on the form. Its key step, leaving someone
 * out, is done for real through the spotlight while everything around it
 * stays out of reach. Once dealt with it's gone for good, until the i beside
 * the split plays it again. Every other test's devices start with the tips
 * seen (fixtures.ts); these ask for one that has seen only the others.
 *
 * The overlay marks its spotlight, arrow and card with data-coach, so where
 * each is drawn can be checked against what it points at: on a phone, on one
 * so small, or in a group so big, that the form has to scroll to it, and on
 * a laptop, where the app is a column in the middle of the window.
 */

import { devices, type Locator, type Page } from '@playwright/test';

import {
  ancestor,
  back,
  button,
  createGroup,
  expenseForm,
  goToGroup,
  groupHeader,
  makeAccount,
  openGroup,
  skipTour,
} from '../src/actions';
import type { Api } from '../src/api';
import { TIPS_SEEN, expect, test, tipsSeen, type Person, type PersonOptions } from '../src/fixtures';

/** The tour, by what a screen reader calls it. */
const guide = (page: Page) => page.getByRole('dialog', { name: 'How splitting works', exact: true });
/** The overlay's parts, as drawn. The spotlight is there once a step is placed. */
const coach = (page: Page, part: 'spotlight' | 'halo' | 'arrow' | 'card') => page.locator(`[data-coach="${part}"]`);

const tip = {
  next: (page: Page) => page.getByRole('button', { name: 'Next tip', exact: true }),
  back: (page: Page) => page.getByRole('button', { name: 'Previous tip', exact: true }),
  skip: (page: Page) => page.getByRole('button', { name: 'Skip the guide', exact: true }),
  gotIt: (page: Page) => page.getByRole('button', { name: 'Got it', exact: true }),
};
const playAgain = (page: Page) => page.getByRole('button', { name: 'How splitting works', exact: true });

const STEPS = ['Who paid?', 'Not in this one?', 'Not an even split?', 'An itemised bill?'] as const;

/** The tour on step `n`, placed and pointing. */
async function onStep(page: Page, n: 1 | 2 | 3 | 4) {
  await expect(guide(page).getByText(`${n} of 4`, { exact: true })).toBeVisible();
  await expect(guide(page).getByText(STEPS[n - 1]!, { exact: true })).toBeVisible();
  await expect(coach(page, 'spotlight')).toBeVisible();
}

/** What the device keeps of the tips it has seen. */
const kept = (page: Page) => page.evaluate(() => localStorage.getItem('sattle.tips'));

/** The app's step in the browser's history (backNavigation.ts): one per screen in, and one per overlay up. */
const depth = (page: Page) => page.evaluate(() => (history.state as { sattleDepth?: number } | null)?.sattleDepth ?? 0);

/** What a device keeps that has seen every tip but this one. */
const NOT_YET = tipsSeen('friendsTour');

/** Yash in Goa with Riya and Kabir, on the group screen, on a phone that hasn't seen the guide. */
async function newcomer(
  person: (name: string, opts?: PersonOptions) => Promise<Person>,
  opts: PersonOptions = {},
  people = ['Riya', 'Kabir']
) {
  const seed = async (api: Api) => {
    await api.seedGroup({ name: 'Goa', people });
  };
  const yash = await person('Yash', { tips: ['friendsTour'], seed, ...opts });
  await openGroup(yash.page, 'Goa');
  return yash;
}

async function openForm(page: Page) {
  await button(page, 'Add expense').click();
  await expect(expenseForm.description(page)).toBeVisible();
}

test.describe('the tour on Add expense', () => {
  test('starts by itself the first time, without the keyboard, with nothing else in reach', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    await expect(guide(page).getByText('It’s you unless you tap someone else.')).toBeVisible();
    // The keyboard would cover what it points at.
    await expect(expenseForm.amount(page)).not.toBeFocused();
    // Nothing else on the form can be reached past it.
    const close = page.getByRole('button', { name: 'Close without saving' });
    await close.click({ force: true });
    await expect(expenseForm.description(page)).toBeVisible();
    await expect(close.click({ timeout: 1_500 })).rejects.toThrow(/intercepts pointer events/);
    // Not seen until it's over: closing the app halfway through brings it round again.
    expect(await kept(page)).toBe(NOT_YET);
    await page.reload();
    await openGroup(page, 'Goa');
    await openForm(page);
    await onStep(page, 1);
  });

  test('leaving someone out goes through the spotlight, and the card says what it did', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    await tip.next(page).click();
    await onStep(page, 2);
    await expect(guide(page).getByText(/^It’s split equally between everyone to start with\./)).toBeVisible();

    // Riya, the first who isn't Yash, is in the spotlight, and a tap there reaches her.
    const riya = expenseForm.between(page, 'Riya');
    await riya.click();
    await expect(riya).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByText('Not in this', { exact: true })).toBeVisible();
    await expect(guide(page).getByText('Riya is out of this one.', { exact: true })).toBeVisible();
    await expect(page.getByText('Split equally between 2', { exact: true })).toBeVisible();
    await riya.click();
    await expect(riya).toHaveAttribute('aria-checked', 'true');
    await expect(guide(page).getByText('Riya is back in.', { exact: true })).toBeVisible();
    await expect(page.getByText('Not in this', { exact: true })).toHaveCount(0);

    // Kabir is outside it: a tap there lands on the dim and changes nothing.
    const kabir = expenseForm.between(page, 'Kabir');
    await expect(kabir.click({ timeout: 1_500 })).rejects.toThrow(/intercepts pointer events/);
    await kabir.click({ force: true });
    await expect(kabir).toHaveAttribute('aria-checked', 'true');

    // Out again, and through to the end: she stays out, and the split is between the two left.
    await riya.click();
    await expect(guide(page).getByText('Riya is out of this one.', { exact: true })).toBeVisible();
    await tip.next(page).click();
    await onStep(page, 3);
    await expect(guide(page).getByText('Riya is out of this one.')).toHaveCount(0);
    await tip.next(page).click();
    await onStep(page, 4);
    await tip.gotIt(page).click();
    await expect(guide(page)).toHaveCount(0);
    await expenseForm.amount(page).fill('900');
    await expect(page.getByText('Split equally between 2', { exact: true })).toBeVisible();
    await expect(page.getByText('₹450', { exact: true })).toHaveCount(2);
  });

  test('Next and Back walk the four steps, and Got it ends it for good, with the amount ready to type', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    await expect(tip.back(page)).toHaveCount(0);
    await tip.next(page).click();
    await onStep(page, 2);
    await tip.back(page).click();
    await onStep(page, 1);
    await tip.next(page).click();
    await tip.next(page).click();
    await onStep(page, 3);
    await expect(guide(page).getByText('Type what each person owes.')).toBeVisible();
    await expect(guide(page).getByText('Had twice as much? Give them 2.')).toBeVisible();
    await expect(guide(page).getByText('Each person’s share of 100%.')).toBeVisible();
    await tip.next(page).click();
    await onStep(page, 4);
    await expect(tip.next(page)).toHaveCount(0);
    await expect(tip.skip(page)).toBeVisible();
    await tip.back(page).click();
    await onStep(page, 3);
    await tip.next(page).click();
    await tip.gotIt(page).click();
    await expect(guide(page)).toHaveCount(0);
    await expect(expenseForm.amount(page)).toBeFocused();
    expect(await kept(page)).toBe(TIPS_SEEN);

    // Never again, after a reload either.
    await page.reload();
    await openGroup(page, 'Goa');
    await openForm(page);
    await expect(expenseForm.amount(page)).toBeFocused();
    await expect(guide(page)).toHaveCount(0);
  });

  test('Skip ends it on any step, and it’s remembered', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    await tip.next(page).click();
    await onStep(page, 2);
    await tip.skip(page).click();
    await expect(guide(page)).toHaveCount(0);
    await expect(expenseForm.amount(page)).toBeFocused();
    expect(await kept(page)).toBe(TIPS_SEEN);
    await page.reload();
    await goToGroup(page, 'Goa');
    await openForm(page);
    await expect(expenseForm.amount(page)).toBeFocused();
    await expect(guide(page)).toHaveCount(0);
  });

  test('the back button and Escape end the tour before they close the form', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    // Groups, the group, the form, and the tour over it.
    await expect.poll(() => depth(page)).toBe(3);
    await page.goBack();
    await expect(guide(page)).toHaveCount(0);
    await expect(expenseForm.description(page)).toBeVisible();
    await expect(expenseForm.amount(page)).toBeFocused();
    await expect.poll(() => depth(page)).toBe(2);

    // Escape, the same, on the tour played again.
    await playAgain(page).click();
    await onStep(page, 1);
    await page.keyboard.press('Escape');
    await expect(guide(page)).toHaveCount(0);
    await expect(expenseForm.description(page)).toBeVisible();
    await expect.poll(() => depth(page)).toBe(2);
    await page.goBack();
    await expect(groupHeader(page)).toBeVisible();
  });

  test('going on to Split by item through the spotlight ends it, and the way back is still in step', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    for (const n of [2, 3, 4] as const) {
      await tip.next(page).click();
      await onStep(page, n);
    }
    await button(page, 'Split by item').click();
    await expect(page.getByText('Add what was on the bill, then tap who had each thing.')).toBeVisible();
    await expect(guide(page)).toHaveCount(0);
    await expect.poll(() => depth(page)).toBe(3);
    expect(await kept(page)).toBe(TIPS_SEEN);
    await page.goBack();
    await expect(expenseForm.description(page)).toBeVisible();
    await expect(guide(page)).toHaveCount(0);
    await expect.poll(() => depth(page)).toBe(2);
  });

  test('going to Split by item before it has shown leaves it for the way back', async ({ person }) => {
    const { page } = await newcomer(person);
    // Tapped the moment the form is there, before the tour has had time to be placed.
    await page.evaluate(() => {
      new MutationObserver((_, seen) => {
        const label = [...document.querySelectorAll('[role="button"]')].find((b) => b.textContent === 'Split by item');
        if (!label) return;
        seen.disconnect();
        (label as HTMLElement).click();
      }).observe(document.body, { childList: true, subtree: true });
    });
    await button(page, 'Add expense').click();
    await expect(page.getByText('Add what was on the bill, then tap who had each thing.')).toBeVisible();
    expect(await kept(page)).toBe(NOT_YET);
    await back(page);
    await onStep(page, 1);
  });

  test('the i beside the split plays it again, and what’s been typed stays', async ({ person }) => {
    const { page } = await newcomer(person, { tips: true });
    await openForm(page);
    await expect(expenseForm.amount(page)).toBeFocused();
    await expect(guide(page)).toHaveCount(0);
    await expenseForm.amount(page).fill('900');
    await playAgain(page).click();
    await onStep(page, 1);
    await tip.next(page).click();
    await onStep(page, 2);
    await tip.skip(page).click();
    await expect(guide(page)).toHaveCount(0);
    await expect(expenseForm.amount(page)).toHaveValue('900');
    await playAgain(page).click();
    await onStep(page, 1);
  });

  test('doesn’t start by itself changing an expense, where the i still plays it', async ({ person }) => {
    const seed = async (api: Api) => {
      await api.seedGroup({ name: 'Goa', people: ['Riya'], spends: [{ description: 'Dinner', amount: 60_000, paidBy: 'Yash' }] });
    };
    const { page } = await person('Yash', { tips: ['friendsTour'], seed });
    await openGroup(page, 'Goa');
    await page.getByText('Dinner', { exact: true }).click();
    await expect(page.getByText('Edit expense in', { exact: true })).toBeVisible();
    // Longer than it takes to start on a new one.
    await page.waitForTimeout(800);
    await expect(guide(page)).toHaveCount(0);
    await playAgain(page).click();
    await onStep(page, 1);
    await expect(guide(page).getByText('Tap whoever paid it.')).toBeVisible();
    // Skipping it is done with it: a new expense doesn't bring it either.
    await tip.skip(page).click();
    await expect(guide(page)).toHaveCount(0);
    expect(await kept(page)).toBe(TIPS_SEEN);
    await back(page);
    await expect(groupHeader(page)).toBeVisible();
    await openForm(page);
    await expect(expenseForm.amount(page)).toBeFocused();
    await expect(guide(page)).toHaveCount(0);
  });

  test('on a phone’s very first run, comes after the first-launch tour', async ({ device }) => {
    const { page } = await device({ toured: false, tips: false });
    await page.goto('/');
    await makeAccount(page, 'Yash', { toured: false });
    await skipTour(page);
    await createGroup(page, { name: 'Goa', people: ['Riya'], simplifyDebts: false });
    await openForm(page);
    await onStep(page, 1);
  });
});

/** Boxes, as drawn, and the checks that say the overlay points at `target`, all of it on the screen. */
async function expectPointingAt(page: Page, target: Locator) {
  const [spot, card, arrow, thing] = await Promise.all(
    [coach(page, 'spotlight'), coach(page, 'card'), coach(page, 'arrow'), target].map(async (l) => (await l.boundingBox())!)
  );
  // The spotlight is around the thing.
  expect(spot.x).toBeLessThanOrEqual(thing.x);
  expect(spot.y).toBeLessThanOrEqual(thing.y);
  expect(spot.x + spot.width).toBeGreaterThanOrEqual(thing.x + thing.width);
  expect(spot.y + spot.height).toBeGreaterThanOrEqual(thing.y + thing.height);
  // Both are on the screen, whole.
  const { height } = page.viewportSize()!;
  for (const box of [thing, card]) {
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
  }
  // The card doesn't cover it.
  const apart = card.y >= spot.y + spot.height || card.y + card.height <= spot.y;
  expect(apart, `card ${JSON.stringify(card)} and spotlight ${JSON.stringify(spot)}`).toBe(true);
  // The arrow runs between them, and lands under (or over) the spotlight.
  if (card.y >= spot.y + spot.height) {
    expect(arrow.y).toBeGreaterThanOrEqual(spot.y + spot.height - 1);
    expect(arrow.y + arrow.height).toBeLessThanOrEqual(card.y + 1);
  } else {
    expect(arrow.y).toBeGreaterThanOrEqual(card.y + card.height - 1);
    expect(arrow.y + arrow.height).toBeLessThanOrEqual(spot.y + 1);
  }
  expect(arrow.x).toBeLessThan(spot.x + spot.width);
  expect(arrow.x + arrow.width).toBeGreaterThan(spot.x);
  return { spot, card, arrow, thing };
}

/** A person's row: row > the toggle with their name. */
const personRow = (page: Page, name: string) => ancestor(expenseForm.between(page, name), 1);
/** Paid by and its chips: the label and chips > chips > Yash. */
const paidBy = (page: Page) => ancestor(expenseForm.paidBy(page, 'Yash'), 2);

/** All four steps, each checked against what it's about. `out` is who the second one leaves out. */
async function walk(page: Page, out: string) {
  const targets = [
    paidBy(page),
    personRow(page, out),
    page.getByRole('radiogroup'),
    button(page, 'Split by item'),
  ];
  for (const n of [1, 2, 3, 4] as const) {
    await onStep(page, n);
    await expectPointingAt(page, targets[n - 1]!);
    if (n < 4) await tip.next(page).click();
  }
}

test.describe('where it’s drawn', () => {
  test('on a phone, the spotlight is round what each step is about and the card is clear of it', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await expect(coach(page, 'spotlight')).toBeVisible();
    await expect(coach(page, 'halo')).toHaveCount(1);
    await walk(page, 'Riya');
  });

  test('in a big group, the form scrolls to what each step is about, and back up when it’s over', async ({ person }) => {
    const people = Array.from({ length: 15 }, (_, i) => `Traveller ${i + 1}`);
    const { page } = await newcomer(person, {}, people);
    await openForm(page);
    await onStep(page, 1);
    // The wheel over what's in the spotlight doesn't pull the form from under it.
    const { x, y } = (await paidBy(page).boundingBox())!;
    await page.mouse.move(x + 20, y + 20);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(600);
    expect((await paidBy(page).boundingBox())!.y).toBe(y);
    await walk(page, 'Traveller 1');
    await tip.gotIt(page).click();
    await expect(expenseForm.amount(page)).toBeFocused();
    await expect(expenseForm.amount(page)).toBeInViewport({ ratio: 1 });

    // From far down the form, and again once it has been drawn afresh on the way back from a bill.
    await expenseForm.between(page, 'Traveller 15').scrollIntoViewIfNeeded();
    await button(page, 'Split by item').click();
    await back(page);
    await playAgain(page).click();
    await walk(page, 'Traveller 1');
  });
});

test.describe('where it’s drawn on a small phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('each step still has its thing and its card on the screen, neither over the other', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await walk(page, 'Riya');
  });
});

test.describe('with Reduce Motion on', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });

  test('nothing pulses or draws itself in, and it all works the same', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    await expect(coach(page, 'halo')).toHaveCount(0);
    // The arrow is there whole from the start: its dash has nothing left to draw.
    await expect(coach(page, 'arrow').locator('path').first()).toHaveAttribute('stroke-dashoffset', '0');
    await tip.next(page).click();
    await onStep(page, 2);
    await expect(coach(page, 'halo')).toHaveCount(0);
    await expenseForm.between(page, 'Riya').click();
    await expect(guide(page).getByText('Riya is out of this one.', { exact: true })).toBeVisible();
  });
});

// The browser is the same; only in a describe the device's browser type can't be named again.
const { defaultBrowserType: _sameBrowser, ...laptop } = devices['Desktop Chrome'];

test.describe('where it’s drawn on a laptop', () => {
  test.use({ ...laptop, viewport: { width: 1400, height: 900 } });

  test('the app’s column is in the middle of the window, and the spotlight is still on the thing', async ({ person }) => {
    const { page } = await newcomer(person);
    await openForm(page);
    await onStep(page, 1);
    const { thing, card } = await expectPointingAt(page, paidBy(page));
    // Off the window's left edge, as the column is: the overlay knows where it is.
    expect(thing.x).toBeGreaterThan(300);
    expect(card.x).toBeGreaterThan(300);
    expect(card.x + card.width).toBeLessThan(1400 - 300);
    await tip.next(page).click();
    await onStep(page, 2);
    await expectPointingAt(page, personRow(page, 'Riya'));
    await expenseForm.between(page, 'Riya').click();
    await expect(guide(page).getByText('Riya is out of this one.', { exact: true })).toBeVisible();
  });
});

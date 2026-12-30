/**
 * The tips drawn over a screen (apps/mobile/src/ui/Coachmarks.tsx): their
 * parts, their buttons, and whether one points at what it says it's about.
 */

import { expect, type Locator, type Page } from '@playwright/test';

/** The overlay's parts, as drawn. The spotlight is there once a step is placed. */
export const coach = (page: Page, part: 'spotlight' | 'halo' | 'arrow' | 'card') => page.locator(`[data-coach="${part}"]`);

export const tip = {
  next: (page: Page) => page.getByRole('button', { name: 'Next tip', exact: true }),
  back: (page: Page) => page.getByRole('button', { name: 'Previous tip', exact: true }),
  skip: (page: Page) => page.getByRole('button', { name: 'Skip the guide', exact: true }),
  gotIt: (page: Page) => page.getByRole('button', { name: 'Got it', exact: true }),
};

/** Boxes, as drawn, and the checks that say the overlay points at `target`, all of it on the screen. */
export async function expectPointingAt(page: Page, target: Locator) {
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

/**
 * What Split by item says about a bill and the people on it. Kept apart from
 * the page so it can be tested: these are the sentences someone goes by when
 * they decide whether a scan was read right.
 */

import { itemsOf, type Item, type Itemised, type Reckoned, type Slip, type SlipSum } from './itemised';

/** "Om", "Om and Asha", "Om, Asha and 3 more", "Everyone": who's on a line, for a row that's closed. */
export function whoLine(names: readonly string[], everyone: number): string {
  if (names.length === 0) return 'Nobody yet';
  if (names.length === everyone && everyone > 2) return 'Everyone';
  if (names.length <= 2) return names.join(' and ');
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/**
 * A letter or two for each person, by id, to tell them apart on a small round
 * chip: the first letter of the name, and more of it when someone else there
 * starts with the same one. Two Rahuls go by both their names: RS and RV.
 */
export function initialsOf(people: ReadonlyArray<{ id: string; displayName: string }>): Map<string, string> {
  const ways: Array<(name: string) => string> = [
    (n) => start(n, 1),
    (n) => start(n, 2),
    (n) =>
      n
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => start(w, 1))
        .join(''),
    (n) => start(n, 3),
  ];
  const short = new Map<string, string>();
  for (const p of people) {
    const name = p.displayName.trim();
    const own = ways.find((way) => people.every((o) => o.id === p.id || way(o.displayName.trim()) !== way(name)));
    short.set(p.id, (own ?? ways[1]!)(name) || '?');
  }
  return short;
}

/** The first `n` characters, taken whole (a name can start with an emoji), as "As". */
const start = (name: string, n: number) => {
  const [first = '', ...rest] = [...name].slice(0, n);
  return first.toUpperCase() + rest.join('').toLowerCase();
};

/** What to call a line: its name, or where it is. */
export const labelOf = (items: readonly Item[], item: Item) => item.name.trim() || `Item ${items.indexOf(item) + 1}`;

/** What to call a bill, where there's more than one: where it's from, or which it is. */
export const slipName = ({ slips }: Itemised, n: number) => slips[n]!.place ?? `Bill ${n + 1}`;

/** `wrong` is for what someone should look into. */
export interface Said {
  text: string;
  tone: 'right' | 'plain' | 'wrong';
}

/**
 * Whether what's on the page comes to what the scanned bill says it does.
 * Null for a bill typed in. One that did, and doesn't since something was
 * changed, is only told the difference: they took off the service charge
 * because they didn't pay it, and don't need sending back over the prices.
 */
export function checkLine({ scanned }: Slip, { gap }: SlipSum, fmt: (minor: number) => string): Said | null {
  if (!scanned) return null;
  if (scanned.total === null || gap === null) return { text: 'The bill’s total couldn’t be read. Check this comes to what you paid.', tone: 'plain' };
  const total = fmt(scanned.total);
  if (gap === 0) return { text: `Matches the bill’s total, ${total}.`, tone: 'right' };
  const differs = `This is ${fmt(Math.abs(gap))} ${gap > 0 ? 'less' : 'more'} than the bill’s total, ${total}.`;
  if (scanned.fits) return { text: differs, tone: 'plain' };
  return { text: `${differs} Check the prices, or ${gap > 0 ? 'add what’s missing' : 'take off what isn’t on the bill'}.`, tone: 'wrong' };
}

/**
 * What's left to do before it can be saved, or that there's nothing. `paid` is
 * who paid, "you" or a name: someone who scanned before anything else has gone
 * past where the form asks.
 */
export function leftLine(bill: Itemised, sum: Reckoned, { fmt, canScan, paid }: { fmt: (minor: number) => string; canScan: boolean; paid: string }): Said {
  if (sum.lines === 0) {
    return { text: canScan ? 'Scan the bill or add what was on it, then tap who had each thing.' : 'Add what was on the bill, then tap who had each thing.', tone: 'plain' };
  }
  const [blank, ...blanks] = sum.unpriced;
  const items = itemsOf(bill);
  // On nobody, so it can't be saved: said before what only might be wrong.
  if (sum.stray) return { text: 'There’s a charge on a bill with no prices. Add them, or take it off.', tone: 'wrong' };
  if (sum.total <= 0 || sum.slips.some((s) => s.total < 0)) return { text: 'More is taken off than there is on the bill.', tone: 'wrong' };
  const [first, ...more] = sum.nobody;
  if (first && more.length === 0) return { text: `${labelOf(items, first)} has nobody on it yet. Tap whoever had it.`, tone: 'plain' };
  if (first) return { text: `${more.length + 1} items have nobody on them yet.`, tone: 'plain' };
  if (blank) return { text: `${blanks.length === 0 ? `${labelOf(items, blank)} has` : `${blanks.length + 1} items have`} no price yet.`, tone: 'wrong' };
  // The line at the top is out of sight by the end of a long bill.
  const off = sum.slips.flatMap(({ gap }, n) => (gap ? [{ gap, n }] : []));
  const [one] = off;
  const short =
    off.length > 1
      ? 'These don’t come to the bills’ totals. '
      : one
        ? `${fmt(Math.abs(one.gap))} ${one.gap > 0 ? 'less' : 'more'} than the ${bill.slips.length > 1 ? `total of ${slipName(bill, one.n)}` : 'bill’s total'}. `
        : '';
  return { text: `${short}Paid by ${paid}.`, tone: 'plain' };
}

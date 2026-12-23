/**
 * A bill as it stands on Split by item (ItemSplit): its lines and who had
 * them, and what's under them. Typed in, or put there by a scan (readBill.ts)
 * for someone to check and go on from.
 *
 * Amounts are kept as they're typed. `reckon` is what they come to.
 *
 * Pure, so it runs under vitest.
 */

import { amountAsTyped, parseAmount } from '@sattle/core';

import type { Bill } from './readBill';
import { shareBills, type BillShares } from './shareBill';

/** A line on the bill. `who` are the members who had it. */
export interface Item {
  key: number;
  /** "4 × Pint" when there was more than one. */
  name: string;
  price: string;
  who: string[];
}

/** GST, a service charge, a discount: something under the lines, which everyone pays by what they had. */
export interface Extra {
  key: number;
  name: string;
  /** Null for the percent in its name, of whatever the bill comes to: "GST 5%" until an amount is typed. */
  amount: string | null;
  /** Taken off. */
  minus: boolean;
}

/** What a scanned bill said about itself. */
export interface Scanned {
  /** What it comes to, or null when that couldn't be read. */
  total: number | null;
  /** What was read off it came to that. */
  fits: boolean;
  /** It shows GST that its prices already have in them. */
  taxInside: boolean;
}

/** One bill of those on the page. Mostly there's the one. */
export interface Slip {
  key: number;
  /** Where it's from, if that was read off it. */
  place: string | null;
  items: Item[];
  extras: Extra[];
  /** Null for one typed in. */
  scanned: Scanned | null;
}

/**
 * What's on the page. Two bills for the one meal, the food's and the bar's,
 * stay two: each has its own taxes, on its own lines, and its own total to
 * check against. A line's key, and a charge's, is its own over all of them.
 */
export interface Itemised {
  slips: Slip[];
  /** Who was there, once that's been said. Until then it's whoever the form has in the split. */
  there: string[] | null;
}

export const blankItem = (key: number, price = ''): Item => ({ key, name: '', price, who: [] });
export const blank = (): Itemised => ({ slips: [{ key: 0, place: null, items: [blankItem(0)], extras: [], scanned: null }], there: null });

/** Every line on the page, down it. */
export const itemsOf = (bill: Itemised) => bill.slips.flatMap((s) => s.items);
const extrasOf = (bill: Itemised) => bill.slips.flatMap((s) => s.extras);
const after = (of: ReadonlyArray<{ key: number }>) => Math.max(-1, ...of.map((x) => x.key)) + 1;
/** A key no line has, and one no charge has. */
export const nextItem = (bill: Itemised) => after(itemsOf(bill));
export const nextExtra = (bill: Itemised) => after(extrasOf(bill));

const isWritten = (i: Item) => i.name.trim() !== '' || i.price.trim() !== '';
/** How many lines have anything on them. */
export const written = (bill: Itemised) => itemsOf(bill).filter(isWritten).length;

/** Paise a bill's total can be off by for having been rounded to the rupee. */
const ROUNDED = 100;
/** A tax by its name, as a word of its own: "Taxi" and "Private dining" aren't. */
const TAX = /(?:^|[^a-z])(?:[csi]|ut)?(?:gst|vat|tax|taxes|cess)(?![a-z])/i;
const GST = /(?:^|[^a-z])(?:[csi]|ut)?gst(?![a-z])/i;
/** What there's no tax on, though it's under the lines with the rest. */
const UNTAXED = /(?:^|[^a-z])(?:tips?|gratuity|round(?:ed|ing)?)(?![a-z])/i;
const percentIn = (name: string) => Number(/(\d+(?:\.\d+)?)\s*%/.exec(name)?.[1] ?? 0);

/** What each thing under the lines comes to, below nothing for what's taken off. */
function worthOf(extras: readonly Extra[], lines: number, currency: string): number[] {
  const worth = (e: Extra, of: number) => (e.minus ? -1 : 1) * (e.amount === null ? Math.round((of * percentIn(e.name)) / 100) : parseAmount(e.amount, currency));
  // GST is on what's charged for: the lines, less a discount, and a service charge.
  const charged = extras.filter((e) => !TAX.test(e.name) && !UNTAXED.test(e.name)).reduce((sum, e) => sum + worth(e, lines), lines);
  return extras.map((e) => worth(e, TAX.test(e.name) ? charged : lines));
}

/** What one bill comes to. */
export interface SlipSum {
  /** Its lines alone. */
  lines: number;
  /** Its lines and what's under them. */
  total: number;
  /** What each of its `extras` comes to, in their order. */
  worth: number[];
  /** What rounding to the rupee makes up, on a bill that says its total. Shared with the rest. */
  round: number;
  /** How much more the bill says than this comes to, or null when nothing says. */
  gap: number | null;
}

export interface Reckoned extends BillShares {
  /** Each bill by itself, in the page's order. */
  slips: SlipSum[];
  /** The lines that cost something and nobody has yet. */
  nobody: Item[];
  /** The lines that have a name or someone on them, and no price that can be read. One that's free says 0. */
  unpriced: Item[];
  /** There's a charge on a bill with no price over it, so it's on nobody. */
  stray: boolean;
  /** Every paisa of it is on someone, and nobody's below nothing: it can be saved. */
  whole: boolean;
}

function sumOf(slip: Slip, currency: string): SlipSum {
  const lines = slip.items.reduce((sum, i) => sum + parseAmount(i.price, currency), 0);
  const worth = worthOf(slip.extras, lines, currency);
  const said = slip.scanned?.total ?? null;
  const plain = lines + worth.reduce((a, b) => a + b, 0);
  const left = said === null ? null : said - plain;
  const round = left !== null && Math.abs(left) <= ROUNDED ? left : 0;
  return { lines, total: plain + round, worth, round, gap: left === null ? null : left - round };
}

/** What it all comes to, and what each of these people do. */
export function reckon(bill: Itemised, memberIds: readonly string[], currency: string): Reckoned {
  const slips = bill.slips.map((s) => sumOf(s, currency));
  const items = itemsOf(bill);
  const price = (i: Item) => parseAmount(i.price, currency);
  const shares = shareBills(
    bill.slips.map((s, n) => ({ lines: s.items.map((i) => ({ price: price(i), who: i.who })), under: [...slips[n]!.worth, slips[n]!.round] })),
    memberIds
  );
  const nobody = items.filter((i) => price(i) > 0 && !i.who.some((id) => memberIds.includes(id)));
  const stray = slips.some((s) => s.lines === 0 && s.worth.some((w) => w !== 0));
  return {
    ...shares,
    slips,
    nobody,
    unpriced: items.filter((i) => price(i) === 0 && !/^\D*0+(\.0*)?\D*$/.test(i.price) && (isWritten(i) || i.who.some((id) => memberIds.includes(id)))),
    stray,
    whole: shares.total > 0 && nobody.length === 0 && !stray && slips.every((s) => s.total >= 0),
  };
}

/**
 * Who was there, in the group's order: as said on the page, or else whoever
 * the form has in the split. A pair always were, and a form with nobody in the
 * split yet says nothing about it.
 */
export function whoWasThere(bill: Itemised, ticked: readonly string[], memberIds: readonly string[]): string[] {
  if (memberIds.length < 3) return [...memberIds];
  const there = memberIds.filter((id) => (bill.there ?? ticked).includes(id));
  return there.length > 0 ? there : [...memberIds];
}

/** The same page with each line put through `change`: one, none, or a few in its place. */
export const withItems = (bill: Itemised, change: (item: Item) => Item[]): Itemised => ({
  ...bill,
  slips: bill.slips.map((s) => ({ ...s, items: s.items.flatMap(change) })),
});
export const withExtras = (bill: Itemised, change: (extra: Extra) => Extra[]): Itemised => ({
  ...bill,
  slips: bill.slips.map((s) => ({ ...s, extras: s.extras.flatMap(change) })),
});

/** With one bill of them put through `change`, by its place on the page. */
export const inSlip = (bill: Itemised, at: number, change: (slip: Slip) => Slip): Itemised => ({
  ...bill,
  slips: bill.slips.map((s, n) => (n === at ? change(s) : s)),
});

/** Without this line. The last one on a bill takes the bill with it, while there's another. */
export function withoutItem(bill: Itemised, key: number): Itemised {
  const { slips, ...rest } = withItems(bill, (i) => (i.key === key ? [] : [i]));
  const left = slips.filter((s) => s.items.length > 0);
  return { ...rest, slips: left.length > 0 ? left : slips };
}

/**
 * With this person there, or not. The last one there stays. What they had is left on the lines, where it
 * counts for nothing while they aren't there, so that a slip of the finger loses none of it.
 */
export function setThere(bill: Itemised, id: string, now: readonly string[]): Itemised {
  const there = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
  if (there.length === 0) return bill;
  return { ...bill, there };
}

/** A line for GST, as it's mostly charged: what's missing from a bill that says its total, or else 5% of what's on it. */
export function gstFor(key: number, { gap, lines }: SlipSum): Extra {
  const five = Math.round(lines / 20);
  const known = gap !== null && gap > 0;
  return {
    key,
    name: !known || Math.abs(gap - five) <= ROUNDED ? 'GST 5%' : 'GST',
    amount: known ? amountAsTyped(gap) : null,
    minus: false,
  };
}

/** Whether there's a line for GST under the others. */
export const hasGst = (slip: Slip) => slip.extras.some((e) => GST.test(e.name));

/** How many of something a line is for, from the front of its name: "4 × Pint" is 4 of "Pint". */
export function countOf(name: string): { count: number; name: string } {
  const m = /^\s*(\d{1,3})\s*[x×]\s*(?=\S)/i.exec(name);
  return m ? { count: Number(m[1]), name: name.slice(m[0].length) } : { count: 1, name };
}

/** The most of something it's any help to have a line each for. */
const MOST_APART = 10;
/** How many lines this one could be, for four pints that four people had: 1 when it's one thing, or someone who's there has it already. */
export function apartFor(item: Item, currency: string, there: readonly string[]): number {
  const { count } = countOf(item.name);
  return !item.who.some((id) => there.includes(id)) && count >= 2 && count <= MOST_APART && parseAmount(item.price, currency) >= count ? count : 1;
}

/** With a line for each one of what was on this line together, the odd paise on the first of them. */
export function setApart(bill: Itemised, key: number, currency: string, there: readonly string[]): Itemised {
  const next = nextItem(bill);
  return withItems(bill, (item) => {
    const count = item.key === key ? apartFor(item, currency, there) : 1;
    if (count === 1) return [item];
    const price = parseAmount(item.price, currency);
    const each = Math.floor(price / count);
    const { name } = countOf(item.name);
    return Array.from({ length: count }, (_, n) => ({
      key: n === 0 ? item.key : next + n - 1,
      name,
      price: amountAsTyped(each + (n < price - each * count ? 1 : 0), currency),
      who: [],
    }));
  });
}

/** A scanned bill, with nobody on any of it yet. */
export function fromBill(bill: Bill): Itemised {
  const items = bill.items.map((item, key) => ({
    key,
    name: item.quantity === 1 ? item.name : `${item.quantity} × ${item.name}`,
    price: amountAsTyped(item.price),
    who: [],
  }));
  // The rounding is worked out from the total, so that it's still right once a price is changed. One of
  // more than a rupee is a sum like the others: a till that rounds to the ten, or takes the odd ₹3 off.
  const extras = bill.charges
    .filter((c) => bill.total === null || c.label !== 'Round off' || Math.abs(c.amount) > ROUNDED)
    .map((c, key) => ({ key, name: c.label, amount: amountAsTyped(Math.abs(c.amount)), minus: c.amount < 0 }));
  const slip: Slip = { key: 0, place: bill.place, items, extras, scanned: { total: bill.total, fits: false, taxInside: bill.taxInside } };
  slip.scanned!.fits = sumOf(slip, 'INR').gap === 0;
  return { slips: [slip], there: null };
}

/** The bills that were scanned together, one after another. */
export const fromBills = (bills: readonly Bill[]): Itemised => bills.map(fromBill).reduce(addTo);

/** A scanned bill in place of what's there. Who was there stays. */
export const replaceWith = (bill: Itemised, scan: Itemised): Itemised => ({ ...scan, there: bill.there });

/** Two bills for the one meal: the food's, then the bar's. */
export function addTo(bill: Itemised, scan: Itemised): Itemised {
  const had = bill.slips.map((s) => ({ ...s, items: s.items.filter(isWritten) })).filter((s) => s.items.length > 0);
  const [item, extra] = [nextItem(bill), nextExtra(bill)];
  const more = scan.slips.map((s) => ({
    ...s,
    key: after(bill.slips) + s.key,
    items: s.items.map((i) => ({ ...i, key: item + i.key })),
    extras: s.extras.map((e) => ({ ...e, key: extra + e.key })),
  }));
  return { slips: [...had, ...more], there: bill.there };
}

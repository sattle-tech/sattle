import { formatAmount } from '@sattle/core';
import { describe, expect, it } from 'vitest';

import { reckon, type Item, type Itemised, type Scanned, type Slip } from './itemised';
import { checkLine, initialsOf, leftLine, slipName, whoLine } from './words';

const GROUP = ['yash', 'om', 'priya'];
const fmt = (minor: number) => formatAmount(minor, 'INR');
const slip = (lines: Array<[string, string, string[]]>, more: Partial<Slip> = {}): Slip => ({
  key: 0,
  place: null,
  items: lines.map(([name, price, who], key): Item => ({ key, name, price, who })),
  extras: [],
  scanned: null,
  ...more,
});
const page = (...slips: Slip[]): Itemised => ({ slips, there: null });
const bill = (lines: Array<[string, string, string[]]>, more: Partial<Slip> = {}) => page(slip(lines, more));
const scanned = (total: number | null, fits = true): Scanned => ({ total, fits, taxInside: false });

describe('whoLine', () => {
  it('names two or three, and counts the rest', () => {
    expect(whoLine([], 9)).toBe('Nobody yet');
    expect(whoLine(['Asha'], 9)).toBe('Asha');
    expect(whoLine(['Asha', 'Priya'], 9)).toBe('Asha and Priya');
    expect(whoLine(['Asha', 'Priya', 'Om'], 9)).toBe('Asha, Priya and Om');
    expect(whoLine(['Asha', 'Priya', 'Om', 'Yash', 'Dev'], 9)).toBe('Asha, Priya and 3 more');
    expect(whoLine(['Asha', 'Priya', 'Om', 'Yash', 'Dev'], 5)).toBe('Everyone');
  });
});

describe('initialsOf', () => {
  const of = (...names: string[]) => [...initialsOf(names.map((displayName, i) => ({ id: String(i), displayName }))).values()];

  it('is one letter each while that tells them apart', () => {
    expect(of('Yash', 'om', 'Priya')).toEqual(['Y', 'O', 'P']);
  });

  it('is more of the name for the ones who start the same, and only for them', () => {
    expect(of('Asha', 'Aman', 'Priya')).toEqual(['As', 'Am', 'P']);
  });

  it('is both names for two people who share the first', () => {
    expect(of('Rahul Sharma', 'Rahul Verma')).toEqual(['RS', 'RV']);
  });

  it('gives up on telling apart two with one name, rather than leave either blank', () => {
    expect(of('Om', 'Om')).toEqual(['Om', 'Om']);
  });

  it('takes an emoji whole', () => {
    expect(of('🦊 Fox', 'Bob')).toEqual(['🦊', 'B']);
  });
});

describe('checkLine', () => {
  const lines = (price: string, more: Scanned) => {
    const b = bill([['Thali', price, []]], { scanned: more });
    return checkLine(b.slips[0]!, reckon(b, GROUP, 'INR').slips[0]!, fmt);
  };

  it('says nothing about a bill typed in', () => {
    const b = bill([['Thali', '640', []]]);
    expect(checkLine(b.slips[0]!, reckon(b, GROUP, 'INR').slips[0]!, fmt)).toBeNull();
  });

  it('says it matches, with paise of rounding left out of it', () => {
    expect(lines('3026', scanned(302_600))).toEqual({ text: 'Matches the bill’s total, ₹3,026.', tone: 'right' });
    expect(lines('3025.60', scanned(302_600))).toEqual({ text: 'Matches the bill’s total, ₹3,026.', tone: 'right' });
  });

  it('says how far off it is, and what to do about it', () => {
    expect(lines('2906', scanned(302_600, false))).toEqual({
      text: 'This is ₹120 less than the bill’s total, ₹3,026. Check the prices, or add what’s missing.',
      tone: 'wrong',
    });
    expect(lines('3146', scanned(302_600, false))).toEqual({
      text: 'This is ₹120 more than the bill’s total, ₹3,026. Check the prices, or take off what isn’t on the bill.',
      tone: 'wrong',
    });
  });

  it('only says how far off it is once someone has changed one that matched', () => {
    expect(lines('2764', scanned(302_600))).toEqual({ text: 'This is ₹262 less than the bill’s total, ₹3,026.', tone: 'plain' });
  });

  it('says when there’s no total to go by', () => {
    expect(lines('2764', scanned(null, false))).toEqual({
      text: 'The bill’s total couldn’t be read. Check this comes to what you paid.',
      tone: 'plain',
    });
  });
});

describe('leftLine', () => {
  const left = (b: Itemised, canScan = false) => leftLine(b, reckon(b, GROUP, 'INR'), { fmt, canScan, paid: 'you' }).text;

  it('says how to start, by what the phone can do', () => {
    expect(left(bill([['', '', []]]))).toBe('Add what was on the bill, then tap who had each thing.');
    expect(left(bill([['', '', []]]), true)).toBe('Scan the bill or add what was on it, then tap who had each thing.');
  });

  it('names the one line that’s left, by its place if it has no name, and counts more', () => {
    expect(left(bill([['Thali', '640', []], ['Wine', '100', ['om']]]))).toBe('Thali has nobody on it yet. Tap whoever had it.');
    expect(left(bill([['Wine', '100', ['om']], ['', '80', []]]))).toBe('Item 2 has nobody on it yet. Tap whoever had it.');
    expect(left(bill([['Thali', '640', []], ['Wine', '100', []]]))).toBe('2 items have nobody on them yet.');
  });

  it('is who paid once there’s nothing left, and how far off the bill it is', () => {
    expect(left(bill([['Thali', '640', ['om']]]))).toBe('Paid by you.');
    expect(left(bill([['Thali', '640', ['om']]], { scanned: scanned(76_000, false) }))).toBe('₹120 less than the bill’s total. Paid by you.');
  });

  it('won’t have more taken off than there is', () => {
    const extras = [{ key: 0, name: 'Discount', amount: '700', minus: true }];
    expect(left(bill([['Thali', '640', ['om']]], { extras }))).toBe('More is taken off than there is on the bill.');
  });

  it('says so of a line with no price, once the rest have someone', () => {
    expect(left(bill([['Thali', '640', ['om']], ['Lassi', '', ['yash']]]))).toBe('Lassi has no price yet.');
    expect(left(bill([['Thali', '640', ['om']], ['Lassi', '', ['yash']], ['', '60..50', []]]))).toBe('2 items have no price yet.');
    expect(left(bill([['Thali', '640', []], ['Lassi', '', ['yash']]]))).toBe('Thali has nobody on it yet. Tap whoever had it.');
    expect(left(bill([['Thali', '640', ['om']], ['Papad', '0', []]]))).toBe('Paid by you.');
  });

  it('says which of two bills is off, and when both are', () => {
    const food = (total: number) => slip([['Thali', '640', ['om']]], { place: 'The Copper Ladle', scanned: scanned(total, false) });
    const bar = (total: number) => slip([['Wine', '100', ['om']]], { scanned: scanned(total, false) });
    expect(left(page(food(64_000), bar(10_000)))).toBe('Paid by you.');
    expect(left(page(food(76_000), bar(10_000)))).toBe('₹120 less than the total of The Copper Ladle. Paid by you.');
    expect(left(page(food(64_000), bar(5_000)))).toBe('₹50 more than the total of Bill 2. Paid by you.');
    expect(left(page(food(76_000), bar(5_000)))).toBe('These don’t come to the bills’ totals. Paid by you.');
  });

  it('won’t have a charge with no price to go by, or one of two bills below nothing', () => {
    const extras = [{ key: 0, name: 'GST', amount: '50', minus: false }];
    expect(left(page(slip([['Thali', '640', ['om']]]), slip([['Wine', '', []]], { extras })))).toBe('There’s a charge on a bill with no prices. Add them, or take it off.');
    const off = [{ key: 0, name: 'Discount', amount: '200', minus: true }];
    expect(left(page(slip([['Thali', '640', ['om']]]), slip([['Wine', '100', ['om']]], { extras: off })))).toBe('More is taken off than there is on the bill.');
  });
});

describe('slipName', () => {
  it('is where a bill’s from, or which it is', () => {
    const both = page(slip([], { place: 'The Copper Ladle' }), slip([]));
    expect(both.slips.map((_, n) => slipName(both, n))).toEqual(['The Copper Ladle', 'Bill 2']);
  });
});

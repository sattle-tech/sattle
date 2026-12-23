import { describe, expect, it } from 'vitest';

import {
  addTo,
  apartFor,
  blank,
  blankItem,
  countOf,
  fromBill,
  fromBills,
  gstFor,
  hasGst,
  itemsOf,
  reckon,
  replaceWith,
  setApart,
  setThere,
  whoWasThere,
  withoutItem,
  written,
  type Extra,
  type Itemised,
  type Scanned,
  type Slip,
} from './itemised';
import type { Bill } from './readBill';

const GROUP = ['yash', 'om', 'priya'];

const DINNER: Bill = {
  place: 'The Copper Ladle',
  items: [
    { name: 'Masala Dosa', quantity: 2, price: 16_000 },
    { name: 'Filter Coffee', quantity: 1, price: 3_000 },
    { name: 'Kaju Katli', quantity: 0.5, price: 48_000 },
  ],
  charges: [
    { label: 'Discount', amount: -7_000 },
    { label: 'GST 5%', amount: 3_000 },
    { label: 'Round off', amount: 45 },
  ],
  total: 63_045,
  taxInside: false,
};

/** One bill: names, prices, who. Typed in, unless `more` has what it says of itself. */
const slip = (lines: Array<[string, string, string[]]>, more: Partial<Slip> = {}): Slip => ({
  key: 0,
  place: null,
  items: lines.map(([name, price, who], key) => ({ key, name, price, who })),
  extras: [],
  scanned: null,
  ...more,
});
const page = (...slips: Slip[]): Itemised => ({ slips, there: null });
const typed = (...lines: Array<[string, string, string[]]>): Itemised => page(slip(lines));
/** The page's one bill. */
const only = ({ slips }: Itemised): Slip => {
  expect(slips).toHaveLength(1);
  return slips[0]!;
};
/** What a page with one bill comes to, that bill's own sums with the rest. */
const sums = (bill: Itemised) => {
  const all = reckon(bill, GROUP, 'INR');
  return { ...all.slips[0]!, total: all.total, each: all.each, nobody: all.nobody };
};
const said = (total: number | null): Scanned => ({ total, fits: false, taxInside: false });

describe('a scanned bill, put on the page', () => {
  it('has each thing with how many there were, what’s under them, and nobody on it', () => {
    const bill = only(fromBill(DINNER));
    expect(bill.place).toBe('The Copper Ladle');
    expect(bill.items).toEqual([
      { key: 0, name: '2 × Masala Dosa', price: '160', who: [] },
      { key: 1, name: 'Filter Coffee', price: '30', who: [] },
      { key: 2, name: '0.5 × Kaju Katli', price: '480', who: [] },
    ]);
    expect(bill.extras).toEqual([
      { key: 0, name: 'Discount', amount: '70', minus: true },
      { key: 1, name: 'GST 5%', amount: '30', minus: false },
    ]);
    expect(bill.scanned).toEqual({ total: 63_045, fits: true, taxInside: false });
  });

  it('works the rounding out from the total, and says how far off the rest is', () => {
    const bill = fromBill(DINNER);
    expect(sums(bill)).toMatchObject({ total: 63_045, round: 45, gap: 0 });
    // A price put wrong is more than rounding.
    itemsOf(bill)[1]!.price = '20';
    expect(sums(bill)).toMatchObject({ total: 62_000, round: 0, gap: 1_045 });
    itemsOf(bill)[1]!.price = '130';
    expect(sums(bill)).toMatchObject({ total: 73_000, round: 0, gap: -9_955 });
  });

  it('keeps a rounding of more than a rupee, which the total alone can’t tell from a wrong price', () => {
    const bill = fromBill({ ...DINNER, charges: [{ label: 'Round off', amount: -350 }], total: 66_650 });
    expect(only(bill).extras).toEqual([{ key: 0, name: 'Round off', amount: '3.5', minus: true }]);
    expect(only(bill).scanned?.fits).toBe(true);
    expect(sums(bill)).toMatchObject({ total: 66_650, round: 0, gap: 0 });
  });

  it('keeps the rounding as it’s printed when the total couldn’t be read', () => {
    const bill = fromBill({ ...DINNER, total: null });
    expect(only(bill).extras.map((e) => [e.name, e.amount])).toEqual([['Discount', '70'], ['GST 5%', '30'], ['Round off', '0.45']]);
    expect(only(bill).scanned).toMatchObject({ total: null, fits: false });
    expect(sums(bill)).toMatchObject({ total: 63_045, round: 0, gap: null });
  });

  it('gives out every paisa of it once everything has someone', () => {
    const bill = fromBill(DINNER);
    itemsOf(bill).forEach((item, i) => (item.who = [GROUP[i]!, 'priya']));
    const { each, total, nobody } = reckon(bill, GROUP, 'INR');
    expect(nobody).toEqual([]);
    expect([...each.values()].reduce((a, b) => a + b, 0)).toBe(total);
  });
});

describe('what’s under the lines', () => {
  const lines: Array<[string, string, string[]]> = [['Fish', '900', ['yash']], ['Juice', '100', ['om']]];
  const under = (...extras: Array<Omit<Extra, 'key'>>) => sums(page(slip(lines, { extras: extras.map((e, key) => ({ key, ...e })) })));

  it('follows the lines by the percent in its name until an amount is typed', () => {
    const gst = { name: 'GST 5%', amount: null, minus: false };
    expect(under(gst).worth).toEqual([5_000]);
    expect(under({ ...gst, name: 'GST 18%' }).worth).toEqual([18_000]);
    expect(under({ ...gst, name: 'GST' }).worth).toEqual([0]);
    expect(under({ ...gst, amount: '48.50' }).worth).toEqual([4_850]);
  });

  it('has GST on the service charge too, and not on what’s taken off', () => {
    expect(
      under({ name: 'Service charge 10%', amount: null, minus: false }, { name: 'Discount', amount: '200', minus: true }, { name: 'GST 5%', amount: null, minus: false })
    ).toMatchObject({ worth: [10_000, -20_000, 4_500], total: 94_500 });
  });

  it('has no GST on a tip or a round off', () => {
    const gst = { name: 'GST 5%', amount: null, minus: false };
    for (const name of ['Tip', 'Gratuity', 'Round off']) {
      expect(under(gst, { name, amount: '200', minus: false }).worth, name).toEqual([5_000, 20_000]);
    }
    for (const name of ['Service charge', 'Packing', 'Private dining', 'Taxi']) {
      expect(under(gst, { name, amount: '200', minus: false }).worth, name).toEqual([6_000, 20_000]);
    }
  });

  it('has no tax on another tax', () => {
    for (const name of ['VAT 10%', 'CGST', 'Service tax', 'Cess']) {
      expect(under({ name: 'GST 5%', amount: null, minus: false }, { name, amount: '200', minus: false }).worth, name).toEqual([5_000, 20_000]);
    }
  });
});

describe('who is still to say', () => {
  it('is on the lines that cost something, not on a blank one', () => {
    const bill = typed(['Thali', '640', []], ['Wine', '100', ['om']], ['', '', []]);
    expect(reckon(bill, GROUP, 'INR').nobody.map((i) => i.name)).toEqual(['Thali']);
    expect(written(bill)).toBe(2);
    expect(written(blank())).toBe(0);
  });

  it('counts someone who has left the group as nobody', () => {
    expect(reckon(typed(['Thali', '640', ['gone']]), GROUP, 'INR').nobody).toHaveLength(1);
  });

  it('isn’t on a line with no price, which is one still to be typed, or one that’s free', () => {
    const bill = typed(['Thali', '640', ['om']], ['Lassi', '', ['yash']], ['', '60..50', []], ['', '', ['yash']], ['Papad', '0', []], ['Mint', '0.00', []], ['', '', []]);
    const { nobody, unpriced } = reckon(bill, GROUP, 'INR');
    expect(nobody).toEqual([]);
    expect(unpriced.map((i) => i.key)).toEqual([1, 2, 3]);
  });
});

describe('whether it can be saved', () => {
  const whole = (...slips: Slip[]) => reckon(page(...slips), GROUP, 'INR').whole;
  const charge = (amount: string, minus = false): Extra[] => [{ key: 0, name: 'Charge', amount, minus }];

  it('is once every line with a price has someone', () => {
    expect(whole(slip([['Thali', '640', ['om']], ['', '', []]]))).toBe(true);
    expect(whole(slip([['Thali', '640', ['om']], ['Wine', '100', []]]))).toBe(false);
    expect(whole(slip([['', '', []]]))).toBe(false);
  });

  it('isn’t with a charge and no price for it to go by, on its own or beside a bill that’s done', () => {
    const charged = slip([['Thali', '', ['om']]], { extras: charge('50') });
    expect(whole(charged)).toBe(false);
    expect(reckon(page(charged), GROUP, 'INR')).toMatchObject({ total: 0, stray: true });
    expect(whole(slip([['Thali', '640', ['om']]]), charged)).toBe(false);
  });

  it('isn’t with more taken off a bill than there is on it, whatever the other one comes to', () => {
    expect(whole(slip([['Thali', '640', ['om']]], { extras: charge('640', true) }))).toBe(false);
    expect(whole(slip([['Thali', '640', ['om']]]), slip([['Wine', '100', ['yash']]], { extras: charge('200', true) }))).toBe(false);
    // One that was on the house is nothing, and that's as it should be.
    expect(whole(slip([['Thali', '640', ['om']]]), slip([['Wine', '100', ['yash']]], { extras: charge('100', true) }))).toBe(true);
  });
});

describe('who was there', () => {
  it('is whoever the form has in the split until someone says', () => {
    expect(whoWasThere(blank(), ['priya', 'om'], GROUP)).toEqual(['om', 'priya']);
    expect(whoWasThere({ ...blank(), there: ['yash'] }, ['priya', 'om'], GROUP)).toEqual(['yash']);
  });

  it('is everyone when the form has nobody, when everyone said has left, and always for two', () => {
    expect(whoWasThere(blank(), [], GROUP)).toEqual(GROUP);
    expect(whoWasThere({ ...blank(), there: ['gone'] }, [], GROUP)).toEqual(GROUP);
    expect(whoWasThere(blank(), ['om'], ['yash', 'om'])).toEqual(['yash', 'om']);
  });

  it('counts someone who wasn’t for nothing, keeps what they had, and won’t take off the last', () => {
    const bill = page(slip([['Thali', '640', ['om', 'yash']]]), slip([['Wine', '100', ['om']]]));
    const without = setThere(bill, 'om', GROUP);
    expect(without.there).toEqual(['yash', 'priya']);
    const sum = reckon(without, ['yash', 'priya'], 'INR');
    expect(sum.each).toEqual(new Map([['yash', 640_00], ['priya', 0]]));
    expect(sum.nobody.map((i) => i.name)).toEqual(['Wine']);
    // Back on, a slip has lost nothing.
    const back = setThere(without, 'om', ['yash', 'priya']);
    expect(back.there).toEqual(['yash', 'priya', 'om']);
    expect(itemsOf(back)).toEqual(itemsOf(bill));
    expect(setThere(bill, 'om', ['om'])).toBe(bill);
  });
});

describe('GST added by hand', () => {
  const thali: Array<[string, string, string[]]> = [['Thali', '640', ['om']]];
  const gst = (total?: number) => gstFor(3, sums(page(slip(thali, { scanned: total === undefined ? null : said(total) }))));

  it('is 5% of what’s there, and follows it', () => {
    expect(gst()).toEqual({ key: 3, name: 'GST 5%', amount: null, minus: false });
    expect(hasGst(slip(thali))).toBe(false);
    expect(hasGst(slip(thali, { extras: [gst()] }))).toBe(true);
  });

  it('is what’s missing on a bill that says its total, at 5% only if that’s what it is', () => {
    expect(gst(67_200)).toMatchObject({ name: 'GST 5%', amount: '32' });
    expect(gst(75_520)).toMatchObject({ name: 'GST', amount: '115.2' });
  });
});

describe('a line each', () => {
  it('reads how many from the front of the name', () => {
    expect(countOf('4 × Pint')).toEqual({ count: 4, name: 'Pint' });
    expect(countOf('12x Butter Naan')).toEqual({ count: 12, name: 'Butter Naan' });
    expect(countOf('7 Up')).toEqual({ count: 1, name: '7 Up' });
    expect(countOf('0.5 × Kaju Katli')).toEqual({ count: 1, name: '0.5 × Kaju Katli' });
    expect(countOf('4 × ')).toEqual({ count: 1, name: '4 × ' });
  });

  it('is for a few of something nobody has yet', () => {
    const line = { ...blankItem(0), name: '4 × Pint', price: '1560' };
    expect(apartFor(line, 'INR', GROUP)).toBe(4);
    expect(apartFor({ ...line, who: ['om'] }, 'INR', GROUP)).toBe(1);
    expect(apartFor({ ...line, price: '' }, 'INR', GROUP)).toBe(1);
    expect(apartFor({ ...line, name: '40 × Tandoori Roti' }, 'INR', GROUP)).toBe(1);
    expect(apartFor({ ...line, name: 'Pint' }, 'INR', GROUP)).toBe(1);
  });

  it('puts them where the line was, with the odd paise on the first', () => {
    const bill = typed(['Nachos', '300', ['om']], ['3 × Pint', '100', []], ['Fries', '90', []]);
    const apart = setApart(bill, 1, 'INR', GROUP);
    expect(itemsOf(apart).map((i) => [i.name, i.price])).toEqual([['Nachos', '300'], ['Pint', '33.34'], ['Pint', '33.33'], ['Pint', '33.33'], ['Fries', '90']]);
    expect(new Set(itemsOf(apart).map((i) => i.key)).size).toBe(5);
    expect(reckon(apart, GROUP, 'INR').total).toBe(reckon(bill, GROUP, 'INR').total);
  });
});

describe('a scan over lines already there', () => {
  const FOOD: Bill = { place: 'The Copper Ladle', items: [{ name: 'Thali', quantity: 1, price: 100_000 }], charges: [{ label: 'GST 5%', amount: 5_000 }], total: 105_000, taxInside: false };
  const BAR: Bill = { place: null, items: [{ name: 'Whisky', quantity: 1, price: 200_000 }], charges: [{ label: 'VAT 20%', amount: 40_000 }], total: 240_000, taxInside: false };

  it('takes their place, and keeps who was there', () => {
    const bill = { ...typed(['Thali', '640', ['om']]), there: ['om', 'priya'] };
    expect(replaceWith(bill, fromBill(DINNER))).toEqual({ ...fromBill(DINNER), there: ['om', 'priya'] });
  });

  it('or goes after them, as a bill of its own that no key of theirs is on', () => {
    const both = addTo({ ...fromBill(DINNER), there: ['om'] }, fromBill(DINNER));
    expect(both.there).toEqual(['om']);
    expect(both.slips.map((s) => s.scanned?.total)).toEqual([63_045, 63_045]);
    expect(new Set(both.slips.map((s) => s.key)).size).toBe(2);
    expect(new Set(itemsOf(both).map((i) => i.key)).size).toBe(6);
    expect(new Set(both.slips.flatMap((s) => s.extras.map((e) => e.key))).size).toBe(4);
    const { slips, total } = reckon(both, GROUP, 'INR');
    expect(slips.map((s) => [s.round, s.gap])).toEqual([[45, 0], [45, 0]]);
    expect(total).toBe(2 * 63_045);
  });

  it('has each bill’s taxes on its own lines: whoever only ate pays none of the bar’s', () => {
    const both = addTo(fromBill(FOOD), fromBill(BAR));
    itemsOf(both)[0]!.who = ['yash'];
    itemsOf(both)[1]!.who = ['om'];
    expect(Object.fromEntries(reckon(both, GROUP, 'INR').each)).toEqual({ yash: 105_000, om: 240_000, priya: 0 });
  });

  it('has two that were scanned together the same way, under their own places', () => {
    expect(fromBills([FOOD])).toEqual(fromBill(FOOD));
    const both = fromBills([FOOD, { ...BAR, place: 'Clove Corner' }]);
    expect(both.slips.map((s) => [s.place, s.items.length, s.scanned?.fits])).toEqual([['The Copper Ladle', 1, true], ['Clove Corner', 1, true]]);
    expect(new Set(itemsOf(both).map((i) => i.key)).size).toBe(2);
    expect(reckon(both, GROUP, 'INR').total).toBe(345_000);
  });

  it('leaves a percent on the lines it was on', () => {
    const thali = page(slip([['Thali', '600', ['om']]], { extras: [{ key: 0, name: 'GST 5%', amount: null, minus: false }] }));
    expect(reckon(addTo(thali, fromBill(FOOD)), GROUP, 'INR').total).toBe(63_000 + 105_000);
  });

  it('still says when it’s short of its own total, after lines that were typed', () => {
    const both = addTo(typed(['Thali', '640', ['om']], ['', '', []]), fromBill({ ...FOOD, total: 129_000 }));
    expect(both.slips.map((s) => s.items.length)).toEqual([1, 1]);
    const { slips, total } = reckon(both, GROUP, 'INR');
    expect(slips.map((s) => s.gap)).toEqual([null, 24_000]);
    expect(total).toBe(64_000 + 105_000);
  });

  it('has the place of a bill with nothing on it', () => {
    expect(only(addTo(blank(), fromBill(FOOD))).place).toBe('The Copper Ladle');
  });
});

describe('taking a line away', () => {
  it('takes its bill too when there’s nothing else on that one, and there’s another', () => {
    const both = page(slip([['Thali', '640', []], ['Lassi', '90', []]]), { ...slip([]), key: 1, items: [{ key: 7, name: 'Wine', price: '100', who: [] }] });
    expect(withoutItem(both, 1).slips.map((s) => s.items.length)).toEqual([1, 1]);
    expect(only(withoutItem(both, 7)).items.map((i) => i.name)).toEqual(['Thali', 'Lassi']);
    expect(only(withoutItem(typed(['Thali', '640', []]), 0)).items).toEqual([]);
  });
});

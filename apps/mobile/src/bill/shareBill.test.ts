import { describe, expect, it } from 'vitest';

import { shareBills, type BillLine } from './shareBill';

const GROUP = ['yash', 'om', 'priya'];
const sum = (each: Map<string, number>) => [...each.values()].reduce((a, b) => a + b, 0);
/** One bill. */
const shareBill = (lines: BillLine[], under: number[], group: string[]) => shareBills([{ lines, under }], group);
const of = (each: Map<string, number>) => Object.fromEntries(each);

describe('shareBill, the lines', () => {
  it('shares each line between whoever had it, the odd paisa to the first of those owed the same', () => {
    const bill = shareBill(
      [
        { price: 64_000, who: ['yash', 'om'] },
        { price: 10_000, who: ['yash', 'om', 'priya'] },
      ],
      [],
      GROUP
    );
    expect(bill).toMatchObject({ lines: 74_000, total: 74_000 });
    expect(of(bill.each)).toEqual({ yash: 35_334, om: 35_333, priya: 3_333 });
  });

  it('goes by the group’s order, not the order people were tapped in', () => {
    const bill = shareBill([{ price: 100, who: ['priya', 'om', 'yash'] }], [], GROUP);
    expect(of(bill.each)).toEqual({ yash: 34, om: 33, priya: 33 });
  });

  it('counts a line nobody has yet in the bill, and gives it to nobody', () => {
    const bill = shareBill([{ price: 5_000, who: [] }, { price: 1_000, who: ['om'] }], [], GROUP);
    expect(bill.total).toBe(6_000);
    expect(of(bill.each)).toEqual({ yash: 0, om: 1_000, priya: 0 });
  });

  it('passes over a line with no price, and someone who has left the group', () => {
    const bill = shareBill([{ price: 0, who: ['om'] }, { price: 900, who: ['om', 'gone'] }], [], GROUP);
    expect(bill.total).toBe(900);
    expect(of(bill.each)).toEqual({ yash: 0, om: 900, priya: 0 });
  });

  it('is nothing for an empty bill', () => {
    expect(shareBill([], [], GROUP)).toMatchObject({ lines: 0, total: 0 });
    // GST with nothing over it has nobody to go to.
    const charge = shareBill([], [500], GROUP);
    expect(charge.total).toBe(0);
    expect(of(charge.each)).toEqual({ yash: 0, om: 0, priya: 0 });
  });
});

describe('shareBill, what’s under the lines', () => {
  it('shares GST in proportion to what each person had', () => {
    // ₹900 and ₹100, with 5% on both: each pays the 5% on their own.
    const bill = shareBill([{ price: 90_000, who: ['yash'] }, { price: 10_000, who: ['om'] }], [5_000], GROUP);
    expect(bill.total).toBe(105_000);
    expect(of(bill.each)).toEqual({ yash: 94_500, om: 10_500, priya: 0 });
  });

  it('takes a discount off the same way', () => {
    const bill = shareBill([{ price: 90_000, who: ['yash'] }, { price: 10_000, who: ['om'] }], [-10_000], GROUP);
    expect(bill.total).toBe(90_000);
    expect(of(bill.each)).toEqual({ yash: 81_000, om: 9_000, priya: 0 });
  });

  it('adds up GST, a service charge, a discount and a round off as one', () => {
    const lines = [
      { price: 32_000, who: ['yash', 'om'] },
      { price: 18_000, who: ['priya'] },
    ];
    const bill = shareBill(lines, [2_500, 5_000, -3_000, -40], GROUP);
    expect(bill.total).toBe(54_460);
    expect(sum(bill.each)).toBe(54_460);
    // 17,427.2 and 17,427.2 and 19,605.6: the odd one goes to whoever is owed the most of it.
    expect(of(bill.each)).toEqual({ yash: 17_427, om: 17_427, priya: 19_606 });
  });

  it('gives the odd paisa of the charges only to someone who had something', () => {
    const bill = shareBill([{ price: 100, who: ['om'] }, { price: 100, who: ['priya'] }], [1], GROUP);
    expect(of(bill.each)).toEqual({ yash: 0, om: 101, priya: 100 });
  });

  it('comes out even whenever the bill does, however its lines divide', () => {
    // Every one of these leaves a paisa over: line by line, the first would pay them all.
    const lines = [10_000, 20_000, 40_000, 25_000, 5_000].map((price) => ({ price, who: GROUP }));
    expect(of(shareBill(lines, [5_000], GROUP).each)).toEqual({ yash: 35_000, om: 35_000, priya: 35_000 });
  });

  it('doesn’t change what someone comes to as the other lines are given out', () => {
    const lines = (second: string[]) => [
      { price: 40_000, who: ['yash'] },
      { price: 60_000, who: second },
    ];
    const before = shareBill(lines([]), [5_000], GROUP);
    const after = shareBill(lines(['om']), [5_000], GROUP);
    expect(before.each.get('yash')).toBe(42_000);
    expect(after.each.get('yash')).toBe(42_000);
    expect(before.total).toBe(after.total);
  });

  it('takes nobody below nothing when the discount is the whole bill', () => {
    const bill = shareBill([{ price: 333, who: ['yash', 'om'] }, { price: 1, who: ['priya'] }], [-334], GROUP);
    expect(bill.total).toBe(0);
    expect(of(bill.each)).toEqual({ yash: 0, om: 0, priya: 0 });
  });

  it('comes to an end, and adds up, for an amount nobody could pay', () => {
    const most = Number.MAX_SAFE_INTEGER;
    const bill = shareBill([{ price: most, who: GROUP }], [5], GROUP);
    expect(sum(bill.each)).toBe(bill.total);
  });

  it('always adds up to the bills, to the paisa, with nobody a paisa out', () => {
    // A small fixed generator, so a failure is the same failure every time.
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 500; round++) {
      const group = Array.from({ length: 1 + next(13) }, (_, i) => `m${i}`);
      const bills = Array.from({ length: 1 + next(3) }, () => {
        const lines = Array.from({ length: 1 + next(25) }, () => ({
          price: 1 + next(500_000),
          who: group.filter(() => next(3) === 0).concat(group[next(group.length)]!),
        }));
        const of = lines.reduce((a, l) => a + l.price, 0);
        return { lines, under: [next(of), -next(Math.ceil(of / 2)), next(100) - 50].filter((n) => n !== 0) };
      });
      const all = shareBills(bills, group);
      expect(sum(all.each)).toBe(all.total);
      expect(all.total).toBe(bills.reduce((a, b) => a + b.lines.reduce((x, l) => x + l.price, 0) + b.under.reduce((x, y) => x + y, 0), 0));
      const apart = bills.map((b) => shareBills([b], group).each);
      for (const [id, amount] of all.each) {
        if (all.total >= 0) expect(amount).toBeGreaterThanOrEqual(0);
        // Together they're what the bills are one at a time, but for the rounding of each.
        expect(Math.abs(amount - apart.reduce((a, each) => a + each.get(id)!, 0))).toBeLessThanOrEqual(bills.length);
      }
    }
  });
});

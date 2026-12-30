import { describe, expect, it } from 'vitest';

import type { Expense, GroupSnapshot, Member, Settlement } from '@sattle/core';

import { average, groupStatsOf, monthsOf, percent, periodLabel, rangeLabel } from './stats';

/** In the phone's own time, whatever that is where this runs. */
const at = (year: number, month: number, day: number, hour = 12) => new Date(year, month - 1, day, hour).toISOString();
const NOW = new Date(2026, 11, 30, 21);

const people = ['yash', 'om', 'priya'];
const member = (id: string): Member => ({ id, groupId: 'g', displayName: id, status: 'ghost' });

let n = 0;
const spend = (when: string, amount: number, by: string, extra: Partial<Expense> & { between?: string[] } = {}): Expense => {
  const { between = people, ...rest } = extra;
  return {
    id: `e${n++}`,
    groupId: 'g',
    description: 'Dinner',
    amount,
    paidByMemberId: by,
    splitMode: 'equal',
    parts: between.map((memberId) => ({ memberId, amount: amount / between.length })),
    createdAt: when,
    ...rest,
  };
};
const paid = (when: string, from: string, to: string, amount: number, extra: Partial<Settlement> = {}): Settlement => ({
  id: `s${n++}`,
  groupId: 'g',
  fromMemberId: from,
  toMemberId: to,
  amount,
  currency: 'INR',
  rail: 'upi',
  status: 'manually_confirmed',
  createdAt: when,
  updatedAt: when,
  ...extra,
});

function snapshot(expenses: Expense[], settlements: Settlement[] = [], currency = 'INR'): GroupSnapshot {
  return {
    group: { id: 'g', name: 'Trip', currency, memberIds: people, approveJoins: false, createdAt: at(2026, 1, 1), simplifyDebts: false },
    members: people.map(member),
    expenses,
    settlements,
    pendingJoins: [],
    log: [],
    changes: [],
  };
}

const of = (stats: ReturnType<typeof groupStatsOf>, id: string) => stats.people.find((p) => p.memberId === id)!;

describe('who spent what', () => {
  const stats = groupStatsOf(
    snapshot(
      [
        spend(at(2026, 12, 19), 90_000, 'om'),
        spend(at(2026, 12, 20), 60_000, 'yash', { between: ['yash', 'om'] }),
        spend(at(2026, 12, 21), 30_000, 'om'),
      ],
      [paid(at(2026, 12, 22), 'priya', 'om', 40_000), paid(at(2026, 12, 22), 'yash', 'om', 5_000, { status: 'undone' })]
    ),
    'all',
    NOW
  );

  it('adds up what each paid and what was theirs, and both come to the whole', () => {
    expect(stats.spent).toBe(180_000);
    expect(of(stats, 'om')).toMatchObject({ paid: 120_000, paidCount: 2, share: 70_000, shareCount: 3 });
    expect(of(stats, 'yash')).toMatchObject({ paid: 60_000, paidCount: 1, share: 70_000, shareCount: 3 });
    expect(of(stats, 'priya')).toMatchObject({ paid: 0, paidCount: 0, share: 40_000, shareCount: 2 });
    for (const by of ['paid', 'share'] as const) expect(stats.people.reduce((sum, p) => sum + p[by], 0)).toBe(stats.spent);
  });

  it('counts what was settled, and not what was undone since', () => {
    expect(stats.settled).toEqual({ amount: 40_000, count: 1, ways: [{ way: 'upi', amount: 40_000, count: 1 }] });
    expect(of(stats, 'priya')).toMatchObject({ sent: 40_000, received: 0, now: { owes: 0, owed: 0 } });
    expect(of(stats, 'om')).toMatchObject({ sent: 0, received: 40_000, now: { owes: 0, owed: 10_000 } });
    expect(stats.toSettle).toBe(10_000);
  });

  it('says what each still owes and is owed by the debts Settle up lists, so nobody in the middle of two is square', () => {
    const chain = snapshot([spend(at(2026, 12, 19), 10_000, 'yash', { between: ['om'] }), spend(at(2026, 12, 20), 10_000, 'om', { between: ['priya'] })]);
    const asSpent = groupStatsOf(chain, 'all', NOW);
    expect(of(asSpent, 'yash').now).toEqual({ owes: 0, owed: 10_000 });
    expect(of(asSpent, 'om').now).toEqual({ owes: 10_000, owed: 10_000 });
    expect(of(asSpent, 'priya').now).toEqual({ owes: 10_000, owed: 0 });
    expect(asSpent.toSettle).toBe(20_000);

    // Simplified, Priya pays Yash and Om really is square.
    const simplified = groupStatsOf({ ...chain, group: { ...chain.group, simplifyDebts: true } }, 'all', NOW);
    expect(of(simplified, 'om').now).toEqual({ owes: 0, owed: 0 });
    expect(simplified.toSettle).toBe(10_000);
    for (const s of [asSpent, simplified]) {
      for (const side of ['owes', 'owed'] as const) expect(s.people.reduce((sum, p) => sum + p.now![side], 0)).toBe(s.toSettle);
    }
  });

  it('still counts someone an expense names who isn’t listed any more', () => {
    const left = groupStatsOf(snapshot([spend(at(2026, 12, 19), 40_000, 'gone', { between: ['gone', 'om'] })]), 'all', NOW);
    expect(of(left, 'gone')).toMatchObject({ paid: 40_000, share: 20_000 });
  });

  it('names whoever pays most often, unless nobody stands out', () => {
    expect(stats.paysMost).toEqual({ memberIds: ['om'], count: 2 });
    const once = groupStatsOf(snapshot([spend(at(2026, 12, 19), 100, 'om'), spend(at(2026, 12, 19), 100, 'yash')]), 'all', NOW);
    expect(once.paysMost).toBeNull();
    const level = groupStatsOf(snapshot(people.flatMap((p) => [spend(at(2026, 12, 19), 300, p), spend(at(2026, 12, 19), 300, p)])), 'all', NOW);
    expect(level.paysMost).toBeNull();
  });
});

describe('on what', () => {
  it('puts expenses of one name together, however it was typed, as it was last written', () => {
    const stats = groupStatsOf(
      snapshot([
        spend(at(2026, 12, 1), 3_000, 'om', { description: 'milk  and eggs' }),
        spend(at(2026, 12, 2), 9_000, 'om', { description: 'Rent' }),
        spend(at(2026, 12, 3), 6_300, 'yash', { description: 'Milk and Eggs ' }),
        spend(at(2026, 12, 4), 900, 'yash', { description: 'milk and eggs' }),
      ]),
      'all',
      NOW
    );
    expect(stats.spentOn).toEqual([
      { name: 'Milk and Eggs', amount: 10_200, count: 3 },
      { name: 'Rent', amount: 9_000, count: 1 },
    ]);
    expect(stats.biggest?.description).toBe('Rent');
  });

  it('keeps what was paid in another currency, with what it came to', () => {
    const original = { currency: 'USD', amount: 1_000, rate: 9_363 };
    const stats = groupStatsOf(snapshot([spend(at(2026, 12, 1), 93_630, 'om', { original }), spend(at(2026, 12, 1), 300, 'om')]), 'all', NOW);
    expect(stats.foreign).toEqual([{ currency: 'USD', amount: 1_000, count: 1, came: 93_630 }]);
  });
});

describe('when', () => {
  const over = (from: string, to: string, period = 'all') =>
    groupStatsOf(snapshot([spend(from, 30_000, 'om'), spend(to, 60_000, 'yash')]), period, NOW);

  it('has a column for every day of a trip, the empty ones too', () => {
    const { overTime, perTime, when } = over(at(2026, 12, 19, 0), at(2026, 12, 22, 23));
    expect(overTime?.unit).toBe('day');
    expect(overTime?.buckets.map((b) => [b.tick, b.amount])).toEqual([['19 Dec', 30_000], ['20', 0], ['21', 0], ['22', 60_000]]);
    expect(perTime).toEqual({ unit: 'day', amount: 22_500 });
    expect(when).toBe('19–22 Dec');
  });

  it('goes up to weeks, months and years as it gets longer, and never drops an expense', () => {
    for (const [from, unit] of [[at(2026, 11, 30), 'day'], [at(2026, 9, 2), 'week'], [at(2025, 10, 6), 'month'], [at(2022, 3, 1), 'year']] as const) {
      const { overTime } = over(from, at(2026, 12, 30));
      expect(overTime?.unit).toBe(unit);
      expect(overTime?.buckets.length).toBeLessThanOrEqual(31);
      expect(overTime?.buckets.reduce((sum, b) => sum + b.amount, 0)).toBe(90_000);
    }
  });

  it('has no columns for a single day, and no average by day', () => {
    const { overTime, perTime, biggestDay, when } = over(at(2026, 12, 30, 9), at(2026, 12, 30, 20));
    expect([overTime, perTime, biggestDay, when]).toEqual([null, null, null, '30 Dec']);
  });

  it('names the biggest day once more than one thing was bought on it', () => {
    const day = [spend(at(2026, 12, 19, 9), 30_000, 'om'), spend(at(2026, 12, 19, 20), 60_000, 'om')];
    const later = (amount: number) => groupStatsOf(snapshot([...day, spend(at(2026, 12, 21), amount, 'yash')]), 'all', NOW);
    expect(later(80_000).biggestDay).toEqual({ label: 'Sat 19 Dec', amount: 90_000, count: 2 });
    // One expense of its own came to more: that's the biggest expense, and says it all.
    expect(later(100_000).biggestDay).toBeNull();
  });

  it('is by weekday only once there’s enough to go by, Monday first', () => {
    expect(over(at(2026, 12, 1), at(2026, 12, 30)).weekdays).toBeNull();
    // Mondays, and one Sunday.
    const days = [at(2026, 11, 2), at(2026, 11, 9), at(2026, 11, 16), at(2026, 11, 23), at(2026, 11, 30), at(2026, 12, 7), at(2026, 12, 13)];
    const { weekdays } = groupStatsOf(snapshot(days.map((d) => spend(d, 300, 'om'))), 'all', NOW);
    expect(weekdays?.map((b) => b.count)).toEqual([6, 0, 0, 0, 0, 0, 1]);
    expect(weekdays?.[0]?.label).toBe('Monday');
  });
});

describe('one month', () => {
  const snap = snapshot(
    [spend(at(2026, 11, 21), 100_000, 'om'), spend(at(2026, 11, 30, 23), 200_000, 'om'), spend(at(2026, 12, 1, 0), 90_000, 'yash')],
    [paid(at(2026, 11, 25), 'yash', 'om', 20_000), paid(at(2026, 12, 5), 'priya', 'om', 30_000, { rail: 'manual' })]
  );

  it('lists the months something was spent in, newest first', () => {
    expect(monthsOf(snap.expenses)).toEqual(['2026-12', '2026-11']);
    expect(periodLabel('2026-11', NOW)).toBe('November');
    expect(periodLabel('2025-11', NOW)).toBe('November 2025');
  });

  it('counts only that month, with nothing about where anyone stands now', () => {
    const november = groupStatsOf(snap, '2026-11', NOW);
    expect(november).toMatchObject({ spent: 300_000, count: 2, toSettle: null, settled: { amount: 20_000, count: 1 } });
    expect(of(november, 'om').now).toBeNull();
    // From the group's first expense, on the 21st, to the end of the month.
    expect(november.overTime?.buckets).toHaveLength(10);
    expect(november.perTime).toEqual({ unit: 'day', amount: 30_000 });
  });

  it('runs up to today in the month it is now', () => {
    const december = groupStatsOf(snap, '2026-12', NOW);
    expect(december.overTime?.buckets).toHaveLength(30);
    expect(december.settled.ways).toEqual([{ way: 'marked', amount: 30_000, count: 1 }]);
  });
});

describe('how it’s said', () => {
  it('drops the paise from an average only once they’re noise', () => {
    expect(average(100_000, 3, 'INR')).toBe(33_300);
    expect(average(10_000, 3, 'INR')).toBe(3_333);
    expect(average(28_935, 2, 'OMR')).toBe(14_468);
    expect(average(1_000, 3, 'BTC')).toBe(333);
  });

  it('says a share that rounds to nothing isn’t nothing', () => {
    expect([percent(1, 3), percent(1, 1_000), percent(0, 10), percent(0, 0)]).toEqual(['33%', '<1%', '0%', '0%']);
  });

  it('writes a range as short as it can be', () => {
    const range = (a: string, b: string) => rangeLabel(new Date(a), new Date(b), NOW);
    expect(range(at(2026, 12, 19), at(2026, 12, 19))).toBe('19 Dec');
    expect(range(at(2026, 11, 28), at(2026, 12, 3))).toBe('28 Nov – 3 Dec');
    expect(range(at(2025, 11, 28), at(2026, 1, 3))).toBe('28 Nov 2025 – 3 Jan 2026');
    expect(range(at(2025, 11, 2), at(2025, 11, 3))).toBe('2–3 Nov 2025');
  });
});

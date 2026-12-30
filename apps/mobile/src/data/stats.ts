/**
 * A group's stats (StatsScreen), worked out from what the app already has of
 * it: the same expenses and payments its balances come from, so the two can't
 * disagree, and nothing is asked of the server. Pure, so it can be tested.
 *
 * Everything is for a period: all of the group's time, or one month of it.
 * An expense counts on the day it was added and a payment on the day it was
 * settled, in the phone's own time, as the Activity tab lists them.
 */

import {
  LEDGER_STATUSES,
  dateFormat,
  groupDebts,
  minorPerTyped,
  type Expense,
  type GroupSnapshot,
  type Settlement,
} from '@sattle/core';

/** All of it, or a month as `2026-12`. */
export type Period = 'all' | (string & {});

export interface PersonStats {
  memberId: string;
  /** What they put down for the group, and over how many expenses. */
  paid: number;
  paidCount: number;
  /** Their part of what was spent, and how many expenses they were in. */
  share: number;
  shareCount: number;
  /** What they've settled with whoever they owed, and what was settled with them. */
  sent: number;
  received: number;
  /**
   * Where they stand now, from the debts Settle up lists: someone can owe one person and be owed
   * by another, unless the group simplifies. Null for a month, which has no "now".
   */
  now: { owes: number; owed: number } | null;
}

/** What was spent on one thing: every expense with the same name, however it was capitalised. */
export interface SpentOn {
  /** As it was last written, but with a capital if it ever had one. */
  name: string;
  amount: number;
  count: number;
}

export type Unit = 'day' | 'week' | 'month' | 'year';

/** One column of a chart. */
export interface Bucket {
  /** "Sat 20 Dec", "15–21 Dec", "December 2026", "Saturday". */
  label: string;
  /** What it says under the column: "20", "Dec", "S". */
  tick: string;
  amount: number;
  count: number;
}

export type Way = 'upi' | 'lightning' | 'marked';

/** Who did something most, and how many times. More than one when they're level. */
export interface Most {
  memberIds: string[];
  count: number;
}

export interface GroupStats {
  spent: number;
  count: number;
  /** "19–30 Dec": the first expense to the last. */
  when: string;
  /** Averages: by person in the group, by day (or by month, over a long time), by expense. */
  perPerson: number;
  /** Null when it was all in one day. */
  perTime: { unit: 'day' | 'month'; amount: number } | null;
  perExpense: number;
  /** Everyone in the group, in its order. */
  people: PersonStats[];
  /** Spending over time, oldest first, with nothing left out in between. Null when it'd be one column. */
  overTime: { unit: Unit; buckets: Bucket[] } | null;
  /** The same by day of the week, Monday first. Null until there's enough for it to mean anything. */
  weekdays: Bucket[] | null;
  /** Most spent on first. */
  spentOn: SpentOn[];
  biggest: Expense | null;
  /** The day most was spent on. Null when it was on one thing: `biggest` is that already, or more. */
  biggestDay: { label: string; amount: number; count: number } | null;
  /** Null when nobody stands out. */
  paysMost: Most | null;
  addsMost: Most | null;
  settled: { amount: number; count: number; ways: Array<{ way: Way; amount: number; count: number }> };
  /** What's still owed now, over every debt. Null for a month. */
  toSettle: number | null;
  /** What was paid in another currency than the group's, and what that came to in it. */
  foreign: Array<{ currency: string; amount: number; count: number; came: number }>;
}

// -- days ------------------------------------------------------------------------
//
// Counted on the calendar, never by adding up milliseconds: a day is 23 or 25
// hours long when the clocks change.

const dayOf = (at: string | Date) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};
const plusDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const daysBetween = (a: Date, b: Date) => Math.round((dayOf(b).getTime() - dayOf(a).getTime()) / 86_400_000);
/** The Monday it's in the week of. */
const mondayOf = (d: Date) => plusDays(d, -((d.getDay() + 6) % 7));

const say = (options: Intl.DateTimeFormatOptions, d: Date) => dateFormat('en-GB', options).format(d);
const dayMonth = (d: Date) => say({ day: 'numeric', month: 'short' }, d);
const monthName = (d: Date) => say({ month: 'long' }, d);

/** "20 Dec", "19–30 Dec", "28 Nov – 3 Dec", and with years once it isn't all this one. */
export function rangeLabel(from: Date, to: Date, now: Date): string {
  const year = (d: Date) => (from.getFullYear() !== to.getFullYear() || d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : '');
  if (daysBetween(from, to) === 0) return `${dayMonth(to)}${year(to)}`;
  if (from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear()) return `${from.getDate()}–${dayMonth(to)}${year(to)}`;
  const same = from.getFullYear() === to.getFullYear();
  return `${dayMonth(from)}${same ? '' : year(from)} – ${dayMonth(to)}${year(to)}`;
}

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthOf = (period: Period) => new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1);

/** "December", and "December 2025" once that isn't this year. */
export function periodLabel(period: Period, now = new Date()): string {
  if (period === 'all') return 'All time';
  const d = monthOf(period);
  return d.getFullYear() === now.getFullYear() ? monthName(d) : `${monthName(d)} ${d.getFullYear()}`;
}

/** The months something was spent in, newest first. */
export const monthsOf = (expenses: Expense[]): Period[] =>
  [...new Set(expenses.map((e) => monthKey(new Date(e.createdAt))))].sort().reverse();

// -- the columns -------------------------------------------------------------------

/** The most columns there are of each before the next one up is used, so each stays wide enough to tap. */
const MOST: Array<[Unit, number]> = [
  ['day', 31],
  ['week', 26],
  ['month', 24],
];

const startOf = (unit: Unit, d: Date): Date =>
  unit === 'day' ? dayOf(d) : unit === 'week' ? mondayOf(d) : unit === 'month' ? new Date(d.getFullYear(), d.getMonth(), 1) : new Date(d.getFullYear(), 0, 1);

const nextOf = (unit: Unit, d: Date): Date =>
  unit === 'day' ? plusDays(d, 1) : unit === 'week' ? plusDays(d, 7) : unit === 'month' ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : new Date(d.getFullYear() + 1, 0, 1);

function columnsBetween(unit: Unit, from: Date, to: Date): Date[] {
  const starts: Date[] = [];
  for (let d = startOf(unit, from); d <= to; d = nextOf(unit, d)) starts.push(d);
  return starts;
}

function labelsOf(unit: Unit, d: Date, first: boolean, now: Date): Pick<Bucket, 'label' | 'tick'> {
  const thisYear = d.getFullYear() === now.getFullYear();
  switch (unit) {
    case 'day':
      return {
        label: say({ weekday: 'short', day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }) }, d).replace(',', ''),
        tick: first || d.getDate() === 1 ? dayMonth(d) : String(d.getDate()),
      };
    case 'week':
      return { label: rangeLabel(d, plusDays(d, 6), now), tick: dayMonth(d) };
    case 'month':
      return { label: `${monthName(d)} ${d.getFullYear()}`, tick: say({ month: 'short' }, d) };
    case 'year':
      return { label: String(d.getFullYear()), tick: String(d.getFullYear()) };
  }
}

function overTimeOf(expenses: Expense[], from: Date, to: Date, now: Date): GroupStats['overTime'] {
  const unit = MOST.find(([u, most]) => columnsBetween(u, from, to).length <= most)?.[0] ?? 'year';
  const starts = columnsBetween(unit, from, to);
  if (starts.length < 2) return null;
  const buckets: Bucket[] = starts.map((d, i) => ({ ...labelsOf(unit, d, i === 0, now), amount: 0, count: 0 }));
  const at = new Map(starts.map((d, i) => [d.getTime(), i]));
  for (const e of expenses) {
    const bucket = buckets[at.get(startOf(unit, new Date(e.createdAt)).getTime()) ?? -1];
    if (!bucket) continue;
    bucket.amount += e.amount;
    bucket.count += 1;
  }
  return { unit, buckets };
}

/** Under two weeks, or with a handful of expenses, a day of the week is only a day. */
const WEEKDAYS_FROM = { days: 14, expenses: 7 };

function weekdaysOf(expenses: Expense[], days: number): Bucket[] | null {
  if (days < WEEKDAYS_FROM.days || expenses.length < WEEKDAYS_FROM.expenses) return null;
  const monday = mondayOf(new Date());
  const buckets: Bucket[] = Array.from({ length: 7 }, (_, i) => {
    const label = say({ weekday: 'long' }, plusDays(monday, i));
    return { label, tick: label.slice(0, 3), amount: 0, count: 0 };
  });
  for (const e of expenses) {
    const bucket = buckets[(new Date(e.createdAt).getDay() + 6) % 7]!;
    bucket.amount += e.amount;
    bucket.count += 1;
  }
  return buckets;
}

// -- the rest ------------------------------------------------------------------------

function spentOnOf(expenses: Expense[]): SpentOn[] {
  const things = new Map<string, SpentOn>();
  for (const e of expenses) {
    const name = e.description.trim().replace(/\s+/g, ' ');
    const was = things.get(name.toLowerCase());
    // They come oldest first. Typed in a hurry, "breakfast" doesn't undo Breakfast.
    const kept = was && was.name[0] !== name[0] && was.name[0] !== was.name[0]!.toLowerCase();
    things.set(name.toLowerCase(), { name: kept ? was.name : name, amount: (was?.amount ?? 0) + e.amount, count: (was?.count ?? 0) + 1 });
  }
  return [...things.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

/** Two can be level at the top. Any more, or everyone, and nobody stands out; nor does anyone for a single time. */
function mostOf(ids: Array<string | undefined>, everyone: number): Most | null {
  const times = new Map<string, number>();
  for (const id of ids) if (id) times.set(id, (times.get(id) ?? 0) + 1);
  const count = Math.max(0, ...times.values());
  const memberIds = [...times].filter(([, n]) => n === count).map(([id]) => id);
  return count < 2 || memberIds.length > 2 || memberIds.length >= everyone ? null : { memberIds, count };
}

const wayOf = (st: Settlement): Way => (st.rail === 'manual' ? 'marked' : st.rail === 'upi' ? 'upi' : 'lightning');

/** Under this, a debt or an average keeps its paise; over it they're noise. */
const WHOLE_FROM = 100;

/** An average in the group's smallest unit, without the paise once it's a hundred rupees or more. */
export function average(total: number, over: number, currency: string): number {
  const exact = total / Math.max(1, over);
  const one = minorPerTyped(currency);
  return exact >= WHOLE_FROM * one ? Math.round(exact / one) * one : Math.round(exact);
}

/** By day while a day is something to go by, and by month after that. */
const MONTHLY_FROM_DAYS = 62;
const DAYS_IN_MONTH = 365.25 / 12;

export function groupStatsOf(snap: GroupSnapshot, period: Period = 'all', now = new Date()): GroupStats {
  const { group, members } = snap;
  const inPeriod = (at: string) => period === 'all' || monthKey(new Date(at)) === period;
  const expenses = snap.expenses
    .filter((e) => inPeriod(e.createdAt))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  const settlements = snap.settlements.filter((st) => LEDGER_STATUSES.includes(st.status) && inPeriod(st.updatedAt));

  const spent = expenses.reduce((sum, e) => sum + e.amount, 0);
  const first = dayOf(expenses[0]?.createdAt ?? now);
  const last = dayOf(expenses[expenses.length - 1]?.createdAt ?? now);

  // The days it's spread over. All of the group's time is its first expense to its last, so a trip
  // isn't watered down by the weeks since. A month is all of it: up to today in this one, and from
  // the group's first expense in the one it began in.
  let from = first;
  let to = last;
  if (period !== 'all') {
    const began = snap.expenses.reduce((min, e) => (e.createdAt < min ? e.createdAt : min), snap.expenses[0]?.createdAt ?? now.toISOString());
    const start = monthOf(period);
    const end = plusDays(nextOf('month', start), -1);
    from = dayOf(began) > start ? dayOf(began) : start;
    // Never short of the last expense: on a phone whose clock is behind, that can be tomorrow.
    to = monthKey(now) === period ? (dayOf(now) > last ? dayOf(now) : last) : end;
  }
  const days = daysBetween(from, to) + 1;

  const debts = period === 'all' ? groupDebts(group, snap.expenses, snap.settlements) : null;
  // Anyone an expense still names is counted, whether or not they're still listed, so the parts add up to the whole.
  const ids = new Set([...members.map((m) => m.id), ...expenses.flatMap((e) => [e.paidByMemberId, ...e.parts.map((p) => p.memberId)])]);
  const people: PersonStats[] = [...ids].map((memberId) => {
    const paidFor = expenses.filter((e) => e.paidByMemberId === memberId);
    const parts = expenses.flatMap((e) => e.parts.filter((p) => p.memberId === memberId && p.amount > 0));
    const total = (list: Array<{ amount: number }>) => list.reduce((sum, x) => sum + x.amount, 0);
    return {
      memberId,
      paid: total(paidFor),
      paidCount: paidFor.length,
      share: total(parts),
      shareCount: parts.length,
      sent: total(settlements.filter((st) => st.fromMemberId === memberId)),
      received: total(settlements.filter((st) => st.toMemberId === memberId)),
      now: debts && {
        owes: total(debts.filter((d) => d.fromMemberId === memberId)),
        owed: total(debts.filter((d) => d.toMemberId === memberId)),
      },
    };
  });

  const byDay = new Map<number, Expense[]>();
  for (const e of expenses) {
    const day = dayOf(e.createdAt).getTime();
    byDay.set(day, [...(byDay.get(day) ?? []), e]);
  }
  const top = [...byDay]
    .map(([day, on]) => ({ day: new Date(day), amount: on.reduce((sum, e) => sum + e.amount, 0), count: on.length }))
    .sort((a, b) => b.amount - a.amount)[0];

  const ways = (['upi', 'lightning', 'marked'] as const)
    .map((way) => {
      const by = settlements.filter((st) => wayOf(st) === way);
      return { way, amount: by.reduce((sum, st) => sum + st.amount, 0), count: by.length };
    })
    .filter((w) => w.count > 0)
    .sort((a, b) => b.amount - a.amount);

  const foreign = new Map<string, { currency: string; amount: number; count: number; came: number }>();
  for (const { original, amount } of expenses) {
    if (!original) continue;
    const was = foreign.get(original.currency) ?? { currency: original.currency, amount: 0, count: 0, came: 0 };
    foreign.set(original.currency, { ...was, amount: was.amount + original.amount, count: was.count + 1, came: was.came + amount });
  }

  return {
    spent,
    count: expenses.length,
    when: expenses.length > 0 ? rangeLabel(first, last, now) : '',
    perPerson: average(spent, members.length, group.currency),
    perTime:
      days < 2
        ? null
        : days > MONTHLY_FROM_DAYS
          ? { unit: 'month', amount: average(spent, days / DAYS_IN_MONTH, group.currency) }
          : { unit: 'day', amount: average(spent, days, group.currency) },
    perExpense: average(spent, expenses.length, group.currency),
    people,
    overTime: expenses.length > 0 ? overTimeOf(expenses, from, to, now) : null,
    weekdays: weekdaysOf(expenses, days),
    spentOn: spentOnOf(expenses),
    biggest: expenses.reduce<Expense | null>((most, e) => (most && most.amount >= e.amount ? most : e), null),
    biggestDay:
      top && top.count > 1 && byDay.size > 1 ? { label: labelsOf('day', top.day, false, now).label, amount: top.amount, count: top.count } : null,
    paysMost: mostOf(expenses.map((e) => e.paidByMemberId), members.length),
    addsMost: mostOf(expenses.map((e) => e.addedByMemberId), members.length),
    settled: { amount: settlements.reduce((sum, st) => sum + st.amount, 0), count: settlements.length, ways },
    toSettle: debts && debts.reduce((sum, d) => sum + d.amount, 0),
    foreign: [...foreign.values()].sort((a, b) => b.came - a.came),
  };
}

/** "48%", and "<1%" for what rounds to nothing but isn't. */
export function percent(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return '0%';
  const p = Math.round((part / whole) * 100);
  return p === 0 ? '<1%' : `${p}%`;
}

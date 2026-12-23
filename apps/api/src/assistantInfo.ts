/**
 * Answers to what someone asks Sattle through Siri: which groups they're in,
 * who's in one, what was spent and when, what a spend cost, who paid for
 * what, who owes whom in a group, who paid whom.
 * Reading only: nothing here changes anything. Balances are in assistant.ts
 * (`balance`), beside the code that settles them.
 *
 * Each answer is a sentence or two to be said aloud, so it names at most a
 * few things and says how many more there are. Days are the speaker's own:
 * "today" is today where their phone is (`tz`), not on the server.
 */

import { formatAmount, friendName, isHeldBy, type Expense, type Group, type Member } from '@sattle/core';

import { andList, balance, CURRENCY_NAMES, digitsFor, fold, groupsOf, inSaid, membersNamed, withoutPairs, type AssistantAnswer } from './assistant';
import type { Repo } from './repo';
import { debtsOf } from './settlementRules';

// ─── Days ─────────────────────────────────────────────────────────────────

/** The time zone given, when it is one; UTC otherwise. */
export function zoneOr(tz: string | undefined): string {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

/** The calendar day an instant falls on in a time zone: "2026-12-13". */
export function dayIn(at: string | Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

/** A day, some days on or back. */
const shift = (day: string, by: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "today", "yesterday", "on 9 December", and the year when it isn't this one. */
export function whenSaid(at: string, tz: string, now: Date): string {
  const day = dayIn(at, tz);
  const today = dayIn(now, tz);
  if (day === today) return 'today';
  if (day === shift(today, -1)) return 'yesterday';
  const [y, m, d] = day.split('-').map(Number);
  return `on ${d} ${MONTHS[m - 1]}${y === Number(today.slice(0, 4)) ? '' : ` ${y}`}`;
}

/** A stretch of days a question can be about: a named one, the last so many days, or a month by its number. */
export type Period =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'this_year'
  | 'last_year'
  | { days: number }
  | { month: number };

const MONTH_NAMES = MONTHS.map((m) => m.toLowerCase()).join('|');
/** A month named so it can only be a month: "in December", "December's expenses". Not "may I" or "march". */
const MONTH_SAID = new RegExp(String.raw`\b(?:in|for|of|during|from)\s+(${MONTH_NAMES})\b|\b(${MONTH_NAMES})(?:\s+s)?\s+(?:expenses|spends|spending|total|bills)\b`);
const FEW: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const DAYS_SAID = new RegExp(String.raw`\b(?:in |for |during |over )?(?:the )?(?:last|past|previous)\s+(\d{1,3}|${Object.keys(FEW).join('|')})\s+days\b`);

/** The period named in a question, if one is. Words as `fold` leaves them. */
export function periodIn(folded: string): Period | undefined {
  const days = DAYS_SAID.exec(digitsFor(folded));
  if (days) return { days: Math.max(1, Math.min(366, FEW[days[1]] ?? Number(days[1]))) };
  if (/\btodays?\b/.test(folded)) return 'today';
  if (/\byesterdays?\b/.test(folded)) return 'yesterday';
  if (/\b(?:last|previous|past) week\b/.test(folded)) return 'last_week';
  if (/\b(?:this|the|current) week\b|\bweekly\b/.test(folded)) return 'this_week';
  if (/\b(?:last|previous|past) month\b/.test(folded)) return 'last_month';
  if (/\b(?:this|the|current) month\b|\bmonthly\b/.test(folded)) return 'this_month';
  if (/\b(?:last|previous|past) year\b/.test(folded)) return 'last_year';
  if (/\b(?:this|the|current) year\b/.test(folded)) return 'this_year';
  const month = MONTH_SAID.exec(folded);
  if (month) return { month: MONTHS.findIndex((m) => m.toLowerCase() === (month[1] ?? month[2])) + 1 };
  return undefined;
}

/** A question without its period: "how much did we spend this month" → "how much did we spend". */
export const withoutPeriod = (folded: string) =>
  digitsFor(folded)
    .replace(DAYS_SAID, ' ')
    .replace(/\b(?:todays?|yesterdays?)(?: s\b)?|\b(?:weekly|monthly|so far)\b/g, ' ')
    .replace(/\b(?:in |for |during |over )?(?:this|the|current|last|previous|past) (?:week|month|year)(?: s\b)?/g, ' ')
    .replace(new RegExp(String.raw`\b(?:in|for|of|during|from)\s+(?:${MONTH_NAMES})\b|\b(?:${MONTH_NAMES})(?:\s+s)?(?=\s+(?:expenses|spends|spending|total|bills)\b)`, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The first and last day of a period, with a week starting on Monday; and how it's said at a sentence's start, and at its end. */
export function rangeOf(period: Period, today: string): { from: string; to: string; said: string; tail: string } {
  const monday = shift(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  const first = `${today.slice(0, 7)}-01`;
  const year = Number(today.slice(0, 4));
  const named = (from: string, to: string, said: string) => ({ from, to, said, tail: said.toLowerCase() });
  if (typeof period === 'object') {
    if ('days' in period) return { from: shift(today, 1 - period.days), to: today, said: `In the last ${period.days} days`, tail: `in the last ${period.days} days` };
    // The month of that name there last was: this year's, or last year's when it's still to come.
    const y = period.month <= Number(today.slice(5, 7)) ? year : year - 1;
    const from = `${y}-${String(period.month).padStart(2, '0')}-01`;
    const next = period.month === 12 ? `${y + 1}-01-01` : `${y}-${String(period.month + 1).padStart(2, '0')}-01`;
    const month = `${MONTHS[period.month - 1]}${y === year ? '' : ` ${y}`}`;
    return { from, to: shift(next, -1), said: `In ${month}`, tail: `in ${month}` };
  }
  switch (period) {
    case 'today':
      return named(today, today, 'Today');
    case 'yesterday':
      return named(shift(today, -1), shift(today, -1), 'Yesterday');
    case 'this_week':
      return named(monday, today, 'This week');
    case 'last_week':
      return named(shift(monday, -7), shift(monday, -1), 'Last week');
    case 'this_month':
      return named(first, today, 'This month');
    case 'last_month': {
      const end = shift(first, -1);
      return named(`${end.slice(0, 7)}-01`, end, 'Last month');
    }
    case 'this_year':
      return named(`${year}-01-01`, today, 'This year');
    case 'last_year':
      return named(`${year - 1}-01-01`, `${year - 1}-12-31`, 'Last year');
  }
}

// ─── What's asked about ───────────────────────────────────────────────────

export interface Asking {
  repo: Repo;
  userId: string;
  tz: string;
  now: Date;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export interface Spend {
  e: Expense;
  g: Group;
  me: Member;
  members: Member[];
}

/** Every spend in the groups given, newest first. */
function spendsIn(repo: Repo, userId: string, groups: Group[]): Spend[] {
  return groups
    .flatMap((g) => {
      const members = repo.members(g.id);
      const me = members.find((m) => isHeldBy(m, userId));
      return me ? repo.expenses(g.id).map((e) => ({ e, g, me, members })) : [];
    })
    .sort((a, b) => b.e.createdAt.localeCompare(a.e.createdAt));
}

/** Where a spend is, after what it was for: "dinner in Goa trip", or "dinner with Aman" for one only between two people (Group.pair). */
const spendIn = (s: Spend) => (s.g.pair ? ` with ${s.members.find((m) => m.id !== s.me.id)!.displayName}` : ` in ${s.g.name}`);

const payerSaid = (s: Spend) => (s.e.paidByMemberId === s.me.id ? 'you' : (s.members.find((m) => m.id === s.e.paidByMemberId)?.displayName ?? 'someone'));

/** The speaker's spends, in a group or in all of theirs, in a period or ever. */
function spendsAsked({ repo, userId, tz, now }: Asking, ask: { group?: Group; period?: Period }) {
  const range = ask.period ? rangeOf(ask.period, dayIn(now, tz)) : undefined;
  const some = spendsIn(repo, userId, ask.group ? [ask.group] : groupsOf(repo, userId)).filter((s) => {
    if (!range) return true;
    const day = dayIn(s.e.createdAt, tz);
    return day >= range.from && day <= range.to;
  });
  /** " in Goa trip this month", for a sentence's end. */
  const scope = `${ask.group ? ` in ${ask.group.name}` : ''}${range ? ` ${range.tail}` : ''}`;
  return { some, range, scope };
}

/** Who a spend is split between: by name when they're few, "between 6" when not. */
function splitSaid(s: Spend): string {
  const ids = s.e.parts.map((p) => p.memberId);
  if (ids.length < 2) return '';
  if (ids.length > 4) return `, split between ${ids.length}`;
  const names = ids.map((id) => (id === s.me.id ? 'you' : (s.members.find((m) => m.id === id)?.displayName ?? 'someone')));
  return `, split between ${andList([...names.filter((n) => n === 'you'), ...names.filter((n) => n !== 'you')])}`;
}

// ─── Groups, and who's in them ────────────────────────────────────────────

export function groupsSaid({ repo, userId }: Asking): AssistantAnswer {
  const groups = withoutPairs(groupsOf(repo, userId));
  if (groups.length === 0) return { kind: 'done', say: 'You’re not in any group yet. Say “make a group” to start one.' };
  const d = repo.defaultGroupOf(userId);
  const isDefault = groups.find((g) => g.id === d);
  const names = groups.slice(0, 6).map((g) => g.name);
  const more = groups.length > names.length ? `, and ${groups.length - names.length} more` : '';
  const list = groups.length === 1 ? `one group, ${names[0]}` : `${groups.length} groups: ${more ? names.join(', ') : andList(names)}${more}`;
  return { kind: 'done', say: `You’re in ${list}.${isDefault && groups.length > 1 ? ` ${isDefault.name} is your default.` : ''}` };
}

/** Who's in a group; or whether someone is ("is Aman in Goa trip"). */
export function membersSaid({ repo, userId }: Asking, g: Group, person?: string): AssistantAnswer {
  const others = repo.members(g.id).filter((m) => !isHeldBy(m, userId));
  const names = ['you', ...others.map((m) => m.displayName)];
  const shown = names.slice(0, 8);
  const more = names.length > shown.length ? `, and ${names.length - shown.length} more` : '';
  const list = more ? `${shown.join(', ')}${more}` : andList(shown);
  if (person) {
    const found = membersNamed(person, others);
    if (found.length) {
      return { kind: 'done', say: `Yes, ${andList(found.map((m) => m.displayName))} ${found.length === 1 ? 'is' : 'are'} in ${g.name}.`, groupId: g.id };
    }
    return { kind: 'done', say: `No, there’s no ${person} in ${g.name}. It has ${names.length === 1 ? 'only you' : list}.`, groupId: g.id };
  }
  if (names.length === 1) return { kind: 'done', say: `${g.name} has only you in it for now.`, groupId: g.id };
  return { kind: 'done', say: `${g.name} has ${names.length} people: ${list}.`, groupId: g.id };
}

/** What a group is kept in, or each of the speaker's groups: "what currency is Goa trip". */
export function currencySaid({ repo, userId }: Asking, g?: Group): AssistantAnswer {
  const name = (c: string) => CURRENCY_NAMES[c] ?? c;
  if (g) return { kind: 'done', say: `${g.name} is kept in ${name(g.currency)}. A group’s currency is set when it’s made.`, groupId: g.id };
  const groups = withoutPairs(groupsOf(repo, userId));
  if (groups.length === 0) return { kind: 'done', say: 'You’re not in any group yet. A group’s currency is set when it’s made.' };
  const kinds = [...new Set(groups.map((x) => x.currency))];
  if (kinds.length === 1) return { kind: 'done', say: `${groups.length === 1 ? groups[0].name + ' is' : 'Your groups are all'} kept in ${name(kinds[0])}.` };
  return { kind: 'done', say: `${andList(groups.slice(0, 6).map((x) => `${x.name} is in ${name(x.currency)}`))}.` };
}

export function defaultSaid({ repo, userId }: Asking): AssistantAnswer {
  const groups = withoutPairs(groupsOf(repo, userId));
  const d = groups.find((g) => g.id === repo.defaultGroupOf(userId));
  if (d) return { kind: 'done', say: `${d.name} is your default group: a spend that doesn’t name a group goes there.`, groupId: d.id };
  const example = groups[0] ? ` Say “make ${groups[0].name} my default group” to pick one.` : '';
  return { kind: 'done', say: `You don’t have a default group.${example}` };
}

// ─── Spends ───────────────────────────────────────────────────────────────

/** The last spend, or the last few: across the speaker's groups, or in one. */
export function recentSaid(a: Asking, ask: { group?: Group; count: number }): AssistantAnswer {
  const { repo, userId, tz, now } = a;
  const g = ask.group;
  const all = spendsIn(repo, userId, g ? [g] : groupsOf(repo, userId));
  if (all.length === 0) return { kind: 'done', say: g ? `${g.name} has no spends yet.` : 'There are no spends yet.' };
  const some = all.slice(0, Math.max(1, Math.min(ask.count, 5)));
  const there = g ? ` in ${g.name}` : '';
  const item = (s: Spend) => `${formatAmount(s.e.amount, s.g.currency)} for ${s.e.description}${g ? '' : spendIn(s)}`;
  if (some.length === 1) {
    const s = some[0];
    const only = all.length === 1 && ask.count > 1 ? 'only' : 'last';
    return { kind: 'done', say: `The ${only} spend${there} was ${item(s)}, paid by ${payerSaid(s)}, ${whenSaid(s.e.createdAt, tz, now)}.`, groupId: s.g.id };
  }
  return { kind: 'done', say: `The last ${some.length}${there}: ${some.map((s) => `${item(s)}, ${whenSaid(s.e.createdAt, tz, now)}`).join('. ')}.` };
}

/**
 * What was spent: in a group, in a period, on something ("on food": spends
 * whose description has those words), or any of those together. Says the
 * total, the speaker's share of it and what they paid, in each currency.
 */
export function spentSaid(a: Asking, ask: { group?: Group; period?: Period; words?: string[] }): AssistantAnswer {
  const g = ask.group;
  const words = (ask.words ?? []).map(fold).filter(Boolean);
  const asked = spendsAsked(a, ask);
  const range = asked.range;
  const some = asked.some.filter((s) => {
    const d = ` ${fold(s.e.description)} `;
    return words.every((w) => d.includes(` ${w}`));
  });

  const on = words.length ? ` on ${words.join(' ')}` : '';
  const there = g ? ` in ${g.name}` : '';
  if (some.length === 0) {
    if (g && !range && !words.length) return { kind: 'done', say: `${g.name} has no spends yet.`, groupId: g.id };
    return { kind: 'done', say: `Nothing was spent${on}${there}${range ? ` ${range.tail}` : ''}.` };
  }

  const by = new Map<string, { total: number; share: number; paid: number; n: number }>();
  for (const s of some) {
    const t = by.get(s.g.currency) ?? { total: 0, share: 0, paid: 0, n: 0 };
    t.total += s.e.amount;
    t.share += s.e.parts.find((p) => p.memberId === s.me.id)?.amount ?? 0;
    if (s.e.paidByMemberId === s.me.id) t.paid += s.e.amount;
    t.n += 1;
    by.set(s.g.currency, t);
  }
  const say = [...by]
    .map(([currency, t], i) => {
      const money = (n: number) => formatAmount(n, currency);
      const yours = `Your share is ${money(t.share)}, and you paid ${money(t.paid)}.`;
      const head = i > 0 ? 'And ' : range ? `${range.said}, ` : '';
      if (g && !range && !words.length) return `${g.name} has spent ${money(t.total)} together, over ${count(t.n, 'spend')}. ${yours}`;
      return `${head}${money(t.total)} was spent${on}${there}, over ${count(t.n, 'spend')}. ${yours}`;
    })
    .join(' ');
  return { kind: 'done', say, ...(g ? { groupId: g.id } : {}) };
}

/** The spends that have every word: as whole words when any do ("rent", not "rental"), else as the start of one ("cab" for Cabs). Newest first. */
export function spendsFor({ repo, userId }: Asking, ask: { words: string[]; group?: Group }): Spend[] {
  const words = ask.words.map(fold).filter(Boolean);
  if (words.length === 0) return [];
  const all = spendsIn(repo, userId, ask.group ? [ask.group] : groupsOf(repo, userId));
  const whole = all.filter((s) => words.every((w) => ` ${fold(s.e.description)} `.includes(` ${w} `)));
  return whole.length ? whole : all.filter((s) => words.every((w) => ` ${fold(s.e.description)} `.includes(` ${w}`)));
}

/** A spend looked up by what it was for: "how much was the dinner", "who paid for the cab". The newest that has every word. */
export function findSpendSaid(a: Asking, ask: { words: string[]; group?: Group }): AssistantAnswer {
  const { tz, now } = a;
  const said = ask.words.join(' ');
  if (ask.words.map(fold).filter(Boolean).length === 0) return { kind: 'unclear', say: 'Say which spend, by what it was for.' };
  const found = spendsFor(a, ask);
  if (found.length === 0) return { kind: 'done', say: `I couldn’t find a spend for “${said}”${ask.group ? ` in ${ask.group.name}` : ''}.` };
  const s = found[0];
  const split = splitSaid(s);
  const more = found.length > 1 ? ` There ${found.length === 2 ? 'is one more' : `are ${found.length - 1} more`} like it in Sattle.` : '';
  return {
    kind: 'done',
    say: `${s.e.description}${spendIn(s)} was ${formatAmount(s.e.amount, s.g.currency)}, paid by ${payerSaid(s)} ${whenSaid(s.e.createdAt, tz, now)}${split}.${more}`,
    groupId: s.g.id,
  };
}

/** The biggest spend, in each currency there is one in: "what's the biggest expense in Goa trip". */
export function biggestSaid(a: Asking, ask: { group?: Group; period?: Period }): AssistantAnswer {
  const { some, scope } = spendsAsked(a, ask);
  if (some.length === 0) return { kind: 'done', say: `Nothing was spent${scope}.` };
  const top = new Map<string, Spend>();
  for (const s of some) if (!top.has(s.g.currency) || s.e.amount > top.get(s.g.currency)!.e.amount) top.set(s.g.currency, s);
  const said = [...top.values()].map(
    (s, i) =>
      `${i === 0 ? `The biggest spend${scope} was` : 'And'} ${formatAmount(s.e.amount, s.g.currency)} for ${s.e.description}${ask.group ? '' : spendIn(s)}, paid by ${payerSaid(s)} ${whenSaid(s.e.createdAt, a.tz, a.now)}.`
  );
  return { kind: 'done', say: said.join(' '), ...(ask.group ? { groupId: ask.group.id } : {}) };
}

/**
 * Who paid for how much: everyone, most first ("who paid the most in Goa
 * trip"), or one person ("how much did Aman pay"). What was paid for spends,
 * that is: payments between two people are `paymentsSaid`.
 */
export function paidSaid(a: Asking, ask: { group?: Group; period?: Period; person?: string }): AssistantAnswer {
  const { repo, userId } = a;
  const g = ask.group;
  const where = g ? { groupId: g.id } : {};
  const { some, scope } = spendsAsked(a, ask);
  const payer = (s: Spend) => s.members.find((m) => m.id === s.e.paidByMemberId);

  if (ask.person) {
    const name = ask.person;
    const scopeGroups = g ? [g] : groupsOf(repo, userId);
    const known = scopeGroups.some((x) => membersNamed(name, repo.members(x.id).filter((m) => !isHeldBy(m, userId))).length > 0);
    if (!known) return { kind: 'unclear', say: `I couldn’t find ${name} in ${g ? g.name : 'any of your groups'}.` };
    const theirs = some.filter((s) => {
      const p = payer(s);
      return p !== undefined && p.id !== s.me.id && membersNamed(name, [p]).length > 0;
    });
    if (theirs.length === 0) return { kind: 'done', say: `${name} hasn’t paid for anything${scope}.`, ...where };
    const by = new Map<string, number>();
    for (const s of theirs) by.set(s.g.currency, (by.get(s.g.currency) ?? 0) + s.e.amount);
    const total = andList([...by].map(([c, n]) => formatAmount(n, c)));
    const what = theirs.slice(0, 3).map((s) => s.e.description);
    const more = theirs.length > what.length ? `, and ${theirs.length - what.length} more` : '';
    const who = payer(theirs[0])!.displayName;
    return { kind: 'done', say: `${who} paid ${total}${scope}, over ${count(theirs.length, 'spend')}: ${more ? what.join(', ') : andList(what)}${more}.`, ...where };
  }

  if (some.length === 0) return { kind: 'done', say: `Nothing was spent${scope}.`, ...where };
  // Someone in two groups is two members: counted together when the name and the currency are the same.
  const by = new Map<string, { who: string; currency: string; paid: number }>();
  for (const s of some) {
    const p = payer(s);
    const who = !p ? 'someone' : p.id === s.me.id ? 'you' : p.displayName;
    const key = `${fold(who)}|${s.g.currency}`;
    const t = by.get(key) ?? { who, currency: s.g.currency, paid: 0 };
    t.paid += s.e.amount;
    by.set(key, t);
  }
  const ranked = [...by.values()].sort((x, y) => y.paid - x.paid);
  const first = ranked[0];
  const rest = ranked.slice(1, 4).map((t) => `${t.who} ${formatAmount(t.paid, t.currency)}`);
  const more = ranked.length > 4 ? `, and ${ranked.length - 4} more` : '';
  const top = `${first.who === 'you' ? 'You' : first.who} paid the most${scope}: ${formatAmount(first.paid, first.currency)}.`;
  return { kind: 'done', say: rest.length ? `${top} Then ${more ? rest.join(', ') : andList(rest)}${more}.` : top, ...where };
}

// ─── Everyone's debts in a group ──────────────────────────────────────────

/** Who owes whom in a group, everyone's debts and not only the speaker's: the biggest first. */
export function debtsSaid({ repo, userId }: Asking, g: Group): AssistantAnswer {
  const debts = [...debtsOf(repo, g)].sort((x, y) => y.amount - x.amount);
  if (debts.length === 0) return { kind: 'done', say: `Everyone is settled up in ${g.name}.`, groupId: g.id };
  const me = repo.memberForUser(g.id, userId);
  const name = (id: string) => (id === me?.id ? 'you' : (repo.member(id)?.displayName ?? 'someone'));
  const said = debts.slice(0, 5).map((d) => {
    const from = name(d.fromMemberId);
    const money = formatAmount(d.amount, g.currency);
    return from === 'you' ? `You owe ${name(d.toMemberId)} ${money}` : `${from} owes ${name(d.toMemberId)} ${money}`;
  });
  const more = debts.length > said.length ? ` And ${debts.length - said.length} more in Sattle.` : '';
  return { kind: 'done', say: `In ${g.name}: ${said.join('. ')}.${more}`, groupId: g.id };
}

// ─── Payments ─────────────────────────────────────────────────────────────

interface Paid {
  /** What changed hands. 0 when what each owed the other came to the same. */
  amount: number;
  currency: string;
  /** Where. Undefined when several debts were settled as one payment (Settlement.batchId). */
  g?: Group;
  /** Who the other side is, in each place it settled something. */
  others: Member[];
  /** True when they paid the speaker. */
  toMe: boolean;
  at: string;
}

/**
 * Payments that went through, between the speaker and anyone, newest first.
 * One undone doesn't count. Several debts settled as one payment were one, for
 * the difference. Where the speaker can't see all of them, what that came to
 * can't be told, and each is on its own.
 */
function paymentsOf(repo: Repo, userId: string): Paid[] {
  const each = groupsOf(repo, userId).flatMap((g) => {
    const me = repo.memberForUser(g.id, userId);
    if (!me) return [];
    return repo.settlements(g.id).flatMap((s) => {
      if (s.status !== 'confirmed' && s.status !== 'manually_confirmed') return [];
      const otherId = s.toMemberId === me.id ? s.fromMemberId : s.fromMemberId === me.id ? s.toMemberId : undefined;
      const other = otherId ? repo.member(otherId) : undefined;
      return other ? [{ s, g, other, toMe: s.toMemberId === me.id }] : [];
    });
  });
  const payments: Paid[] = [];
  const said = new Set<string>();
  for (const { s, g, other, toMe } of each) {
    const parts = each.filter((x) => s.batchId && x.s.batchId === s.batchId);
    if (!s.batchId || parts.length !== s.batchOf) {
      payments.push({ amount: s.amount, currency: g.currency, g, others: [other], toMe, at: s.updatedAt });
    } else if (!said.has(s.batchId)) {
      said.add(s.batchId);
      const net = parts.reduce((sum, x) => sum + (x.toMe ? x.s.amount : -x.s.amount), 0);
      payments.push({ amount: Math.abs(net), currency: g.currency, others: parts.map((x) => x.other), toMe: net > 0, at: s.updatedAt });
    }
  }
  return payments.sort((a, b) => b.at.localeCompare(a.at));
}

/** The last payments, or the last one with someone and where the two stand now: "did Priya pay me". */
export function paymentsSaid(a: Asking, ask: { person?: string }): AssistantAnswer {
  const { repo, userId, tz, now } = a;
  const said = (p: Paid) => {
    const money = formatAmount(p.amount, p.currency);
    const when = `${p.g ? inSaid(p.g) : ''}, ${whenSaid(p.at, tz, now)}`;
    const name = friendName(p.others);
    if (p.amount === 0) return `You and ${name} settled up with nothing to pay${when}`;
    return p.toMe ? `${name} paid you ${money}${when}` : `You paid ${name} ${money}${when}`;
  };
  const all = paymentsOf(repo, userId);
  if (!ask.person) {
    if (all.length === 0) return { kind: 'done', say: 'No payments have been made yet.' };
    const some = all.slice(0, 3);
    return { kind: 'done', say: `${some.length === 1 ? 'The last payment' : `The last ${some.length} payments`}: ${some.map(said).join('. ')}.` };
  }
  const now_ = balance(repo, userId, { with: ask.person });
  if (now_.kind !== 'done') return now_;
  const theirs = all.filter((p) => membersNamed(ask.person!, p.others).length > 0);
  const last = theirs[0] ? `${said(theirs[0])}.` : `There’s no payment between you and ${ask.person} yet.`;
  return { kind: 'done', say: `${last} ${now_.say}` };
}

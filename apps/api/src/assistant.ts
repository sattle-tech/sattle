/**
 * What someone says to Sattle through Siri, and what Sattle says back.
 *
 * Siri hands over the words as heard ("dinner 2400 with Priya and Aman"), or
 * the same in parts from the Shortcuts app. This reads them, works out which
 * group is meant from who was named, and either does it at once and says so
 * ("Added ₹2,400 for Dinner to Goa trip, split between you, Priya and Aman"),
 * or asks the one thing it can't work out. It asks only when:
 *   - the amount or what it was for wasn't said            → ask
 *   - more than one group fits, or none, or no group was
 *     named and there's no default                          → choose_group
 *   - doing it would add someone to a group or make one     → confirm
 * Anything that fits one group is done without a question: the person can
 * undo it, and is told exactly what was done, and where, so they know.
 *
 * Every answer is a sentence to say (`say`). The conversation keeps no state
 * here: the client asks again with what it was asked for added (an amount,
 * a groupId, newGroup, confirmed). English only, as Siri hears it.
 *
 * Nothing here runs a payment. A payment needs the app (UPI or a wallet), so
 * Siri opens it for that; marking a debt paid is done here, at once, as the
 * app does (it can be undone there).
 */

import {
  SattleError,
  formatAmount,
  isBitcoin,
  isHeldBy,
  resolveParts,
  settledByMarking,
  type Debt,
  type Expense,
  type Group,
  type Member,
  type Settlement,
} from '@sattle/core';

import type { Ctx } from './context';
import { transaction } from './db';
import { checkExpenseOwner } from './groupRules';
import { newId, nowIso, type Repo } from './repo';
import { checkNoPaymentUnderWay, checkSettlement, debtsOf, newSettlement } from './settlementRules';

// ─── Answers ──────────────────────────────────────────────────────────────

export interface GroupChoice {
  id: string;
  name: string;
  /** Who would be added to it for this: the names said that aren't in it. */
  adds: string[];
}

export type AssistantAnswer =
  /** Done; `say` says what, and where. A balance with one person says in `youOwe` whether there's anything to pay them. */
  | { kind: 'done'; say: string; groupId?: string; expenseId?: string; settlementId?: string; youOwe?: boolean }
  /** Something needed wasn't said. Ask again with it. */
  | { kind: 'ask'; field: 'amount' | 'description' | 'person'; say: string }
  /** Which group? Ask again with `groupId`, or with `newGroup: true` when `newGroup` is offered. */
  | { kind: 'choose_group'; say: string; reason: 'several' | 'none' | 'no_default'; options: GroupChoice[]; newGroup?: string }
  /** About to change who is in a group, make one, or remove a spend. Ask again with `confirmed: true`, and `expenseId` when given. */
  | { kind: 'confirm'; say: string; expenseId?: string }
  /** Can't be done as said. `say` says why, and what would work. */
  | { kind: 'unclear'; say: string };

// ─── Reading what was said ────────────────────────────────────────────────

/** Lower case, no accents, words only: how two names are compared. */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Words that mean the whole group. */
const EVERYONE = String.raw`everyone|everybody|all of us|all|the whole group|the group|the gang|the whole gang`;
/** Words that are the speaker, not someone to find. */
const SPEAKER = new Set(['me', 'myself', 'i', 'us', 'you', 'mine']);

export type SaidCurrency = 'INR' | 'USD' | 'BTC';

const CURRENCY_WORDS: [RegExp, SaidCurrency][] = [
  [/^(₹|rs\.?|inr|rupees?|bucks)$/i, 'INR'],
  [/^(\$|usd|dollars?)$/i, 'USD'],
  [/^(sats?|satoshis?|btc)$/i, 'BTC'],
];

const currencyOf = (word: string | undefined): SaidCurrency | undefined =>
  word ? CURRENCY_WORDS.find(([re]) => re.test(word.trim()))?.[1] : undefined;

const MULTIPLIERS: Record<string, number> = { k: 1_000, thousand: 1_000, hundred: 100, lakh: 100_000, lac: 100_000 };

const AMOUNT =
  /(?:(?:(₹|\$)|\b(rs\.?|inr|usd))\s*)?\b(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d+))?(?:\s*(k|thousand|hundred|lakh|lac)\b)?(?:\s*(rupees?|rs\b\.?|inr\b|bucks\b|dollars?\b|usd\b|sats?\b|satoshis?\b|btc\b))?/gi;

/**
 * "2,400", "₹2400", "2.5k", "1 lakh", "15000 sats": the amount in the words,
 * and the words without it. Of several numbers ("2 pizzas 800"), one said
 * with a currency or "k" wins, and otherwise the biggest.
 */
export function readAmount(text: string): { amount?: number; currency?: SaidCurrency; rest: string } {
  const found = [...text.matchAll(AMOUNT)].map((m) => {
    const whole = Number(m[3].replace(/,/g, ''));
    const value = Number(`${whole}.${m[4] ?? '0'}`) * (m[5] ? MULTIPLIERS[m[5].toLowerCase()] : 1);
    const currency = currencyOf(m[1] ?? m[2]) ?? currencyOf(m[6]);
    return { m, value, currency, marked: Boolean(currency || m[5]) };
  });
  const best = found
    .filter((f) => f.value > 0)
    .sort((a, b) => Number(b.marked) - Number(a.marked) || b.value - a.value)[0];
  if (!best) return { rest: text };
  const at = best.m.index ?? 0;
  return {
    amount: best.value,
    ...(best.currency ? { currency: best.currency } : {}),
    rest: `${text.slice(0, at)} ${text.slice(at + best.m[0].length)}`,
  };
}

/** "Priya, Aman and Rohan" → the names, without the speaker. */
export function readNames(list: string): string[] {
  return list
    .split(/\s*(?:,|&|\+|\band\b|\bplus\b)\s*/i)
    .map((n) => n.replace(/[.!?]+$/, '').trim())
    .filter((n) => n && !SPEAKER.has(fold(n)));
}

export interface SpendWords {
  /** As said, in whole rupees, dollars or sats: 2400, 12.5. */
  amount?: number;
  currency?: SaidCurrency;
  description?: string;
  /** The names said, as said. Empty with `everyone`, or when nobody was named. */
  people: string[];
  everyone: boolean;
  /** Who paid, when it wasn't the speaker. */
  payer?: string;
  /** The group named ("in Goa trip"), one of `groupNames`. */
  group?: string;
}

/**
 * Reads a spend as heard. `groupNames` are the speaker's groups, so a group
 * named in it ("to Flat 4B") is picked out before anything else: its name
 * may hold a number, or a word like "with".
 */
export function readSpend(text: string, groupNames: string[] = []): SpendWords {
  let s = ` ${text.replace(/\s+/g, ' ')} `;
  const take = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(s);
    if (m) s = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`;
    return m;
  };

  let group: string | undefined;
  for (const name of [...groupNames].sort((a, b) => b.length - a.length)) {
    if (take(new RegExp(String.raw`\s(?:in|to|into|on|under)\s+(?:the\s+)?${escape(name)}(?:\s+group)?(?=[\s,.!?])`, 'i'))) {
      group = name;
      break;
    }
  }

  let payer: string | undefined;
  const paidBy = take(/\s(?:paid\s+by|paid\s+for\s+by)\s+([\p{L}][\p{L}'-]*(?:\s+[\p{L}][\p{L}'-]*)?)(?=\s+(?:for|with|between|among|amongst|split|on|in|to)\b|[\s,.!?]*$|,)/iu);
  if (paidBy) payer = paidBy[1];
  else {
    const said = take(/^\s+([\p{L}][\p{L}'-]*)\s+(?:paid|spent|put in)\s/iu);
    if (said && !SPEAKER.has(fold(said[1]))) payer = said[1];
    else if (said) s = ` ${s}`; // "I paid": the speaker, nothing to keep
  }

  const { amount, currency, rest } = readAmount(s);
  s = rest;

  let everyone = false;
  let people: string[] = [];
  if (take(new RegExp(String.raw`\s(?:and\s+)?(?:split\s+(?:it\s+|this\s+|that\s+)?(?:equally\s+|evenly\s+)?)?(?:with|between|among|amongst|for|across)\s+(?:${EVERYONE})(?=[\s,.!?])`, 'i'))) {
    everyone = true;
  } else {
    const named = take(
      /\s(?:and\s+)?(?:split\s+(?:it\s+|this\s+|that\s+)?(?:equally\s+|evenly\s+)?)?(?:with|between|among|amongst)\s+(.+?)(?=\s+(?:for|on|paid|to|in)\s|[.!?]|\s*$)/i
    );
    if (named) people = readNames(named[1]);
  }
  if (!everyone && take(new RegExp(String.raw`\s(?:${EVERYONE.replace('|all|', '|')})(?=[\s,.!?])`, 'i'))) everyone = true;

  const description = s
    .replace(/^\s*(?:hey\s+)?(?:please\s+)?(?:add|log|record|put(?:\s+in)?|note)?\s*(?:a|an|the|new|my)?\s*(?:new\s+)?(?:spends?|expenses?|bill|cost|payment|split)?\s*/i, ' ')
    .replace(/\b(?:i|we)\s+(?:spent|paid)\b/gi, ' ')
    .replace(/\b(?:spent|split(?:\s+it)?(?:\s+equally|\s+evenly)?|equally|evenly)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:!?-]*(?:of|for|on|towards|toward)\s+/i, '')
    .replace(/\s+(?:of|for|on|to|and|with)\s*[,.!?]*\s*$/i, '')
    .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')
    .replace(/^(?:a|an|the)\s+(?=\S)/i, '')
    .trim();

  return {
    ...(amount !== undefined ? { amount } : {}),
    ...(currency ? { currency } : {}),
    ...(description ? { description: description.charAt(0).toUpperCase() + description.slice(1) } : {}),
    people,
    everyone,
    ...(payer ? { payer } : {}),
    ...(group ? { group } : {}),
  };
}

// ─── Finding people ───────────────────────────────────────────────────────

/** How far apart two words are: letters changed, added or dropped. For a name Siri heard a letter off ("Amman"). */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row[j];
      row[j] = next;
    }
  }
  return row[b.length];
}

/**
 * The members a name said could be, best first: the whole name, then the
 * first name, then any one of their names, then the start of one, then one a
 * letter or two off. The first of those that finds anyone is the answer.
 */
export function membersNamed(name: string, members: Member[]): Member[] {
  const n = fold(name);
  if (!n) return [];
  const words = (m: Member) => fold(m.displayName).split(' ');
  const tries: ((m: Member) => boolean)[] = [
    (m) => fold(m.displayName) === n,
    (m) => words(m)[0] === n,
    (m) => words(m).includes(n),
    (m) => n.length >= 3 && words(m).some((w) => w.startsWith(n)),
    (m) => n.length >= 4 && words(m).some((w) => distance(w, n) <= (n.length >= 7 ? 2 : 1)),
  ];
  for (const t of tries) {
    const found = members.filter(t);
    if (found.length) return found;
  }
  return [];
}

/** "you", "you and Priya", "you, Priya and Aman". */
export function andList(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "or" for a choice: "Goa trip, Flat 4B or Office". */
const orList = (names: string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;

// ─── The speaker's groups ─────────────────────────────────────────────────

interface Fit {
  group: Group;
  me: Member;
  /** Everyone else in it. */
  others: Member[];
  /** The names said, found in it. */
  found: Member[];
  /** The names said that aren't in it. */
  missing: string[];
  /** Names that could be more than one person in it. */
  unsure: { name: string; members: Member[] }[];
}

function fitOf(repo: Repo, group: Group, userId: string, names: string[]): Fit {
  const members = repo.members(group.id);
  const me = members.find((m) => isHeldBy(m, userId))!;
  const others = members.filter((m) => m.id !== me.id);
  const found: Member[] = [];
  const missing: string[] = [];
  const unsure: Fit['unsure'] = [];
  for (const name of names) {
    const ms = membersNamed(name, others);
    if (ms.length === 0) missing.push(name);
    else if (ms.length === 1) {
      if (!found.includes(ms[0])) found.push(ms[0]);
    } else unsure.push({ name, members: ms });
  }
  return { group, me, others, found, missing, unsure };
}

/** The default group first, then as GET /groups lists them: newest first. */
function groupsOf(repo: Repo, userId: string): Group[] {
  const all = repo.groupsForUser(userId);
  const d = repo.defaultGroupOf(userId);
  return d ? [...all.filter((g) => g.id === d), ...all.filter((g) => g.id !== d)] : all;
}

const groupNamed = (groups: Group[], name: string | undefined) =>
  name ? groups.find((g) => fold(g.name) === fold(name)) : undefined;

/** The group asked for by id, as one of the speaker's. */
function chosenGroup(groups: Group[], id: string): Group {
  const g = groups.find((x) => x.id === id);
  if (!g) throw new SattleError('not_found', 'That group doesn’t exist, or you’re not in it.');
  return g;
}

/** A name for a group made of the people named: "Priya and Aman". */
const groupNameFor = (names: string[]) => andList(names).slice(0, 80);

// ─── Adding a spend ───────────────────────────────────────────────────────

export interface SpendAsk {
  /** The words as heard. */
  text?: string;
  /** In whole rupees, dollars or sats, as said; over what `text` says. */
  amount?: number;
  description?: string;
  /** Names to split with, besides the speaker. */
  people?: string[];
  everyone?: boolean;
  /** The group, once chosen (choose_group), or named. */
  groupId?: string;
  /** Make a group of the people named for it (choose_group's newGroup). */
  newGroup?: boolean;
  /** The currency of a group made for it. The speaker's other groups' otherwise. */
  currency?: string;
  /** Yes to a confirm. */
  confirmed?: boolean;
}

/** What a typed amount is in a group's minor units: paise and cents, or sats as they are. */
const toMinor = (amount: number, currency: string) => Math.round(amount * (isBitcoin(currency) ? 1 : 100));

const CURRENCY_NAMES: Record<string, string> = { INR: 'rupees', USD: 'dollars', BTC: 'sats' };

/** "Split between you, Priya and Aman", or "between all 5 of you", and what each pays when it comes out even. */
function splitSaid(expense: Expense, members: Member[], me: Member, currency: string, everyone: boolean): string {
  const ids = expense.parts.map((p) => p.memberId);
  const names = ids.map((id) => (id === me.id ? 'you' : members.find((m) => m.id === id)!.displayName));
  const each = expense.parts.every((p) => p.amount === expense.parts[0].amount)
    ? `, ${formatAmount(expense.parts[0].amount, currency)} each`
    : '';
  if (ids.length === 1) return names[0] === 'you' ? ', all yours' : `, all on ${names[0]}`;
  if (everyone && ids.length > 3) return `, split between all ${ids.length} of you${each}`;
  const ordered = names.includes('you') ? ['you', ...names.filter((n) => n !== 'you')] : names;
  return `, split between ${andList(ordered)}${each}`;
}

export function addSpend(ctx: Pick<Ctx, 'db' | 'repo' | 'wallets'>, userId: string, ask: SpendAsk): AssistantAnswer {
  const { db, repo } = ctx;
  const groups = groupsOf(repo, userId);
  const heard = readSpend(ask.text ?? '', groups.map((g) => g.name));
  const amount = ask.amount ?? heard.amount;
  const description = ask.description?.trim() || heard.description;
  const people = ask.people?.length ? ask.people.flatMap(readNames) : heard.people;
  const everyone = ask.everyone ?? (heard.everyone && people.length === 0);

  if (!amount || !(amount > 0)) return { kind: 'ask', field: 'amount', say: 'How much was it?' };
  if (!description) return { kind: 'ask', field: 'description', say: 'What was it for?' };

  // Which group.
  let fit: Fit | undefined;
  let making: string | undefined;
  if (ask.newGroup) {
    if (people.length === 0) return { kind: 'unclear', say: 'Say who the new group is with, and I’ll make it.' };
    making = groupNameFor(people);
  } else if (ask.groupId) {
    fit = fitOf(repo, chosenGroup(groups, ask.groupId), userId, people);
  } else if (heard.group) {
    fit = fitOf(repo, groupNamed(groups, heard.group)!, userId, people);
  } else if (people.length) {
    const fits = groups.map((g) => fitOf(repo, g, userId, people));
    const whole = fits.filter((f) => f.missing.length === 0 && f.unsure.length === 0);
    const anyUnsure = fits.filter((f) => f.missing.length === 0 && f.unsure.length > 0);
    const defaultId = repo.defaultGroupOf(userId);
    if (whole.length === 1) fit = whole[0];
    else if (whole.length > 1) {
      fit = whole.find((f) => f.group.id === defaultId);
      if (!fit) {
        return {
          kind: 'choose_group',
          reason: 'several',
          options: whole.map((f) => ({ id: f.group.id, name: f.group.name, adds: [] })),
          say: `${andList(people)} ${people.length === 1 ? 'is' : 'are'} in ${andList(whole.map((f) => f.group.name))}. Which group?`,
        };
      }
    } else if (anyUnsure.length === 1) fit = anyUnsure[0];
    else {
      if (groups.length === 0) making = groupNameFor(people);
      else {
        const newGroup = groupNameFor(people);
        const someIn = fits.some((f) => f.missing.length < people.length);
        const isnt = people.length === 1 ? 'isn’t' : someIn ? 'aren’t together' : 'aren’t';
        return {
          kind: 'choose_group',
          reason: 'none',
          options: fits.map((f) => ({ id: f.group.id, name: f.group.name, adds: f.missing })),
          newGroup,
          say: `${andList(people)} ${isnt} in any of your groups. Which group should I add ${people.length === 1 ? people[0] : 'them'} to, or should I make a new group?`,
        };
      }
    }
  } else {
    const defaultId = repo.defaultGroupOf(userId);
    const g = groups.find((x) => x.id === defaultId) ?? (groups.length === 1 ? groups[0] : undefined);
    if (!g) {
      if (groups.length === 0) {
        return { kind: 'unclear', say: 'You’re not in a group yet. Say who it’s split with, and I’ll make one.' };
      }
      return {
        kind: 'choose_group',
        reason: 'no_default',
        options: groups.map((x) => ({ id: x.id, name: x.name, adds: [] })),
        say: `Which group: ${orList(groups.map((x) => x.name))}? You can pick a default group in Sattle, so I don’t have to ask.`,
      };
    }
    fit = fitOf(repo, g, userId, []);
  }

  if (fit?.unsure.length) {
    const u = fit.unsure[0];
    return {
      kind: 'unclear',
      say: `${fit.group.name} has ${andList(u.members.map((m) => m.displayName))}. Say which ${u.name} by their whole name.`,
    };
  }

  const currency = fit?.group.currency ?? ask.currency ?? mostUsedCurrency(groups);
  if (heard.currency && heard.currency !== currency && !ask.amount) {
    const where = fit ? fit.group.name : 'That group';
    return { kind: 'unclear', say: `${where} is kept in ${CURRENCY_NAMES[currency] ?? currency}. Say the amount in ${CURRENCY_NAMES[currency] ?? currency}.` };
  }
  const minor = toMinor(amount, currency);
  if (minor <= 0) return { kind: 'ask', field: 'amount', say: 'How much was it?' };
  const money = formatAmount(minor, currency);

  // Who paid, if not the speaker: someone already in the group.
  let payer: Member | undefined;
  if (heard.payer) {
    const ms = fit ? membersNamed(heard.payer, fit.others) : [];
    if (ms.length !== 1) {
      return {
        kind: 'unclear',
        say: fit
          ? `I couldn’t find ${heard.payer} in ${fit.group.name}. Say who paid by the name they have there.`
          : `${heard.payer} isn’t in a group with you yet. Add the spend in Sattle.`,
      };
    }
    payer = ms[0];
  }

  const adding = fit ? fit.missing : people;
  if ((making || adding.length > 0) && !ask.confirmed) {
    // A payer not named among the people still gets a share (see below), so they're said here too.
    const payerToo = payer && !fit?.found.some((m) => m.id === payer.id) ? [payer.displayName] : [];
    const between = andList(['you', ...(fit ? fit.found.map((m) => m.displayName) : []), ...adding, ...payerToo]);
    const paidBy = payer ? `, paid by ${payer.displayName}` : '';
    return {
      kind: 'confirm',
      say: making
        ? `Make a new group, ${making}, and add ${money} for ${description}, split between ${between}?`
        : `Add ${andList(adding)} to ${fit!.group.name}, and ${money} for ${description}${paidBy}, split between ${between}?`,
    };
  }

  const done = transaction(db, () => {
    let group: Group;
    let me: Member;
    let split: Member[];
    if (making) {
      group = makeGroup(ctx, userId, making, currency, people);
      const members = repo.members(group.id);
      me = members.find((m) => isHeldBy(m, userId))!;
      split = members;
    } else {
      group = fit!.group;
      me = fit!.me;
      const added = adding.map((displayName) => {
        const m = repo.appendMember({ id: newId('m'), groupId: group.id, displayName: displayName.slice(0, 40), status: 'ghost' });
        repo.noteGroupChange(group.id, me.id, { kind: 'member_added', name: m.displayName });
        return m;
      });
      group = repo.groupForUser(group.id, userId);
      const named = [...fit!.found, ...added];
      split = people.length === 0 || everyone ? repo.members(group.id) : [me, ...named];
      if (payer && !split.some((m) => m.id === payer.id)) split.push(payer);
    }
    const input = {
      groupId: group.id,
      description: description.slice(0, 200),
      amount: minor,
      paidByMemberId: (payer ?? me).id,
      splitMode: 'equal' as const,
      parts: split.map((m) => ({ memberId: m.id })),
    };
    const expense = repo.insertExpense({
      id: newId('e'),
      ...input,
      parts: resolveParts(input, group.currency),
      createdAt: nowIso(),
      addedByMemberId: me.id,
    });
    return { group, me, expense, added: making ? [] : adding };
  });

  const members = repo.members(done.group.id);
  const paid = payer ? `, paid by ${payer.displayName}` : '';
  const split = splitSaid(done.expense, members, done.me, done.group.currency, everyone || people.length === 0);
  const say = making
    ? `Made a new group, ${done.group.name}, and added ${money} for ${description}${paid}${split}.`
    : done.added.length
      ? `Added ${andList(done.added)} to ${done.group.name}, and ${money} for ${description}${paid}${split}.`
      : `Added ${money} for ${description} to ${done.group.name}${paid}${split}.`;
  return { kind: 'done', say, groupId: done.group.id, expenseId: done.expense.id };
}

/** The currency most of the speaker's groups are kept in; rupees when they have none. */
function mostUsedCurrency(groups: Group[]): string {
  const counts = new Map<string, number>();
  for (const g of groups) counts.set(g.currency, (counts.get(g.currency) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'INR';
}

/** A group as POST /groups makes one: the speaker first, claimed, everyone else a ghost. */
export function makeGroup(
  { repo, wallets }: Pick<Ctx, 'repo' | 'wallets'>,
  userId: string,
  name: string,
  currency: string,
  memberNames: string[]
): Group {
  const user = repo.userById(userId)!;
  const groupId = newId('g');
  const creatorId = newId('m');
  repo.insertGroup({ id: groupId, name, currency, createdAt: nowIso(), simplifyDebts: true, createdByMemberId: creatorId });
  repo.appendMember({ id: creatorId, groupId, displayName: user.displayName, status: wallets.connection(userId).connected ? 'nwc_linked' : 'joined', claimedByUserId: userId });
  for (const displayName of memberNames) {
    repo.appendMember({ id: newId('m'), groupId, displayName: displayName.slice(0, 40), status: 'ghost' });
  }
  return repo.groupForUser(groupId, userId);
}

// ─── Taking back the last spend ───────────────────────────────────────────

/**
 * The last spend the speaker added, in any group, removed once they say yes.
 * Only one they may change (checkExpenseOwner). The history keeps that it was
 * removed, as it does when it's removed in the app.
 */
export function undoLastSpend(ctx: Pick<Ctx, 'db' | 'repo'>, userId: string, ask: { expenseId?: string; confirmed?: boolean }): AssistantAnswer {
  const { db, repo } = ctx;
  const groups = repo.groupsForUser(userId);
  let last: { e: Expense; g: Group } | undefined;
  for (const g of groups) {
    const me = repo.memberForUser(g.id, userId);
    if (!me) continue;
    for (const e of repo.expenses(g.id)) {
      if (e.addedByMemberId !== me.id) continue;
      if (ask.expenseId ? e.id === ask.expenseId : !last || e.createdAt > last.e.createdAt) last = { e, g };
    }
  }
  if (!last) {
    return { kind: 'unclear', say: ask.expenseId ? 'That spend is already gone.' : 'You haven’t added a spend I can take back.' };
  }
  const { e, g } = last;
  const what = `${formatAmount(e.amount, g.currency)} for ${e.description}`;
  if (!ask.confirmed || !ask.expenseId) {
    return { kind: 'confirm', say: `Remove ${what} from ${g.name}?`, expenseId: e.id };
  }
  transaction(db, () => {
    checkExpenseOwner(repo, e, userId);
    repo.deleteExpense(e, repo.memberForUser(g.id, userId)!.id);
  });
  return { kind: 'done', say: `Removed ${what} from ${g.name}.`, groupId: g.id, expenseId: e.id };
}

// ─── Balances ─────────────────────────────────────────────────────────────

interface MyDebt {
  group: Group;
  debt: Debt;
  /** Who the other side is. */
  other: Member;
  /** True when they owe the speaker. */
  owedToMe: boolean;
}

function myDebts(repo: Repo, userId: string, groups: Group[]): MyDebt[] {
  return groups.flatMap((group) => {
    const me = repo.memberForUser(group.id, userId);
    if (!me) return [];
    return debtsOf(repo, group).flatMap((debt): MyDebt[] => {
      if (debt.toMemberId === me.id) return [{ group, debt, other: repo.member(debt.fromMemberId)!, owedToMe: true }];
      if (debt.fromMemberId === me.id) return [{ group, debt, other: repo.member(debt.toMemberId)!, owedToMe: false }];
      return [];
    });
  });
}

const sentenceOf = (d: MyDebt, where = true) => {
  const money = formatAmount(d.debt.amount, d.group.currency);
  const there = where ? ` in ${d.group.name}` : '';
  return d.owedToMe ? `${d.other.displayName} owes you ${money}${there}` : `You owe ${d.other.displayName} ${money}${there}`;
};

/** Totals in each currency: "₹3,200", or "₹3,200 and 15,000 sats". */
function totals(ds: MyDebt[]): string {
  const by = new Map<string, number>();
  for (const d of ds) by.set(d.group.currency, (by.get(d.group.currency) ?? 0) + d.debt.amount);
  return andList([...by].map(([c, n]) => formatAmount(n, c)));
}

/**
 * Where the speaker stands: overall, with one person (by name, across every
 * group they share), or in one group. Reading only.
 */
export function balance(repo: Repo, userId: string, ask: { with?: string; groupId?: string }): AssistantAnswer {
  const groups = groupsOf(repo, userId);
  if (groups.length === 0) return { kind: 'done', say: 'You’re not in any group yet.' };

  // A group, when one is named, bounds everything below, the person included.
  const g = ask.groupId ? chosenGroup(groups, ask.groupId) : undefined;
  const scope = g ? [g] : groups;
  const where = g ? { groupId: g.id } : {};
  const all = myDebts(repo, userId, scope);

  if (ask.with?.trim()) {
    const name = ask.with.trim();
    const known = scope.some((s) => membersNamed(name, repo.members(s.id).filter((m) => !isHeldBy(m, userId))).length > 0);
    if (!known) return { kind: 'unclear', say: `I couldn’t find ${name} in ${g ? g.name : 'any of your groups'}.` };
    const ds = all.filter((d) => membersNamed(name, [d.other]).length > 0);
    if (ds.length === 0) return { kind: 'done', say: `You and ${name} are settled up${g ? ` in ${g.name}` : ''}.`, ...where, youOwe: false };
    return { kind: 'done', say: `${ds.map((d) => sentenceOf(d)).join('. ')}.`, ...where, youOwe: ds.some((d) => !d.owedToMe) };
  }

  if (g) {
    if (all.length === 0) return { kind: 'done', say: `You’re settled up in ${g.name}.`, groupId: g.id };
    return { kind: 'done', say: `In ${g.name}: ${all.map((d) => sentenceOf(d, false)).join('. ')}.`, groupId: g.id };
  }

  if (all.length === 0) return { kind: 'done', say: 'You’re all settled up.' };
  const owed = all.filter((d) => d.owedToMe);
  const owe = all.filter((d) => !d.owedToMe);
  const head = [
    owed.length ? `You’re owed ${totals(owed)}` : '',
    owe.length ? `${owed.length ? 'you' : 'You'} owe ${totals(owe)}` : '',
  ]
    .filter(Boolean)
    .join(', and ');
  const top = [...all].sort((a, b) => b.debt.amount - a.debt.amount).slice(0, 3);
  const more = all.length > top.length ? ` And ${all.length - top.length} more in Sattle.` : '';
  return { kind: 'done', say: `${head}. ${top.map((d) => sentenceOf(d)).join('. ')}.${more}` };
}

// ─── Marking a debt paid ──────────────────────────────────────────────────

export interface SettleAsk {
  /** The words as heard: "Priya paid me 500", "I paid Aman", "settle up with Priya". */
  text?: string;
  /** Whom, over what `text` says. */
  person?: string;
  /** In whole rupees, dollars or sats; all of it when not said. */
  amount?: number;
  /** Who paid whom, over what `text` says. Either way when not said. */
  direction?: 'they_paid' | 'i_paid';
  groupId?: string;
}

/** Who, which way and how much, from "Priya paid me 500", "I paid Aman 300", "settle up with Priya". */
export function readSettle(text: string): { person?: string; direction?: 'they_paid' | 'i_paid'; amount?: number } {
  const { amount, rest } = readAmount(` ${text.replace(/\s+/g, ' ')} `);
  const s = rest.replace(/\s+/g, ' ').trim();
  const some = amount ? { amount } : {};
  const NAME = String.raw`([\p{L}][\p{L}'-]*(?:\s+(?!(?:paid|me|us|back|for|in|to|the|all|everything|off|as|up|has)\b)[\p{L}][\p{L}'-]*)?)`;
  const first = (res: string[]): string | undefined => {
    for (const r of res) {
      const m = new RegExp(r, 'iu').exec(s);
      if (m && !SPEAKER.has(fold(m[1]))) return m[1];
    }
    return undefined;
  };
  const iPaid = first([
    String.raw`\b(?:i|we)\s+(?:paid|sent|gave|returned|paid back)\s+(?:back\s+)?${NAME}`,
    String.raw`^(?:paid|sent)\s+${NAME}`,
  ]);
  if (iPaid) return { person: iPaid, direction: 'i_paid', ...some };
  const theyPaid = first([
    String.raw`${NAME}\s+(?:paid|sent|gave|returned|paid back)\s+(?:me|us)\b`,
    String.raw`(?:got|received)\s+(?:it\s+|money\s+)?from\s+${NAME}`,
    String.raw`^${NAME}\s+(?:paid|has paid|settled|paid up)\b`,
  ]);
  if (theyPaid) return { person: theyPaid, direction: 'they_paid', ...some };
  const either = first([String.raw`(?:settle|square|clear|mark)(?:\s+up)?\s+(?:with\s+)?${NAME}`]);
  if (either) return { person: either, ...some };
  return some;
}

/**
 * Marks a debt between the speaker and someone paid, all of it or part, at
 * once, as Mark as settled does in the app (POST
 * /groups/:id/settlements/manual): it can be undone there. Asks which group
 * only when debts with that person, that way, are in more than one and none
 * is the default.
 */
export function settle(ctx: Pick<Ctx, 'db' | 'repo'>, userId: string, ask: SettleAsk): AssistantAnswer {
  const { db, repo } = ctx;
  const heard = readSettle(ask.text ?? '');
  const person = ask.person?.trim() || heard.person;
  const direction = ask.direction ?? heard.direction;
  const amount = ask.amount ?? heard.amount;
  if (!person) return { kind: 'ask', field: 'person', say: 'Who with?' };

  const groups = groupsOf(repo, userId);
  const inGroups = ask.groupId ? [chosenGroup(groups, ask.groupId)] : groups;
  const ds = myDebts(repo, userId, inGroups).filter(
    (d) =>
      membersNamed(person, [d.other]).length > 0 &&
      (direction === undefined || d.owedToMe === (direction === 'they_paid'))
  );
  if (ds.length === 0) {
    const known = groups.some((g) => membersNamed(person, repo.members(g.id).filter((m) => !isHeldBy(m, userId))).length > 0);
    if (!known) return { kind: 'unclear', say: `I couldn’t find ${person} in any of your groups.` };
    const which = direction === 'they_paid' ? `${person} doesn’t owe you anything` : direction === 'i_paid' ? `You don’t owe ${person} anything` : `You and ${person} are settled up`;
    return { kind: 'done', say: `${which}${ask.groupId ? ` in ${inGroups[0].name}` : ''}.` };
  }
  // Two people of that name in one group: say which by their whole name.
  const sameGroup = ds.find((d, i) => ds.findIndex((x) => x.group.id === d.group.id) !== i);
  if (sameGroup) {
    const names = ds.filter((d) => d.group.id === sameGroup.group.id).map((d) => d.other.displayName);
    return { kind: 'unclear', say: `${sameGroup.group.name} has ${andList(names)}. Say which ${person} by their whole name.` };
  }
  let d = ds[0];
  if (ds.length > 1) {
    const defaultId = repo.defaultGroupOf(userId);
    const inDefault = ds.find((x) => x.group.id === defaultId);
    if (!inDefault) {
      return {
        kind: 'choose_group',
        reason: 'several',
        options: ds.map((x) => ({ id: x.group.id, name: x.group.name, adds: [] })),
        say: `${ds.map((x) => sentenceOf(x)).join('. ')}. Which group?`,
      };
    }
    d = inDefault;
  }

  const currency = d.group.currency;
  const minor = amount ? toMinor(amount, currency) : d.debt.amount;
  if (minor <= 0) return { kind: 'ask', field: 'amount', say: 'How much?' };
  if (minor > d.debt.amount) {
    return { kind: 'unclear', say: `That’s more than is owed. ${sentenceOf(d)}.` };
  }
  const body = { fromMemberId: d.debt.fromMemberId, toMemberId: d.debt.toMemberId, amount: minor };
  const s: Settlement = transaction(db, () => {
    checkSettlement(repo, d.group, body);
    checkNoPaymentUnderWay(repo, d.group, body);
    return repo.insertSettlement({
      ...newSettlement(d.group, body, 'manual', 'manually_confirmed'),
      recordedByMemberId: repo.memberForUser(d.group.id, userId)!.id,
    });
  });
  const money = formatAmount(minor, currency);
  const left = d.debt.amount - minor;
  const whoPaid = d.owedToMe ? `${d.other.displayName} paid you ${money}` : `you paid ${d.other.displayName} ${money}`;
  const after =
    left > 0
      ? d.owedToMe
        ? ` ${d.other.displayName} still owes you ${formatAmount(left, currency)} there.`
        : ` You still owe ${d.other.displayName} ${formatAmount(left, currency)} there.`
      : ` You’re settled up with ${d.other.displayName} there.`;
  const marking = settledByMarking(currency) ? '' : ' You can undo it in Sattle.';
  return {
    kind: 'done',
    say: `Marked in ${d.group.name}: ${whoPaid}.${after}${marking}`,
    groupId: d.group.id,
    settlementId: s.id,
  };
}

// ─── Making a group ───────────────────────────────────────────────────────

/** "Goa trip with Priya and Aman": a group made at once, and said back. */
export function startGroup(
  ctx: Pick<Ctx, 'db' | 'repo' | 'wallets'>,
  userId: string,
  ask: { name?: string; people?: string[] | string; text?: string; currency?: string }
): AssistantAnswer {
  const { db, repo } = ctx;
  let name = ask.name?.trim();
  let people = typeof ask.people === 'string' ? readNames(ask.people) : (ask.people ?? []).flatMap(readNames);
  if (ask.text) {
    const m = /^\s*(?:(?:make|create|start|new)\s+)?(?:a\s+)?(?:new\s+)?(?:group\s+)?(?:called\s+|named\s+)?(.+?)(?:\s+(?:with|for)\s+(.+))?\s*$/i.exec(ask.text);
    if (m) {
      name ||= m[1].replace(/\s+group$/i, '').trim();
      if (people.length === 0 && m[2]) people = readNames(m[2]);
    }
  }
  if (!name) return { kind: 'ask', field: 'description', say: 'What should the group be called?' };
  const groups = repo.groupsForUser(userId);
  const currency = ask.currency ?? mostUsedCurrency(groups);
  const g = transaction(db, () => makeGroup(ctx, userId, name.slice(0, 80), currency, people));
  const with_ = people.length ? ` with you, ${andList(people)}` : ', with only you in it for now';
  return { kind: 'done', say: `Made ${g.name}${with_}.`, groupId: g.id };
}

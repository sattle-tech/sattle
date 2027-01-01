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
 * What the speaker shares with one person outside every group (Group.pair)
 * is a place for a spend with that person, and what's owed in it counts. But
 * it isn't a group to them: it's never listed as one or named, and nobody
 * else can be added to it.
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
  accountOn,
  currencyWord,
  formatAmount,
  friendName,
  isHeldBy,
  minorPerTyped,
  pairFor,
  resolveParts,
  sameName,
  settledByMarking,
  type Debt,
  type Expense,
  type Group,
  type Member,
  type Settlement,
  type SupportedCurrency,
} from '@sattle/core';

import type { Ctx } from './context';
import { transaction } from './db';
import { friendsOf, letIn } from './friends';
import { checkExpenseOwner } from './groupRules';
import { newId, nowIso, type Repo } from './repo';
import { checkNoPaymentUnderWay, checkSettlement, debtsOf, newSettlement } from './settlementRules';

// ─── Answers ──────────────────────────────────────────────────────────────

export interface GroupChoice {
  id: string;
  name: string;
  /** Who would be added to it for this: the names said that aren't in it. */
  adds: string[];
  /** It's what they share with one person, outside every group (Group.pair). */
  pair?: true;
}

export type AssistantAnswer =
  /**
   * Done; `say` says what, and where. A balance with one person says in
   * `youOwe` whether there's anything to pay them.
   *
   * Where an answer is a total and what it's made of, `head` is the total,
   * to say aloud, and `more` the rest, a line each, to show and not say.
   * `say` is still all of it in one piece: what a build that knows neither
   * says, and what's said where nothing can be shown.
   */
  | { kind: 'done'; say: string; head?: string; more?: string[]; groupId?: string; expenseId?: string; settlementId?: string; youOwe?: boolean }
  /**
   * Something needed wasn't said. Ask again with it. `expects` is how to
   * take the reply: a number for an amount, words otherwise. `request`,
   * `name` and `people` are asked only by /assistant/ask (assistantAsk.ts).
   */
  | { kind: 'ask'; field: 'amount' | 'description' | 'person' | 'request' | 'name' | 'people'; say: string; expects?: 'text' | 'amount' }
  /** Which group? Ask again with `groupId`, or with `newGroup: true` when `newGroup` is offered. */
  | { kind: 'choose_group'; say: string; reason: 'several' | 'none' | 'no_default'; options: GroupChoice[]; newGroup?: string }
  /**
   * About to change who is in a group, make one, or remove a spend. Ask again
   * with `confirmed: true`, and `expenseId` when given. `action` names the
   * button: add when absent.
   */
  | { kind: 'confirm'; say: string; expenseId?: string; action?: 'add' | 'make' | 'remove' }
  /** Can't be done as said. `say` says why, and what would work. */
  | { kind: 'unclear'; say: string }
  /** It needs the app, which the client opens: on what the speaker owes `name`, on a group, or just the app. Only from /assistant/ask. */
  | { kind: 'open'; say: string; open: 'pay' | 'group' | 'app'; name?: string; groupId?: string };

// ─── Reading what was said ────────────────────────────────────────────────

/** Lower case, no accents, words only: how two names are compared. */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Words that mean the whole group. */
const EVERYONE = String.raw`everyone|everybody|all of us|all|the whole group|the group|the gang|the whole gang`;
/** Words that are the speaker, not someone to find. */
export const SPEAKER = new Set(['me', 'myself', 'i', 'us', 'we', 'ourselves', 'you', 'mine']);

export type SaidCurrency = SupportedCurrency;

const CURRENCY_WORDS: [RegExp, SaidCurrency][] = [
  [/^(₹|rs\.?|inr|rupees?|bucks)$/i, 'INR'],
  [/^(\$|usd|dollars?)$/i, 'USD'],
  [/^(omr|(omani\s+)?riy?als?)$/i, 'OMR'],
  [/^(sats?|satoshis?|btc)$/i, 'BTC'],
];

const currencyOf = (word: string | undefined): SaidCurrency | undefined =>
  word ? CURRENCY_WORDS.find(([re]) => re.test(word.trim()))?.[1] : undefined;

const MULTIPLIERS: Record<string, number> = { k: 1_000, thousand: 1_000, hundred: 100, lakh: 100_000, lac: 100_000 };

const AMOUNT =
  /(?:(?:(₹|\$)|\b(rs\.?|inr|usd|omr|rupees?|dollars?|riy?als?))\s*)?\b(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d+))?(?:\s*(k|thousand|hundred|lakh|lac)\b)?(?:\s*(rupees?|rs\b\.?|inr\b|bucks\b|dollars?\b|usd\b|(?:omani\s+)?riy?als?\b|omr\b|sats?\b|satoshis?\b|btc\b))?/gi;

const UNITS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1_000, lakh: 100_000, lac: 100_000, lakhs: 100_000, crore: 10_000_000 };
const NUMBER_WORD = String.raw`(?:${[...Object.keys(UNITS), ...Object.keys(TENS), ...Object.keys(SCALES), 'a', 'an'].join('|')})`;
const NUMBER_RUN = new RegExp(String.raw`\b${NUMBER_WORD}(?:[\s-]+(?:and\s+)?${NUMBER_WORD})*\b`, 'gi');

/**
 * "two thousand four hundred" → "2400", "fifteen hundred" → "1500", for when
 * Siri writes a number out. Only a run that is surely a number: one with a
 * tens, a teen or a scale word in it, or said with a currency ("five
 * rupees"). "One" on its own stays a word ("the one with Priya").
 */
export function digitsFor(text: string): string {
  return text.replace(NUMBER_RUN, (run, at: number) => {
    const words = run.toLowerCase().split(/[\s-]+/).filter((w) => w !== 'and');
    const sure = words.some((w) => w in TENS || w in SCALES || UNITS[w] > 10);
    const money = /^\s*(?:rupees?|rs\b|bucks|dollars?|(?:omani\s+)?riy?als?|bai[sz]as?|sats?)/i.test(text.slice(at + run.length));
    if (!sure && !money) return run;
    if (words.every((w) => w === 'a' || w === 'an')) return run;
    let total = 0;
    let part = 0;
    for (const w of words) {
      if (w === 'a' || w === 'an') part = part || 1;
      else if (w in UNITS) part += UNITS[w];
      else if (w in TENS) part += TENS[w];
      else if (w === 'hundred') part = (part || 1) * 100;
      else {
        total += (part || 1) * SCALES[w];
        part = 0;
      }
    }
    const value = total + part;
    return value > 0 ? String(value) : run;
  });
}

/**
 * "500 baisa" → "0.500 rials", "2 rials 500 baisa" → "2.500 rials". People in Oman say small
 * amounts in baisa, and taken for rials one would be a thousand times too much.
 */
const baisaAsRials = (text: string) =>
  text.replace(
    /(?:\b(\d[\d,]*)\s*(?:omr|(?:omani\s+)?riy?als?)\s*(?:,\s*|and\s+)?)?\b(\d[\d,]*(?:\.\d+)?)\s*(?:omani\s+)?bai[sz]as?\b/gi,
    (_, rials: string | undefined, baisa: string) => {
      const n = (said = '0') => Number(said.replace(/,/g, ''));
      return `${(n(rials) + n(baisa) / 1_000).toFixed(3)} rials`;
    }
  );

/**
 * "2,400", "₹2400", "2.5k", "1 lakh", "15000 sats": the amount in the words,
 * and the words without it. Of several numbers ("2 pizzas 800"), one said
 * with a currency or "k" wins, and otherwise the biggest.
 */
export function readAmount(said: string): { amount?: number; currency?: SaidCurrency; rest: string } {
  const text = baisaAsRials(digitsFor(said));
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
    .filter((n) => n && !SPEAKER.has(fold(n)) && !/^(?:split|divided?|shared?|equally|evenly)\b/i.test(n));
}

/** Where the people start in a new group's words: "with", "and add", "including", or a new sentence ("Trek. Add Dev"). */
const GROUP_PEOPLE =
  /(?:,\s*|\.\s*|\s+)(?:and\s+(?:also\s+)?)?(?:with|add(?:ing)?|including|include|invit(?:e|ing)|having|(?:(?:the|its|it[’']s)\s+)?(?:members?|people)\s+(?:are|is|will\s+be))\s+/i;

/**
 * A new group's name and people, as heard: "Goa trip with Priya and Aman",
 * "make a group called Manali with Riya", "call it Flatmates and add Riya",
 * or, as Siri wrote it down on a phone, "The group will called as 5 to 1 and
 * add Aman and Tanishq in it".
 */
export function readGroup(text: string): { name?: string; people: string[] } {
  let s = text.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  let people: string[] = [];
  const at = GROUP_PEOPLE.exec(s);
  if (at) {
    const list = s
      .slice(at.index + at[0].length)
      .replace(/\s+(?:(?:in|to|into)\s+(?:it|the\s+group|this\s+group|that\s+group)|as\s+(?:members|well)|too|please)\s*$/i, '');
    people = readNames(list);
    s = s.slice(0, at.index);
  }
  const name = s
    .replace(/^(?:(?:hey|okay|ok|please)\s+)+/i, '')
    .replace(/^(?:(?:make|create|start|set\s+up|open|add)\s+)?(?:(?:a|an|the|my|our|this)\s+)?(?:new\s+)?group\b\s*/i, '')
    .replace(
      /^(?:(?:it|this|that)(?:[’']?s)?\s+)?(?:(?:the\s+)?name\s+(?:is|will\s+be|should\s+be|would\s+be)\s+|(?:(?:will|should|would|shall|can|must|is\s+going\s+to)\s+(?:be\s+)?|(?:is|was)\s+)?(?:called|named|titled|call\s+it|name\s+it)\s+)(?:as\s+)?/i,
      ''
    )
    // "a group for the Manali trip": what it's for is its name.
    .replace(/^for\s+(?:(?:the|my|our|a|an)\s+)?/i, '')
    .replace(/^["“‘']+|["”’']+$/g, '')
    .replace(/\s+group$/i, '')
    .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')
    .trim();
  return { ...(name ? { name } : {}), people };
}

export interface SpendWords {
  /** As said, in whole rupees, dollars, rials or sats: 2400, 12.5. */
  amount?: number;
  currency?: SaidCurrency;
  description?: string;
  /** The names said, as said. Empty with `everyone`, or when nobody was named. */
  people: string[];
  everyone: boolean;
  /** With `everyone`: who's left out ("everyone except Aman"). */
  except?: string[];
  /** Who paid, when it wasn't the speaker. */
  payer?: string;
  /**
   * Money one side owes the other, not something shared: "Aman owes me 500"
   * is all on `them` (the `people`), "I owe Aman 300" all on `me` (Aman the
   * `payer`).
   */
  only?: 'them' | 'me';
  /** The group named ("in Goa trip"), one of `groupNames`. */
  group?: string;
}

/**
 * Reads a spend as heard. `groupNames` are the speaker's groups, so a group
 * named in it ("to Flat 4B") is picked out before anything else: its name
 * may hold a number, or a word like "with". An "&" in one is heard as "and".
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
    const said = escape(name).replace(/ & /g, ' (?:&|and) ');
    if (take(new RegExp(String.raw`\s(?:in|to|into|on|under)\s+(?:the\s+)?${said}(?:\s+group)?(?=[\s,.!?])`, 'i'))) {
      group = name;
      break;
    }
  }

  let payer: string | undefined;
  const paidBy = take(/\s(?:paid\s+by|paid\s+for\s+by)\s+([\p{L}][\p{L}'-]*(?:\s+[\p{L}][\p{L}'-]*)?)(?=\s+(?:for|with|between|among|amongst|split|on|in|to)\b|[\s,.!?]*$|,)/iu);
  if (paidBy) payer = SPEAKER.has(fold(paidBy[1])) ? undefined : paidBy[1];
  else {
    const said = take(/^\s+([\p{L}][\p{L}'-]*)\s+(?:paid|spent|put in)\s/iu);
    if (said && !SPEAKER.has(fold(said[1]))) payer = said[1];
    else if (said) s = ` ${s}`; // "I paid": the speaker, nothing to keep
  }

  const read = readAmount(s);
  let amount = read.amount;
  const currency = read.currency;
  s = read.rest;

  let everyone = false;
  let people: string[] = [];
  let except: string[] = [];

  // A debt said outright: who owes whom, with the amount already taken out of the words.
  let only: 'them' | 'me' | undefined;
  const WORD = String.raw`(?!(?:for|on|in|to|from|each|a|an|the|owes?|still|has|have|needs?|should|will|money|cash|me|us|back)\b)[\p{L}][\p{L}'’-]*`;
  const NAMES = String.raw`(${WORD}(?:(?:\s*,\s*|\s+and\s+|\s+)${WORD}){0,5})`;
  const theyOwe =
    take(new RegExp(String.raw`^\s*${NAMES}\s+(?:still\s+)?(?:owes?|(?:has|have|needs?)\s+to\s+(?:pay|give)|should\s+(?:pay|give))\s+me\b`, 'iu')) ??
    take(new RegExp(String.raw`^\s*(?:(?:i|we)\s+)?(?:have\s+|just\s+)?(?:lent|lend|loaned|loan)\s+(?:money\s+)?(?:to\s+)?${NAMES}`, 'iu'));
  const iOwe = theyOwe
    ? null
    : (take(new RegExp(String.raw`^\s*i\s+(?:still\s+)?(?:owe|(?:have|need)\s+to\s+(?:pay|give))\s+(${WORD}(?:\s+${WORD})?)`, 'iu')) ??
      take(new RegExp(String.raw`^\s*(?:i\s+)?(?:have\s+|just\s+)?(?:borrowed|took)\s+(?:money\s+|a\s+loan\s+)?from\s+(${WORD}(?:\s+${WORD})?)`, 'iu')) ??
      // "We owe Aman 2000 for the villa": Aman paid, and it's shared as any spend is.
      take(new RegExp(String.raw`^\s*we\s+(?:still\s+)?owe\s+(${WORD}(?:\s+${WORD})?)`, 'iu')));
  if (theyOwe) {
    people = readNames(theyOwe[1]);
    if (people.length) only = 'them';
    // "Aman and Priya owe me 500 each".
    if (amount !== undefined && people.length > 1 && take(/\s(?:each|apiece|per head|per person)(?=[\s,.!?])/i)) amount *= people.length;
  } else if (iOwe && !SPEAKER.has(fold(iOwe[1]))) {
    payer = iOwe[1];
    if (/^\s*i\b/i.test(iOwe[0]) || /borrowed|took/i.test(iOwe[0])) only = 'me';
  }
  const STOP = String.raw`(?=\s+(?:for|on|paid|to|in)\s|[,\s]+(?:and\s+)?(?:split|divided?|shared?|equally|evenly)\b|[.!?]|\s*$)`;
  const SPLIT_WITH = String.raw`(?:and\s+)?(?:split\s+(?:it\s+|this\s+|that\s+)?(?:equally\s+|evenly\s+)?)?(?:with|between|among|amongst|for|across)\s+`;
  const allBut =
    take(new RegExp(String.raw`\s(?:${SPLIT_WITH})?(?:${EVERYONE})\s+(?:except|but|but not|apart from|other than|excluding|minus|without|besides)\s+(.+?)${STOP}`, 'i')) ??
    // "Pizza 800, except Om": everyone is meant, without being said.
    take(new RegExp(String.raw`[,\s](?:except|excluding|apart from|other than|leaving out|not including)\s+(.+?)${STOP}`, 'i'));
  // "Aman and I had lunch": who it was with, said first.
  const together = only ? null : take(new RegExp(String.raw`^\s*(?:(?:me|i)\s+and\s+(${WORD}(?:(?:\s*,\s*|\s+and\s+)${WORD})*)|(${WORD}(?:(?:\s*,\s*|\s+and\s+)${WORD})*)\s+and\s+(?:i|me))(?=\s)`, 'iu'));
  if (only) {
    // Nobody to split with: it's all one side's.
  } else if (together) {
    people = readNames(together[1] ?? together[2]);
  } else if (allBut) {
    everyone = true;
    except = readNames(allBut[1]);
  } else if (take(new RegExp(String.raw`\s(?:and\s+)?(?:split\s+(?:it\s+|this\s+|that\s+)?(?:equally\s+|evenly\s+)?)?(?:with|between|among|amongst|for|across)\s+(?:${EVERYONE})(?=[\s,.!?])`, 'i'))) {
    everyone = true;
  } else {
    const named = take(
      /\s(?:and\s+)?(?:split\s+(?:it\s+|this\s+|that\s+)?(?:equally\s+|evenly\s+)?)?(?:with|between|among|amongst)\s+(.+?)(?=\s+(?:for|on|paid|to|in)\s|[,\s]+(?:and\s+)?(?:split|divided?|shared?|equally|evenly)\b|[.!?]|\s*$)/i
    );
    if (named) people = readNames(named[1]);
  }
  if (!only && !everyone && take(new RegExp(String.raw`\s(?:${EVERYONE.replace('|all|', '|')})(?=[\s,.!?])`, 'i'))) everyone = true;

  const description = s
    // "add an expense of", "new bill", "log": the words for adding one, which aren't what it was for.
    .replace(
      /^\s*(?:hey\s+)?(?:please\s+)?(?:(?:add|log|record|put(?:\s+in)?|note|enter|create|make|split)\b\s*)?(?:(?:(?:a|an|the|my|one|another|this|that)\s+)?(?:new\s+)?(?:spends?|expenses?|bill|cost|payment|split)\b)?\s*/i,
      ' '
    )
    .replace(/\b(?:i|we)\s+(?:spent|paid)\b/gi, ' ')
    .replace(/^\s*(?:(?:i|we)\s+)?(?:just\s+)?(?:bought|got|had|ordered|purchased|went\s+(?:out\s+)?(?:for|to)|paid\s+for|pay\s+for|paying\s+for|paid|pay)\s+/i, ' ')
    .replace(/\b(?:spent|split(?:\s+it)?(?:\s+equally|\s+evenly)?|(?:divided?|shared?)(?:\s+it)?\s+(?:equally|evenly)|equally|evenly)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:!?-]*(?:(?:of|for|on|towards|toward)\s+)+/i, '')
    .replace(/\s+(?:of|for|on|to|and|with)\s*[,.!?]*\s*$/i, '')
    .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')
    .replace(/^(?:a|an|the)\s+(?=\S)/i, '')
    .trim();

  // A debt with nothing said of what it was for is named for what it is.
  const what = description ? description.charAt(0).toUpperCase() + description.slice(1) : only ? 'Loan' : undefined;

  return {
    ...(amount !== undefined ? { amount } : {}),
    ...(currency ? { currency } : {}),
    ...(what ? { description: what } : {}),
    people,
    everyone,
    ...(except.length ? { except } : {}),
    ...(payer ? { payer } : {}),
    ...(only ? { only } : {}),
    ...(group ? { group } : {}),
  };
}

/**
 * Names that dictation ran together, with no commas between them.
 *
 * "Aman Priya and Om" is heard as two names, "Aman Priya" and "Om": a name
 * of several words that nobody known has, each word of which is someone
 * known, is those people.
 *
 * And "Rohan Sneha and Kabir" is a list said aloud, three people: when the
 * last name is one word, the ones before it are taken a word at a time, but
 * for a whole name someone known has. A name on its own ("Aman Verma"), and
 * a list of nothing but whole names ("Rohan Mehta and Kabir Singh"), are
 * left as said: they may be new people's whole names.
 */
export function unjoin(names: string[], known: string[]): string[] {
  const whole = new Set(known.map(fold));
  const words = new Set(known.flatMap((k) => fold(k).split(' ')));
  const aloud = names.length >= 2 && names[names.length - 1].trim().split(/\s+/).length === 1;
  const out = names.flatMap((name) => {
    const parts = name.trim().split(/\s+/);
    if (parts.length < 2 || whole.has(fold(name))) return [name];
    if (parts.every((w) => words.has(fold(w)))) return parts;
    if (!aloud) return [name];
    // A word at a time, keeping together the words that are someone known's whole name.
    const split: string[] = [];
    for (let i = 0; i < parts.length; ) {
      let k = Math.min(3, parts.length - i);
      while (k > 1 && !whole.has(fold(parts.slice(i, i + k).join(' ')))) k--;
      const one = parts.slice(i, i + k).join(' ');
      split.push(k === 1 && /^\p{Ll}/u.test(one) ? one.charAt(0).toUpperCase() + one.slice(1) : one);
      i += k;
    }
    return split;
  });
  return out.filter((n) => !SPEAKER.has(fold(n)));
}

// ─── Finding people ───────────────────────────────────────────────────────

/** How far apart two words are: letters changed, added or dropped. For a name Siri heard a letter off ("Amman"). */
export function distance(a: string, b: string): number {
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
export const orList = (names: string[]) =>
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

/**
 * The default group first, then as GET /groups lists them: newest first.
 * What they share with one person (Group.pair) is among them, unless they've
 * put it out of their sight.
 */
export function groupsOf(repo: Repo, userId: string): Group[] {
  const { hidden } = repo.friendPrefs(userId);
  const all = repo.groupsForUser(userId).filter((g) => !hidden.includes(g.id));
  const d = repo.defaultGroupOf(userId);
  return d ? [...all.filter((g) => g.id === d), ...all.filter((g) => g.id !== d)] : all;
}

/** Only what the speaker would call a group: what they can name, choose as their default, or add someone to. */
export const withoutPairs = (groups: Group[]) => groups.filter((g) => !g.pair);

/** Who the speaker shares it with, for what's between two people (Group.pair). */
const otherIn = (repo: Repo, g: Group, userId: string) => repo.members(g.id).find((m) => !isHeldBy(m, userId))!.displayName;

/** The same, told from another of the speaker's friends who goes by that name, by a group that one isn't in. */
function whoIn(repo: Repo, g: Group, userId: string): string {
  const name = otherIn(repo, g, userId);
  const { groups, friends } = friendsOf(repo, userId);
  const friend = friends.find((ms) => ms.some((m) => m.groupId === g.id))!;
  const alike = friends.filter((f) => f !== friend && sameName(friendName(f), name)).flat();
  if (alike.length === 0) return name;
  const from = groups.find(({ group: x }) => !x.pair && friend.some((m) => m.groupId === x.id) && !alike.some((m) => m.groupId === x.id));
  return from ? `${name} from ${from.group.name}` : name;
}

/** Where a debt or a payment is, at a sentence's end: " in Goa trip". */
export const inSaid = (g: Group) => (g.pair ? ' outside any group' : ` in ${g.name}`);

/**
 * One of several places something could go: as a choice to tap, and as it's said in a question. No two can be called
 * the same, since an iPhone finds the one that was tapped by its name (choose, SattleIntents.swift).
 */
function choiceOf(repo: Repo, g: Group, userId: string, among: Group[], adds: string[] = []): GroupChoice & { said: string } {
  if (!g.pair) return { id: g.id, name: g.name, adds, said: g.name };
  const who = whoIn(repo, g, userId);
  // Two people keep each currency they share apart, so with two of those it takes saying which.
  const kept = among.some((x) => x.pair && x.currency !== g.currency && whoIn(repo, x, userId) === who) ? `, in ${currencyWord(g.currency)}` : '';
  return { id: g.id, name: `Just you and ${who}${kept}`, adds, pair: true, said: `just between you and ${who}${kept}` };
}

/**
 * These, with what the speaker shares with one friend alone in one currency there once. There can be two of those,
 * when each of the two started one (README), and a spend goes in the one their page would put it in (pairFor).
 */
function oncePerFriend(repo: Repo, userId: string, places: Group[]): Group[] {
  if (places.filter((g) => g.pair).length < 2) return places;
  const { groups, friends } = friendsOf(repo, userId);
  const groupOf = new Map(groups.map(({ group }) => [group.id, group]));
  const accountOf = accountOn(groups, userId);
  return places.filter((g) => {
    if (!g.pair) return true;
    // Without what isn't among these: the user can have hidden it.
    const friend = friends
      .find((ms) => ms.some((m) => m.groupId === g.id))!
      .filter((m) => !groupOf.get(m.groupId)!.pair || places.some((x) => x.id === m.groupId));
    return pairFor(friend, friendName(friend), g.currency, (id) => groupOf.get(id), accountOf).there!.groupId === g.id;
  });
}

const groupNamed = (groups: Group[], name: string | undefined) =>
  name ? groups.find((g) => fold(g.name) === fold(name)) : undefined;

/** The group asked for by id, as one of the speaker's. */
export function chosenGroup(groups: Group[], id: string): Group {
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
  /** In whole rupees, dollars, rials or sats, as said; over what `text` says. */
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

/** What a typed amount is in a group's minor units: paise, cents and baisa, or sats as they are. */
const toMinor = (amount: number, currency: string) => Math.round(amount * minorPerTyped(currency));

/**
 * "Split between you, Priya and Aman", or "between all 5 of you", and what
 * each pays when it comes out even. In a `pair` the two of them have been
 * named already.
 */
function splitSaid(expense: Expense, members: Member[], me: Member, { currency, pair }: Group, everyone: boolean): string {
  const ids = expense.parts.map((p) => p.memberId);
  const names = ids.map((id) => (id === me.id ? 'you' : members.find((m) => m.id === id)!.displayName));
  const each = expense.parts.every((p) => p.amount === expense.parts[0].amount)
    ? `, ${formatAmount(expense.parts[0].amount, currency)} each`
    : '';
  if (ids.length === 1) return names[0] === 'you' ? ', all yours' : `, all on ${names[0]}`;
  if (pair) return each;
  if (everyone && ids.length > 3) return `, split between all ${ids.length} of you${each}`;
  const ordered = names.includes('you') ? ['you', ...names.filter((n) => n !== 'you')] : names;
  return `, split between ${andList(ordered)}${each}`;
}

/**
 * "Dinner 500 Aman": someone the speaker shares a group with, named last
 * with no "with" before them, is who it's split with and not part of what it
 * was for. Not after "for" or "to": "a gift for Aman" is the gift.
 */
export function namesAtEnd(description: string, known: string[]): { description: string; people: string[] } {
  const names = new Set(known.flatMap((k) => [fold(k), fold(k).split(' ')[0]]));
  const words = description.split(/\s+/).filter(Boolean);
  const people: string[] = [];
  while (words.length) {
    const last = words[words.length - 1];
    if (names.has(fold(last))) people.unshift(words.pop()!);
    else if (people.length && /^(?:and|&)$/i.test(last)) words.pop();
    else break;
  }
  if (people.length === 0 || /^(?:for|to|from|of|by|at|on|in)$/i.test(words[words.length - 1] ?? '')) return { description, people: [] };
  const rest = words.join(' ').replace(/[\s,]+$/, '');
  return { description: rest, people };
}

export function addSpend(ctx: Pick<Ctx, 'db' | 'repo' | 'wallets'>, userId: string, ask: SpendAsk): AssistantAnswer {
  const { db, repo } = ctx;
  const groups = groupsOf(repo, userId);
  const real = withoutPairs(groups);
  // What's between two people too: an app from before it shows that as a group, "Om & Aman", and it can be said by that.
  const heard = readSpend(ask.text ?? '', groups.map((g) => g.name));
  const amount = ask.amount ?? heard.amount;
  const known = groups.flatMap((g) => repo.members(g.id).filter((m) => !isHeldBy(m, userId)).map((m) => m.displayName));
  // Nobody named with a "with": perhaps named last, as in "dinner 500 Aman".
  const loose =
    !ask.description?.trim() && !ask.people?.length && heard.description && heard.people.length === 0 && !heard.everyone && !heard.only && !heard.payer
      ? namesAtEnd(heard.description, known)
      : undefined;
  const description = ask.description?.trim() || (loose?.people.length ? loose.description || undefined : heard.description);
  const people = unjoin(ask.people?.length ? ask.people.flatMap(readNames) : loose?.people.length ? loose.people : heard.people, known);
  const everyone = ask.everyone ?? (heard.everyone && people.length === 0);
  const except = everyone ? unjoin(heard.except ?? [], known) : [];

  if (!amount || !(amount > 0)) return { kind: 'ask', field: 'amount', say: 'How much was it?' };
  if (!description) return { kind: 'ask', field: 'description', say: 'What was it for?' };

  // Whoever paid has to be in a group already: said before asking which group, not after.
  if (heard.payer && groups.length > 0) {
    const anywhere = groups.some((g) => membersNamed(heard.payer!, repo.members(g.id).filter((m) => !isHeldBy(m, userId))).length > 0);
    if (!anywhere) {
      return {
        kind: 'unclear',
        say: `I couldn’t find ${heard.payer} in any of your groups.${real[0] ? ` Say “add ${heard.payer} to ${real[0].name}” first, then the spend.` : ' Add the spend in Sattle.'}`,
      };
    }
  }

  // Which group.
  let fit: Fit | undefined;
  let making: string | undefined;
  if (ask.newGroup) {
    if (people.length === 0) return { kind: 'unclear', say: 'Say who the new group is with, and I’ll make it.' };
    making = groupNameFor(people);
  } else if (ask.groupId) {
    fit = fitOf(repo, chosenGroup(groups, ask.groupId), userId, people);
  } else if (heard.group) {
    fit = fitOf(repo, (groupNamed(real, heard.group) ?? groupNamed(groups, heard.group))!, userId, people);
  } else if (people.length) {
    const fits = groups.map((g) => fitOf(repo, g, userId, people));
    const all = fits.filter((f) => f.missing.length === 0 && f.unsure.length === 0);
    // What two people share is kept apart for each currency, so one that was said leaves only that.
    const said = all.filter((f) => f.group.pair && f.group.currency === heard.currency);
    const fitting = said.length ? all.filter((f) => !f.group.pair || said.includes(f)) : all;
    const once = oncePerFriend(repo, userId, fitting.map((f) => f.group));
    const whole = fitting.filter((f) => once.includes(f.group));
    const anyUnsure = fits.filter((f) => f.missing.length === 0 && f.unsure.length > 0);
    const defaultId = repo.defaultGroupOf(userId);
    if (whole.length === 1) fit = whole[0];
    else if (whole.length > 1) {
      fit = whole.find((f) => f.group.id === defaultId);
      if (!fit) return whichPlace(repo, userId, whole.map((f) => f.group), people);
    } else if (anyUnsure.length === 1) fit = anyUnsure[0];
    else {
      if (real.length === 0) making = groupNameFor(people);
      else {
        const newGroup = groupNameFor(people);
        const someIn = fits.some((f) => f.missing.length < people.length);
        const isnt = people.length === 1 ? 'isn’t' : someIn ? 'aren’t together' : 'aren’t';
        return {
          kind: 'choose_group',
          reason: 'none',
          options: fits.filter((f) => !f.group.pair).map((f) => ({ id: f.group.id, name: f.group.name, adds: f.missing })),
          newGroup,
          say: `${andList(people)} ${isnt} in any of your groups. Which group should I add ${people.length === 1 ? people[0] : 'them'} to, or should I make a new group?`,
        };
      }
    }
  } else {
    const defaultId = repo.defaultGroupOf(userId);
    // Nobody to split with was named. Whoever paid, or is left out, says which group as well as they would.
    const pointers = [...(heard.payer ? [heard.payer] : []), ...except];
    // "Everyone" is a group's: what's between two people isn't split that way.
    const pointed = pointers.length
      ? oncePerFriend(repo, userId, (except.length ? real : groups).filter((x) => {
          const others = repo.members(x.id).filter((m) => !isHeldBy(m, userId));
          return pointers.every((n) => membersNamed(n, others).length > 0);
        }))
      : [];
    const among = pointed.length ? pointed : real;
    const g = among.find((x) => x.id === defaultId) ?? (among.length === 1 ? among[0] : undefined);
    if (!g) {
      if (among.length === 0) {
        return { kind: 'unclear', say: 'You’re not in a group yet. Say who it’s split with, and I’ll make one.' };
      }
      if (pointed.length) return whichPlace(repo, userId, among, pointers);
      return {
        kind: 'choose_group',
        reason: 'no_default',
        options: among.map((x) => ({ id: x.id, name: x.name, adds: [] })),
        say: `Which group: ${orList(among.map((x) => x.name))}? You can pick a default group in Sattle, so I don’t have to ask.`,
      };
    }
    fit = fitOf(repo, g, userId, []);
  }

  // Nobody else can be in what's between two people (Group.pair). Only a client that sends its id gets here with a third.
  if (fit?.group.pair) {
    const [other] = fit.others;
    const third = [...fit.missing, ...[...(heard.payer ? [heard.payer] : []), ...except].filter((n) => membersNamed(n, [other]).length === 0)];
    if (third.length) {
      return { kind: 'unclear', say: `That’s just between you and ${other.displayName}, so ${andList(third)} can’t be in it. Name a group for it.` };
    }
  }

  if (fit?.unsure.length) {
    const u = fit.unsure[0];
    return {
      kind: 'unclear',
      say: `${fit.group.name} has ${andList(u.members.map((m) => m.displayName))}. Say which ${u.name} by their whole name.`,
    };
  }

  // "Everyone except Aman": who's left out, by the name they have in the group.
  const out: Member[] = [];
  for (const name of fit ? except : []) {
    const ms = membersNamed(name, fit!.others);
    if (ms.length !== 1) {
      return {
        kind: 'unclear',
        say: ms.length
          ? `${fit!.group.name} has ${andList(ms.map((m) => m.displayName))}. Say which ${name} by their whole name.`
          : `${name} isn’t in ${fit!.group.name}, so there’s nobody to leave out.`,
      };
    }
    out.push(ms[0]);
  }

  const currency = fit?.group.currency ?? ask.currency ?? mostUsedCurrency(groups);
  if (heard.currency && heard.currency !== currency && !ask.amount) {
    const where = !fit ? 'That group' : fit.group.pair ? `What’s between you and ${fit.others[0].displayName}` : fit.group.name;
    return { kind: 'unclear', say: `${where} is kept in ${currencyWord(currency)}. Say the amount in ${currencyWord(currency)}.` };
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
    const named = [...(fit ? fit.found.map((m) => m.displayName) : []), ...adding];
    const how =
      heard.only === 'them'
        ? named.length === 1
          ? `all on ${named[0]}`
          : `split between ${andList(named)}`
        : `split between ${andList(['you', ...named, ...payerToo])}`;
    const paidBy = payer ? `, paid by ${payer.displayName}` : '';
    return {
      kind: 'confirm',
      say: making
        ? `Make a new group, ${making}, and add ${money} for ${description}, ${how}?`
        : `Add ${andList(adding)} to ${fit!.group.name}, and ${money} for ${description}${paidBy}, ${how}?`,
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
      split = heard.only === 'them' ? members.filter((m) => m.id !== me.id) : members;
    } else {
      group = fit!.group;
      me = fit!.me;
      if (group.pair) letFriendIn(ctx, userId, group);
      const added = adding.map((displayName) => {
        const m = repo.appendMember({ id: newId('m'), groupId: group.id, displayName: displayName.slice(0, 40), status: 'ghost' });
        repo.noteGroupChange(group.id, me.id, { kind: 'member_added', name: m.displayName });
        return m;
      });
      group = repo.groupForUser(group.id, userId);
      const named = [...fit!.found, ...added];
      split =
        heard.only === 'them' && named.length
          ? named
          : heard.only === 'me'
            ? [me]
            : people.length === 0 || everyone
              ? repo.members(group.id).filter((m) => !out.some((o) => o.id === m.id))
              : [me, ...named];
      // Whoever paid shares it, unless they were left out by name, or it's a debt that's all the speaker's.
      if (!heard.only && payer && !split.some((m) => m.id === payer.id) && !out.some((o) => o.id === payer.id)) split.push(payer);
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
  const split = splitSaid(done.expense, members, done.me, done.group, (everyone || people.length === 0) && out.length === 0);
  const where = done.group.pair ? `, just between you and ${whoIn(repo, done.group, userId)}` : ` to ${done.group.name}`;
  const say = making
    ? `Made a new group, ${done.group.name}, and added ${money} for ${description}${paid}${split}.`
    : done.added.length
      ? `Added ${andList(done.added)} to ${done.group.name}, and ${money} for ${description}${paid}${split}.`
      : `Added ${money} for ${description}${where}${paid}${split}.`;
  return { kind: 'done', say, groupId: done.group.id, expenseId: done.expense.id };
}

/** As adding in the app does (POST /pairs): a friend who has joined since is let into what the two of them share. */
function letFriendIn(ctx: Pick<Ctx, 'repo' | 'wallets'>, userId: string, pair: Group) {
  const { groups, friends } = friendsOf(ctx.repo, userId);
  const friend = friends.find((ms) => ms.some((m) => m.groupId === pair.id))!;
  const groupOf = (id: string) => groups.find(({ group }) => group.id === id)!.group;
  const accountOf = accountOn(groups, userId);
  const { from } = pairFor(friend, friendName(friend), pair.currency, groupOf, accountOf);
  letIn(ctx, userId, friend, from, friend.find((m) => m.groupId === pair.id), groupOf, accountOf);
}

/**
 * Which of the places those named are in: "Priya is in Goa trip and Flat 4B.
 * Which group?", or "Is that in Goa trip or just between you and Priya?"
 */
function whichPlace(repo: Repo, userId: string, places: Group[], named: string[]): AssistantAnswer {
  const real = withoutPairs(places);
  const choices = [...real, ...places.filter((g) => g.pair)].map((g) => choiceOf(repo, g, userId, places));
  return {
    kind: 'choose_group',
    reason: 'several',
    options: choices.map(({ said: _, ...choice }) => choice),
    say:
      real.length < places.length
        ? `Is that ${real.length ? 'in ' : ''}${orList(choices.map((x) => x.said))}?`
        : `${andList(named)} ${named.length === 1 ? 'is' : 'are'} in ${andList(places.map((g) => g.name))}. Which group?`,
  };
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
  const groups = groupsOf(repo, userId);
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
  const what = `${formatAmount(e.amount, g.currency)} for ${e.description}${g.pair ? ` with ${otherIn(repo, g, userId)}` : ` from ${g.name}`}`;
  if (!ask.confirmed || !ask.expenseId) {
    return { kind: 'confirm', say: `Remove ${what}?`, expenseId: e.id };
  }
  transaction(db, () => {
    checkExpenseOwner(repo, e, userId);
    repo.deleteExpense(e, repo.memberForUser(g.id, userId)!.id);
  });
  return { kind: 'done', say: `Removed ${what}.`, groupId: g.id, expenseId: e.id };
}

// ─── Balances ─────────────────────────────────────────────────────────────

export interface MyDebt {
  group: Group;
  debt: Debt;
  /** Who the other side is. */
  other: Member;
  /** True when they owe the speaker. */
  owedToMe: boolean;
}

export function myDebts(repo: Repo, userId: string, groups: Group[]): MyDebt[] {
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

export const sentenceOf = (d: MyDebt, where = true) => {
  const money = formatAmount(d.debt.amount, d.group.currency);
  const there = where ? inSaid(d.group) : '';
  return d.owedToMe ? `${d.other.displayName} owes you ${money}${there}` : `You owe ${d.other.displayName} ${money}${there}`;
};

/** Totals in each currency: "₹3,200", or "₹3,200 and 15,000 sats". */
export function totals(ds: MyDebt[]): string {
  const by = new Map<string, number>();
  for (const d of ds) by.set(d.group.currency, (by.get(d.group.currency) ?? 0) + d.debt.amount);
  return andList([...by].map(([c, n]) => formatAmount(n, c)));
}

/**
 * Where the speaker stands: overall, with one person (by name, across every
 * group they share), or in one group. Reading only.
 */
export function balance(
  repo: Repo,
  userId: string,
  ask: { with?: string; groupId?: string; /** Only what the speaker owes, or only what they're owed. */ side?: 'owe' | 'owed' }
): AssistantAnswer {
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
    if (!known) return { kind: 'unclear', say: `I couldn’t find ${name} ${g?.pair ? 'there' : `in ${g ? g.name : 'any of your groups'}`}.` };
    const ds = all.filter((d) => membersNamed(name, [d.other]).length > 0);
    if (ds.length === 0) return { kind: 'done', say: `You and ${name} are settled up${g ? inSaid(g) : ''}.`, ...where, youOwe: false };
    return { kind: 'done', say: `${ds.map((d) => sentenceOf(d)).join('. ')}.`, ...where, youOwe: ds.some((d) => !d.owedToMe) };
  }

  if (ask.side && all.length > 0) {
    const mine = all.filter((d) => d.owedToMe === (ask.side === 'owed'));
    const rest = all.filter((d) => d.owedToMe !== (ask.side === 'owed'));
    const there = g ? inSaid(g) : '';
    if (mine.length === 0) {
      const other = ask.side === 'owe' ? `You’re owed ${totals(rest)}` : `You owe ${totals(rest)}`;
      return { kind: 'done', say: `${ask.side === 'owe' ? 'You don’t owe anyone' : 'Nobody owes you anything'}${there}. ${other}.`, ...where };
    }
    const sum = `${ask.side === 'owe' ? 'You owe' : 'You’re owed'} ${totals(mine)}`;
    const top = biggest(mine, 4);
    const head = mine.length > 1 ? `${sum} in all${there}. ` : '';
    return {
      kind: 'done',
      say: `${head}${top.map((d) => sentenceOf(d, !g || mine.length === 1)).join('. ')}.${andMore(mine, top, ' ')}`,
      head: mine.length > 1 ? head.trim() : `${sum}${there}.`,
      more: linesOf(mine, !g),
      ...where,
    };
  }

  if (all.length === 0) {
    if (!g) return { kind: 'done', say: 'You’re all settled up.' };
    return { kind: 'done', say: `You${g.pair ? ` and ${otherIn(repo, g, userId)} are` : '’re'} settled up${inSaid(g)}.`, groupId: g.id };
  }
  const owed = all.filter((d) => d.owedToMe);
  const owe = all.filter((d) => !d.owedToMe);
  const sum = [owed.length ? `you’re owed ${totals(owed)}` : '', owe.length ? `you owe ${totals(owe)}` : ''].filter(Boolean).join(', and ');
  if (g) {
    const here = g.pair ? `Between you and ${otherIn(repo, g, userId)}` : `In ${g.name}`;
    return {
      kind: 'done',
      say: `${here}: ${all.map((d) => sentenceOf(d, false)).join('. ')}.`,
      head: `${here}, ${sum}.`,
      more: linesOf(all, false),
      groupId: g.id,
    };
  }
  const head = `${sum.charAt(0).toUpperCase()}${sum.slice(1)}.`;
  const top = biggest(all, 3);
  return { kind: 'done', say: `${head} ${top.map((d) => sentenceOf(d)).join('. ')}.${andMore(all, top, ' ')}`, head, more: linesOf(all, true) };
}

const biggest = (ds: MyDebt[], count: number) => [...ds].sort((a, b) => b.debt.amount - a.debt.amount).slice(0, count);

const andMore = (all: MyDebt[], shown: MyDebt[], before = '') => (all.length > shown.length ? `${before}And ${all.length - shown.length} more in Sattle.` : '');

/** As many as are worth showing, a line each, the biggest first: shown, so there's room for more than is said. */
function linesOf(ds: MyDebt[], where: boolean): string[] {
  const top = biggest(ds, 8);
  const more = andMore(ds, top);
  return [...top.map((d) => sentenceOf(d, where)), ...(more ? [more.replace(/\.$/, '')] : [])];
}

// ─── Marking a debt paid ──────────────────────────────────────────────────

export interface SettleAsk {
  /** The words as heard: "Priya paid me 500", "I paid Aman", "settle up with Priya". */
  text?: string;
  /** Whom, over what `text` says. */
  person?: string;
  /** In whole rupees, dollars, rials or sats; all of it when not said. */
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
  // A name: a word or two, neither of them one of the words a payment is said with.
  const NOT = String.raw`(?!(?:paid|sent|gave|returned|repaid|transferred|settled|cleared|has|have|had|just|already|is|was|i|we|me|us|my|to|from|with|for|in|on|the|a|an|and|then|all|everything|it|that|money|cash|back|off|as|up)\b)`;
  const NAME = String.raw`((?<![\p{L}'-])${NOT}[\p{L}][\p{L}'-]*(?:\s+${NOT}[\p{L}][\p{L}'-]*)?)`;
  const AUX = String.raw`(?:\s+(?:has|have|had|just|already))*`;
  const first = (res: string[]): string | undefined => {
    for (const r of res) {
      const m = new RegExp(r, 'iu').exec(s);
      if (m && !SPEAKER.has(fold(m[1]))) return m[1];
    }
    return undefined;
  };
  const iPaid = first([
    String.raw`\b(?:i|we)(?:['’]?ve)?${AUX}\s+(?:paid\s+back|paid|sent|gave|returned|repaid|transferred)\s+(?:back\s+)?(?:(?:it|money|cash|everything|all)\s+)?(?:to\s+)?${NAME}`,
    String.raw`^(?:paid\s+back|paid|sent|gave|repaid|returned)\s+(?:back\s+)?(?:to\s+)?${NAME}`,
  ]);
  if (iPaid) return { person: iPaid, direction: 'i_paid', ...some };
  const theyPaid = first([
    String.raw`${NAME}${AUX}\s+(?:paid\s+back|paid|sent|gave|returned|repaid|transferred)\s+(?:(?:it|money|cash|the\s+money|everything)\s+)?(?:back\s+)?(?:to\s+)?(?:me|us)\b`,
    String.raw`(?:got|received|took|collected)\s+(?:(?:it|money|cash|payment|the\s+money|everything)\s+)?(?:back\s+)?from\s+${NAME}`,
    String.raw`^${NAME}${AUX}\s+(?:paid|settled|paid up|cleared)\b`,
  ]);
  if (theyPaid) return { person: theyPaid, direction: 'they_paid', ...some };
  // Either way: "settle up with Priya", "I settled with Om", "clear my dues with Aman", "mark Aman as paid".
  const either = first([
    String.raw`(?:settled?|squared?|clear(?:ed)?|mark(?:ed)?)(?:\s+up)?(?:\s+(?:my|the|our|all))*(?:\s+(?:dues|debts?|balance|accounts?|everything|it))?\s+(?:with\s+)?${NAME}`,
  ]);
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
    return { kind: 'done', say: `${which}${ask.groupId ? inSaid(inGroups[0]) : ''}.` };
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
      const places = ds.map((x) => x.group);
      return {
        kind: 'choose_group',
        reason: 'several',
        options: ds.map((x) => {
          const { said: _, ...choice } = choiceOf(repo, x.group, userId, places);
          // One friend's two in one currency: by what's owed in each, as it was just said.
          const twin = ds.some((y) => y !== x && x.group.pair && choiceOf(repo, y.group, userId, places).name === choice.name);
          return twin ? { ...choice, name: `${choice.name}: ${x.owedToMe ? 'owes you' : 'you owe'} ${formatAmount(x.debt.amount, x.group.currency)}` } : choice;
        }),
        say: `${ds.map((x) => sentenceOf(x)).join('. ')}. ${places.some((g) => g.pair) ? 'Which one?' : 'Which group?'}`,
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
  const there = d.group.pair ? inSaid(d.group) : ' there';
  const after =
    left > 0
      ? d.owedToMe
        ? ` ${d.other.displayName} still owes you ${formatAmount(left, currency)}${there}.`
        : ` You still owe ${d.other.displayName} ${formatAmount(left, currency)}${there}.`
      : ` You’re settled up with ${d.other.displayName}${there}.`;
  const marking = settledByMarking(currency) ? '' : ' You can undo it in Sattle.';
  return {
    kind: 'done',
    say: `Marked${d.group.pair ? '' : ` in ${d.group.name}`}: ${whoPaid}.${after}${marking}`,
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
    const heard = readGroup(ask.text);
    name ||= heard.name;
    if (people.length === 0) people = heard.people;
  }
  if (!name) return { kind: 'ask', field: 'description', say: 'What should the group be called?' };
  const groups = repo.groupsForUser(userId);
  const currency = ask.currency ?? mostUsedCurrency(groups);
  const g = transaction(db, () => makeGroup(ctx, userId, name.slice(0, 80), currency, people));
  const with_ = people.length ? ` with ${andList(['you', ...people])}` : ', with only you in it for now';
  return { kind: 'done', say: `Made ${g.name}${with_}.`, groupId: g.id };
}

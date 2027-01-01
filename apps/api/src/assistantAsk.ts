/**
 * Anything said to Sattle through Siri, in the speaker's own words: one
 * conversation, whichever phrase started it.
 *
 * `ask` works out what is wanted (`route`) and either answers, does it, or
 * asks for what's missing. It keeps nothing between turns: a question goes
 * out with `carry`, the half-finished request, and the client hands it back
 * with the reply. So the client only has to say things, listen, and pass
 * both along, and what Siri can understand is decided, and tested, here: a
 * new way of asking is a change to this file, not a new build of the app.
 *
 * What makes it hold up:
 *   - Whichever door someone came in by (`hint`: the phrase was for a spend,
 *     a payment or a group), a clear request for something else is followed:
 *     "how much do I owe Priya" said at "What did you spend?" is answered.
 *   - A question is answered or asked again, never saved as a spend; and
 *     "change the dinner to 600" is sent to the app, never saved as one.
 *     Nor is what didn't happen: "I can't pay Aman 500".
 *   - What can't be followed is never the end: it says what it can do and
 *     asks again, twice, and then opens the app.
 *   - Whatever makes a group, adds someone to one or removes a spend is said
 *     back and checked first (`confirm`): names are what Siri mishears most.
 *   - A reply of "cancel" or "never mind" ends it, with nothing changed.
 *
 * The older routes (/assistant/spend and the rest) stay as they were, for
 * the intents that pass a person or a group they already picked, and for
 * builds already out.
 */

import { z } from 'zod';

import { isHeldBy, SattleError, type Group, type Member } from '@sattle/core';

import {
  addSpend,
  andList,
  balance,
  chosenGroup,
  digitsFor,
  distance,
  escape,
  fold,
  groupsOf,
  membersNamed,
  namesAtEnd,
  readAmount,
  readGroup,
  readNames,
  readSettle,
  readSpend,
  settle,
  startGroup,
  undoLastSpend,
  unjoin,
  withoutPairs,
  type AssistantAnswer,
} from './assistant';
import {
  biggestSaid,
  currencySaid,
  debtsSaid,
  defaultSaid,
  findSpendSaid,
  groupsSaid,
  membersSaid,
  paidSaid,
  paymentsSaid,
  periodIn,
  recentSaid,
  spendsFor,
  spentSaid,
  withoutPeriod,
  zoneOr,
  type Asking,
  type Period,
} from './assistantInfo';
import type { Ctx } from './context';
import { transaction } from './db';
import { checkNotPair } from './groupRules';
import { newId } from './repo';

// ─── What comes in, and what goes back ────────────────────────────────────

/** A question that needs no words: picked by a phrase ("My groups in Sattle"), or in the Shortcuts app. */
export const TOPICS = [
  'balance',
  'owe',
  'owed',
  'groups',
  'last_spend',
  'recent_spends',
  'spent_today',
  'spent_this_week',
  'spent_this_month',
  'spent_last_month',
  'payments',
  'default_group',
  'set_default_group',
  'undo_last_spend',
  'help',
] as const;
export type Topic = (typeof TOPICS)[number];

/** Which phrase started it: what's said next is most likely that. */
export type Hint = 'spend' | 'settle' | 'group' | 'member';

export interface AskRequest {
  /** What was said: the request, or the reply to the last question. */
  text?: string;
  hint?: Hint;
  topic?: Topic;
  /** `carry` from the last answer, as it came. */
  carry?: string;
  /** The reply to choose_group. */
  groupId?: string;
  newGroup?: boolean;
  /** Yes to a confirm. */
  confirmed?: boolean;
  /**
   * The reply to a question that `expects` an amount: whole rupees, dollars
   * or sats. On the first turn, with `description` and `person`, what a
   * shortcut was set up with: a spend's amount and what it was for, or whom a
   * payment is with and how much.
   */
  amount?: number;
  description?: string;
  person?: string;
  /** The phone's time zone ("Asia/Kolkata"), for "today" and "this month". */
  tz?: string;
  /** The client can open the app on a debt to pay, or on a group. */
  canOpen?: boolean;
}

/** An answer, with what to hand back when it asks something. */
export type Asked = AssistantAnswer & { carry?: string };

type Task = 'route' | 'spend' | 'settle' | 'group' | 'member' | 'undo' | 'default' | 'pay';

const Body = z.object({
  text: z.string().max(600).optional(),
  amount: z.number().positive().max(1e12).optional(),
  description: z.string().max(200).optional(),
  person: z.string().max(80).optional(),
  name: z.string().max(200).optional(),
  people: z.array(z.string().max(80)).max(50).optional(),
  groupId: z.string().max(80).optional(),
  newGroup: z.boolean().optional(),
  /** A new group with nobody else in it yet: said so, at "Who's in it?". */
  alone: z.boolean().optional(),
  confirmed: z.boolean().optional(),
  expenseId: z.string().max(80).optional(),
});

/** A request part-way through: what `carry` holds. It comes back from the client, so it's read as carefully as anything else from there. */
const Carry = z.object({
  task: z.enum(['route', 'spend', 'settle', 'group', 'member', 'undo', 'default', 'pay']),
  hint: z.enum(['spend', 'settle', 'group', 'member']).optional(),
  /** How many times it has had to ask again. */
  tries: z.number().int().min(0).max(9),
  /** The question that's out. */
  pending: z.enum(['ask', 'choose_group', 'confirm']),
  field: z.enum(['amount', 'description', 'person', 'request', 'name', 'people']).optional(),
  /** With choose_group: the choice that's only between two people, which has no name to say it by. */
  pair: z.string().max(80).optional(),
  body: Body,
});

interface State {
  task: Task;
  hint?: Hint;
  tries: number;
  body: z.infer<typeof Body>;
}

interface Known {
  /** The speaker's groups, without what they share with one person (Group.pair): that isn't one to them. */
  groups: Group[];
  /** Everyone else in those groups, and whoever they share something with outside them. */
  members: Member[];
}

interface Env extends Asking {
  ctx: Pick<Ctx, 'db' | 'repo' | 'wallets'>;
  canOpen: boolean;
  known: Known;
  /** What came with the first turn, beside the words: for the spend or payment the words turn out to be. */
  given: Pick<AskRequest, 'groupId' | 'amount' | 'description' | 'person'>;
}

/** After this many goes at being understood, it stops asking. */
const MAX_TRIES = 2;

const NOTHING: Asked = { kind: 'done', say: 'Okay, nothing changed.' };

const OPENERS: Record<Hint | 'any', string> = {
  spend: 'What did you spend, and who’s it split with?',
  settle: 'Who paid whom, and how much?',
  group: 'What’s the group called, and who’s in it?',
  member: 'Who should I add, and to which group?',
  any: 'Tell me a spend, a payment, or a question, like “who owes me”.',
};

const HELP =
  'I can add a spend, mark a payment, make a group or add someone to one, and tell you who owes what, what was spent, and who’s in a group. ' +
  'For example: “dinner 2400 with Priya”, “Priya paid me 500”, or “how much do I owe”. What would you like?';

const DIDNT =
  'I didn’t get that. Say a spend, like “dinner 2400 with Priya”, a payment, like “Priya paid me 500”, or a question, like “how much do I owe”.';

// ─── Reading what was said ────────────────────────────────────────────────

const POLITE =
  /^\s*(?:please|kindly|can you|could you|would you|will you|can i|could i|may i|i want to|i wanna|i want you to|i would like to|i[’']d like to|i need to|i need you to|i have to|i[’']d like you to|let me|let[’']?s|help me(?: to)?|go ahead and|just|so|um+|uh+|ok(?:ay)?|hey|hi|hello)\b[,\s]*/i;

/** What was said, without Siri's or the app's name, and without "can you" and "please" around it. */
export function clean(text: string): string {
  let s = text.replace(/\s+/g, ' ').trim();
  s = s.replace(/^(?:(?:hey|ok|okay|hi)\s+)?siri\b[,\s]*/i, '');
  s = s
    .replace(/\b(?:in|on|to|into|using|with|via|through|from|inside)\s+(?:the\s+|my\s+)?sattle(?:\s+app)?\b/gi, ' ')
    .replace(/\b(?:(?:hey|ask|tell|open)\s+)?sattle(?:\s+app)?\b[,:]?/gi, ' ');
  for (let i = 0; i < 4; i++) s = s.replace(POLITE, '');
  return s
    .replace(/[\s,]*\b(?:please|thanks|thank you)\b[\s.!]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const CANCEL =
  /^(?:cancel|cancel it|cancel that|never ?mind|nothing|stop|forget it|forget that|leave it|no thanks|no thank you|no|nope|exit|quit|not now|skip|none|nothing else|that s all|that s it|i m done|done)$/;

/** Said to end it kindly, with nothing asked. Read before `clean`, which takes "thanks" off a request's end. */
const THANKS =
  /^(?:(?:ok(?:ay)? |great |cool |nice |perfect )?(?:thanks|thank you|thankyou|thanks a lot|thank you so much|thank you very much)|bye|goodbye|good bye|see you)$/;

/** "Open Sattle", and nothing more. Read before `clean`, which takes the app's name out. */
const OPEN_APP = /^(?:open|launch|start|show|go to|take me to|bring up)(?: the| my)? sattle(?: app)?$/;

/** Asking what can be said: at the start of it, or all there is of it. Read with "it" for the app's name too ("what can Sattle do"). */
const HELP_ASKED =
  /^(?:help|help me|what(?: all| else| things| stuff)? (?:can|could|do|does) (?:you|u|i|it|we|this)(?: \w+){0,2} (?:do|say|ask|help with|help)|what (?:are|r) (?:you|u) able to do|what can be done|what do you do|what does it do|what (?:do|can|should) i (?:do|say|ask)|how (?:do|does) (?:this|it|you|that) work|what are (?:my|the) options|commands|options|what else(?: can you do)?)\b|^(?:what(?: s| is)?(?: it| this| that)?|whats(?: it| this)?|about(?: it)?|tell me about(?: it| this)?|tell me more|who are you|what are you|info|information|features|examples?|give me (?:an )?examples?|explain(?: it)?|it)$/;

/** "How do I add an expense": how it's done is what it can do, with examples. */
const HOW_TO = /^how (?:to|(?:do|can|should|would|could) (?:i|we|you|one))\b/;

/** How a question starts. One of these, with no amount in it, is answered or asked again: never saved as a spend. */
const QUESTION =
  /^(?:what|whats|who|whos|whom|whose|how|which|when|where|why|does|did|has|am|is|are|was|were|any|anything|anyone|anybody|list|show|tell|check|find|search|look up|see|view|give me|kitna|kitne|kisko|kisse|kaun|kya)\b|^(?:do|have|had|should|will|shall|must|can) (?:i|we|you|they|he|she|anyone|anybody|everyone|people)\b/;

/** How something to be done starts: a sentence like that is never read as a question. */
const ACTING =
  /^(?:add|log|record|put|note|enter|split|new|create|make|start|mark|spent|bought|paid|(?:i|we)(?: just| have| ve)? (?:spent|bought|paid|got|received|gave|sent))\b/;

const UNDO =
  /^(?:undo|undo that|undo it|take that back|take it back|revert that)$|\b(?:undo|remove|delete|take back|scrap|cancel|revert|erase)\b.*\b(?:last|previous|latest|recent|that)\b.*\b(?:spend|expense|bill|split|one|entry|transaction|thing|it)\b|\b(?:undo|remove|delete|take back)\s+(?:my |the |that )?(?:last|previous|latest)\b/;

/** Changing or removing what's already there: done in the app, whatever else the sentence holds. */
const EDITING = /^(?:edit|change|update|fix|correct|modify|rename|delete|remove|leave|archive|kick)\b/;

/** Other things only the app does. Read only when no amount is said: "wallet 500" is a spend. */
const UNSUPPORTED =
  /\b(?:rename|delete|remove|leave|archive|exit)\b.*\bgroup\b|\bremind(?:er|ers)?\b|\b(?:export|download|report|pdf|statement)\b|\b(?:set|switch|convert)\b.*\bcurrency\b|\b(?:settings?|notifications?|profile|account|log ?out|sign ?out|language)\b|\b(?:upi id|lightning address|wallet|qr|invite link|join link|share (?:the |a )?link)\b/;

/** A door named with nothing behind it: "add an expense", "new split", "mark a payment". The noun says which. */
const DOOR =
  /^(?:(?:add|new|create|make|log|record|enter|start|do|note|put|mark)\s+)?(?:a |an |the |one |another |new |my )*(spend|expense|bill|split|payment|settlement|transaction|entry)s?$|^(split)(?: it| the bill| a bill| money| something)?$|^(settle)(?: up)?(?: (?:with )?(?:everyone|everybody|all|everything))?$|^(mark)(?: it)?(?: as)? (?:paid|settled)$/;

const SPEND_WORDS =
  /^(?:add|log|record|put|note|enter|split|spent|bought|new)\b|\b(?:i|we)\s+(?:spent|bought)\b|\bpaid for\b|\b(?:expense|spend|bill|split)\b/;

/** A spend being added, in so many words: "add an expense of 500". */
const ADDING = /^(?:add|log|record|put|note|enter|split|spent|bought|paid)\b|\b(?:i|we)\s+(?:spent|bought|paid)\b|\b(?:expense|spend|bill)\b/;

/** A said settlement that can't be a spend: it says who got the money. */
const SETTLE_SAID =
  /\b(?:paid|sent|gave|returned|repaid|transferred)\b(?:.*\bto)?\s+(?:me|us)\b|\b(?:i|we|ive|weve)\s+(?:have\s+|ve\s+|just\s+|already\s+)*(?:paid|sent|gave|returned|repaid|transferred)\b|\b(?:got|received)\b.*\bfrom\b|\b(?:settle|settled|square|squared|clear|cleared)\b|\bmark(?:ed)?\b.*\b(?:paid|settled|done)\b/;

/** Said of what didn't happen, or can't be done. "No" and "not now" on their own are read before this, as cancel. */
const NEGATED = /\b(?:not|never|\w+n t|cant|cannot|dont|didnt|wont|doesnt|couldnt|havent|hasnt|isnt|wasnt|unable)\b/;

/** "the last 3", "recent five": a number that counts spends, and isn't an amount. */
const COUNTED = /\b(?:last|latest|recent|previous|past|top)\s+(\d+|two|three|four|five|few|couple)\b/;

/** Words a group's first word can't be taken for: too common to mean the group. */
const GENERIC = new Set(['the', 'my', 'our', 'new', 'group', 'trip', 'flat', 'home', 'house', 'office', 'team', 'friends', 'family', 'room', 'all']);

/**
 * The speaker's group named in what was said, and the words without it. By
 * its whole name; then a letter or two off, as Siri may hear it; then by its
 * first word after "in" or "to" ("in Goa" for Goa trip), when that word is
 * no other group's and nobody's name.
 */
export function groupIn(folded: string, known: Known): { group: Group; rest: string; /** The words taken for its name. */ said: string } | undefined {
  const padded = ` ${folded} `;
  const groups = [...known.groups].sort((a, b) => fold(b.name).length - fold(a.name).length);
  for (const g of groups) {
    const n = fold(g.name);
    const at = n ? padded.indexOf(` ${n} `) : -1;
    if (at >= 0) return { group: g, rest: `${padded.slice(0, at)} ${padded.slice(at + n.length + 2)}`.replace(/\s+/g, ' ').trim(), said: n };
  }
  const words = folded.split(' ');
  const without = (i: number, k: number) => [...words.slice(0, i), ...words.slice(i + k)].join(' ');
  for (const g of groups) {
    const n = fold(g.name);
    const k = n.split(' ').length;
    if (n.length < 5) continue;
    for (let i = 0; i + k <= words.length; i++) {
      const w = words.slice(i, i + k).join(' ');
      if (Math.abs(w.length - n.length) <= 2 && distance(w, n) <= (n.length >= 9 ? 2 : 1)) return { group: g, rest: without(i, k), said: w };
    }
  }
  const people = new Set(known.members.flatMap((m) => fold(m.displayName).split(' ')));
  for (const g of groups) {
    const first = fold(g.name).split(' ')[0];
    if (first.length < 3 || GENERIC.has(first) || people.has(first)) continue;
    if (groups.filter((x) => fold(x.name).split(' ')[0] === first).length !== 1) continue;
    const i = words.indexOf(first);
    if (i < 0) continue;
    const before = words[i - 1] ?? '';
    const after = words[i + 1] ?? '';
    if (/^(?:in|to|of|for|into|on|at|from|open|show|inside)$/.test(before) || after === 'group') return { group: g, rest: without(i, 1), said: first };
  }
  return undefined;
}

/**
 * What was said without the group's name, as it was said, and the "in" or
 * "to" before it: what's left of a spend is what it was for and who with.
 * `led` is whether such a word did come before the name.
 */
function withoutGroup(s: string, said: string): { text: string; led: boolean } | undefined {
  const words = said.split(' ').map(escape).join(String.raw`[^\p{L}\p{N}]+`);
  const m = new RegExp(String.raw`(?:\b(in|to|into|on|under|at|inside|for|from|of)\s+)?(?:(?:the|my|our)\s+)?\b${words}\b(?:\s+group\b)?`, 'iu').exec(s);
  if (!m) return undefined;
  return { text: `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim(), led: Boolean(m[1]) };
}

/** Everyone the speaker shares a group with who is named in what was said: by their whole name, else their first. */
function peopleIn(folded: string, members: Member[]): string[] {
  const padded = ` ${folded} `;
  const names = [...new Set(members.map((m) => m.displayName))].sort((a, b) => b.length - a.length);
  const found: { at: number; name: string }[] = [];
  for (const n of names) {
    const whole = fold(n);
    const first = whole.split(' ')[0];
    const atWhole = whole ? padded.indexOf(` ${whole} `) : -1;
    const atFirst = first.length >= 2 ? padded.indexOf(` ${first} `) : -1;
    if (atWhole >= 0) found.push({ at: atWhole, name: n });
    else if (atFirst >= 0) found.push({ at: atFirst, name: n.trim().split(/\s+/)[0] });
  }
  // In the order said; two members of one first name are one name here.
  return [...new Set(found.sort((a, b) => a.at - b.at).map((x) => x.name))];
}

const personIn = (folded: string, members: Member[]): string | undefined => peopleIn(folded, members)[0];

/** Folded words as a name again: "rohan mehta" → "Rohan Mehta". */
const asName = (folded: string) => folded.replace(/(^|\s)(\p{L})/gu, (_, sp: string, c: string) => sp + c.toUpperCase());

const NOT_A_NAME = new Set(['i', 'me', 'my', 'we', 'us', 'you', 'sattle', 'siri', 'the', 'a', 'an', 'it', 'this', 'that', 'anyone', 'everyone', 'anybody', 'someone']);

/** A name nobody known has, picked out by where it stands and its capital letter: "owe Rohan", "with Rohan". */
function nameAfter(said: string): string | undefined {
  const re = /\b(?:owe|owes|owed|with|from|does|did|has|have|pay|paid|to|and)\s+(\p{Lu}[\p{L}'’-]+)/gu;
  for (const m of said.matchAll(re)) if (!NOT_A_NAME.has(fold(m[1]))) return m[1];
  return undefined;
}

/** A name given as a reply: "with Priya", "it was Priya" → "Priya". */
function personSaid(text: string): string | undefined {
  const s = text.replace(/^(?:it(?:[’']s| was| is)|that(?:[’']s| was| is)|with|to|from|by|for)\s+/i, '').replace(/[.!?]+$/, '');
  return readNames(s)[0];
}

const SMALL: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, few: 3, couple: 2 };

/** How many spends "the last three", "recent expenses" or "the last one" asks for. */
function countIn(folded: string, noun: string | undefined): number {
  const m = COUNTED.exec(folded);
  if (m) return SMALL[m[1]] ?? Math.max(1, Math.min(5, Number(m[1])));
  return noun && /(?:s|activity|activities|entries)$/.test(noun) ? 3 : 1;
}

const FILLER = new Set(['the', 'a', 'an', 'my', 'our', 'we', 'i', 'us', 'me', 'for', 'of', 'on', 'in', 'at', 'it', 'that', 'this', 'all', 'everything', 'anything', 'things', 'stuff', 'total', 'spend', 'spent', 'expense', 'expenses', 'bill', 'cost', 'so', 'far', 'altogether', 'overall', 'yet', 'already', 'ever', 'group']);

const wordsOf = (folded: string) => folded.split(' ').filter((w) => w && !FILLER.has(w));

// ─── Working out what's wanted ────────────────────────────────────────────

export type Route =
  | { to: 'empty' | 'cancel' | 'thanks' | 'help' | 'undo' | 'groups' | 'default_say' | 'default_clear' | 'open_app' }
  | { to: 'unknown'; /** A few words that aren't a request: perhaps what a spend was for, its amount still to come. */ words?: string }
  | { to: 'door'; hint: Hint }
  | { to: 'default_set'; group?: Group }
  | { to: 'group'; text: string }
  | { to: 'member'; people: string[]; group?: Group }
  | { to: 'unsupported'; group?: Group }
  | { to: 'open_group'; group: Group }
  | { to: 'pay'; person?: string }
  | { to: 'members'; group?: Group; person?: string }
  | { to: 'recent'; group?: Group; count: number }
  | { to: 'spent'; group?: Group; period?: Period; words?: string[] }
  | { to: 'biggest'; group?: Group; period?: Period }
  | { to: 'paid'; group?: Group; period?: Period; person?: string }
  | { to: 'find'; group?: Group; words: string[]; /** A guess at what's asked: followed only if there is such a spend. */ soft?: boolean; person?: string }
  | { to: 'currency'; group?: Group }
  | { to: 'payments'; person?: string }
  | { to: 'balance'; person?: string; /** The others named with them: "what do I owe Om and Aman". */ also?: string[]; group?: Group; side?: 'owe' | 'owed' }
  | { to: 'debts'; group?: Group; people: string[] }
  | { to: 'about'; group: Group }
  | { to: 'settle'; text: string; person?: string; group?: Group }
  | { to: 'spend'; text: string; /** The group named, when `text` is the words without it. */ group?: Group };

/** Words that make a sentence about who owes whom. */
const OWING =
  /\b(?:owe|owes|owed|owing|balance|balances|settled|square|dues?|pending|outstanding|debts?|borrowed|lent|remaining|summary|status|overview|recap|standing|hisaa?b|udhaa?r|baa?ki|(?:dena|dene|lena|lene) (?:hai|hain|h))\b|\bleft to (?:pay|settle|give|collect|get|receive)\b|\b(?:where|how) (?:do|am) i (?:stand|standing|at)\b/;

/** "Should I pay", "how much do I get back": owing, asked by what's to be paid or got. */
const PAYING =
  /\b(?:do|should|must|will|shall|would|can) (?:i|we)(?: still)?(?: have to| need to| got to)? (?:pay|get|receive|collect|give)\b|\b(?:i|we)(?: still)? (?:have to|need to|should|must|ll|will|am supposed to) (?:pay|get|receive|collect|give)\b|\b(?:pay|pays) (?:me|us)\b/;

const OWED_SIDE =
  /\b(?:owes? me|owe us|owed to me|am i owed|i m owed|i am owed|who owes|anyone owe|anybody owe|owing me|get back|to collect|to receive|(?:i|we)(?: will| should| ll| would)? (?:get|receive|collect)|(?:pay|pays) (?:me|us)|due to me|coming to me|i lent|(?:lena|lene) (?:hai|hain|h)|kisse)\b/;

const OWE_SIDE =
  /\b(?:i owe|do i owe|we owe|i still owe|my dues?|my debts?|(?:i|we)(?: still)?(?: have to| need to| should| must| will| ll| got to)? (?:pay|give)|to pay|i borrowed|(?:dena|dene) (?:hai|hain|h)|kisko)\b/;

/** The ways of asking after one spend, by what it was for: the words for it are what each one keeps. */
const FIND = [
  /^how much (?:was|is|were|did) (?:the |that |my |our |we |i )*(?:spend on |spent on )?(.+?)(?: cost(?: us| me)?)?$/,
  /^what did (?:the |that |my |our )?(.+?) cost(?: us| me)?$/,
  /^what (?:was|is) the (?:cost|price|amount|bill) (?:of|for) (?:the |that |my |our )?(.+)$/,
  /^who paid (?:the |that |my |our )?(.+)$/,
  /^when (?:was|did|were) (?:the |that |my |our |we |i )*(?:add |have |go for |buy |get )?(?:the |that )?(.+)$/,
  /^(?:did|have) (?:i|we) (?:add|added|log|logged|record|recorded|put in|enter|entered) (?:the |that |my |our )?(.+)$/,
  /^is (?:the |that |my |our )?(.+?) (?:added|there|logged|recorded)$/,
  /^(?:who|how) (?:was|is|did) (?:the |that |my |our )?(.+?) (?:get )?split\b.*$/,
  /^(?:find|search for|search|look up|show|tell me about|details (?:of|for|about)|info (?:on|about)|check) (?:me )?(?:the |that |my |our )?(.+)$/,
];

/**
 * A question about what's in Sattle, if that's what it is. `rest` is the
 * words without the group's name, `outside` what was said without it.
 * `asked` is whether it starts as a question does: the looser ways of asking
 * ("my balance", "recent expenses") count without that, but anything that
 * could as well be a spend ("Aman paid for the cab") counts only with it.
 */
function questionIn(outside: string, f: string, rest: string, g: Group | undefined, known: Known, asked: boolean): Route | undefined {
  const period = periodIn(f);
  const plain = withoutPeriod(rest);
  const people = peopleIn(rest, known.members);
  const person = people[0] ?? nameAfter(outside);
  const first = person ? fold(person).split(' ')[0] : undefined;
  const has = (re: RegExp) => re.test(f);
  const scope = { ...(g ? { group: g } : {}), ...(period ? { period } : {}) };
  const on = /\b(?:on|for|of)\s+(.+)$/.exec(plain);
  const spentOn = on ? wordsOf(on[1]) : [];
  const words = spentOn.length ? { words: spentOn } : {};
  const noun = /\b(spends?|expenses?|bills?|splits?|transactions?|activity|activities|entries|entry|purchases?|things?|items?)\b/.exec(rest)?.[1];

  if (asked) {
    // Who hasn't paid: what the speaker is still owed.
    if (
      has(/\bwho\b.*\b(?:hasn t|has not|haven t|have not|didn t|did not|yet to|(?:has|have|needs?|still has|still have) to|should|must|will)\s+(?:pay|paid|settle|settled)\b/) &&
      !has(/\b(?:pay|paid) for\b/) &&
      !has(/\bwho\b.*\b(?:i|we)\b.*\b(?:pay|paid|settle|settled)\b/)
    ) {
      return { to: 'balance', group: g, side: 'owed' };
    }
    if (has(/\b(?:has|have|did)\s+(?:everyone|everybody|all|they all)\b.*\b(?:pay|paid|settle|settled)\b/)) return { to: 'balance', group: g, side: 'owed' };

    // Paid *for* something: that spend, looked up; or everything someone paid for.
    const paidFor = /\b(?:pay|paid|pays|paying) for\s*(.*)$/.exec(plain);
    if (paidFor) {
      const what = wordsOf(paidFor[1]);
      if (what.length) return { to: 'find', group: g, words: what };
      if (person) return { to: 'paid', ...scope, person };
    }
    // Who paid for how much, everyone.
    if (
      has(/\bwho\b.*\b(?:paid|spent|pays|spends|put in|contributed)\b.*\b(?:most|more|highest|maximum|max|least|lowest)\b/) ||
      /^who (?:all )?(?:has |have )?(?:paid|spent)(?: (?:what|how much|so far|in all|in total))?$/.test(plain.replace(/\s(?:in|for|on)$/, ''))
    ) {
      return { to: 'paid', ...scope };
    }
    // How much one person paid: "how much did Aman pay", but not "…pay me", which is a payment.
    if (first && has(/\b(?:how much|what|total)\b/) && new RegExp(`\\b(?:did|has|have|does)\\s+${first}\\b.*\\b(?:pay|paid|spend|spent|put in|contributed?)\\b(?!\\s+(?:me|us|back|you)\\b)`).test(f)) {
      return { to: 'paid', ...scope, person };
    }
    // What the speaker paid, for spends: unless it says whom, which is a payment.
    if (has(/\bhow much\b.*\b(?:did|have) (?:i|we)\b.*\b(?:pay|paid|spend|spent)\b/) && !(first && new RegExp(`\\b(?:pay|paid)\\s+(?:to\\s+)?${first}\\b`).test(f))) {
      return { to: 'spent', ...scope, ...words };
    }
    // A payment between two people.
    if (
      has(/\b(?:did|has|have|had)\b.*\b(?:pay|paid|settle|settled|send|sent|return|returned|repay|repaid|give|gave|given)\b/) &&
      (person !== undefined || has(/\b(?:me|us|anyone|anybody|someone)\b/))
    ) {
      return { to: 'payments', person };
    }
  }
  if (
    !has(/\b(?:pending|outstanding|due|dues|left|remaining)\b/) &&
    (/^(?:(?:show|list|see|view|check|tell)\s+)?(?:me\s+)?(?:(?:my|the|all|recent|latest|last|previous)\s+)*(?:payments?|settlements?|payment history)(?:\s+(?:with|from|to|by)\s+.+)?$/.test(rest) ||
      (asked && has(/\b(?:payments?|settlements?)\b/)))
  ) {
    return { to: 'payments', person };
  }

  // Who's in a group, and whether someone is.
  const isIn = asked ? /^(?:is|are)\s+(.+?)\s+(?:in|part of|a part of|a member of|members of|there in|added (?:to|in))\b/.exec(rest) : null;
  if (isIn && !NOT_A_NAME.has(isIn[1]) && !OWING.test(isIn[1]) && !/^(?:everything|everyone|everybody|anything|all)\b/.test(isIn[1]) && (g !== undefined || has(/\bgroup\b/))) {
    return { to: 'members', group: g, person: people[0] ?? asName(isIn[1]) };
  }
  if (
    has(/\bwho(?: s| is| are| all)*\s+(?:(?:is|are|all|else|there)\s+)*(?:in|part of|inside)\b/) ||
    has(/\bhow many (?:people|members)\b/) ||
    (has(/\b(?:members?|people)\b/) && (g !== undefined || has(/\bgroup\b/)))
  ) {
    return { to: 'members', group: g };
  }
  if (!g && (has(/\bgroups\b/) || has(/\b(?:what|which|how many|list|show|my)\b.*\bgroups?\b/))) return { to: 'groups' };

  if (asked && has(/\bcurrency\b/)) return { to: 'currency', group: g };

  // Everyone's debts, not only the speaker's.
  if (
    has(/\bwho owes (?:who|whom|what)\b|\beveryone s? ?(?:balances?|debts?|dues)\b|\ball (?:the )?(?:balances|debts|dues)\b|\bgroup (?:balances?|debts?)\b/) ||
    (people.length >= 2 && has(/\bowes?\b/) && !has(/\b(?:i|me|my|we|us)\b/))
  ) {
    return { to: 'debts', group: g, people };
  }

  if (has(/\b(?:biggest|largest|highest|costliest|priciest|most expensive|top)\b/) && (noun !== undefined || asked)) return { to: 'biggest', ...scope };

  const spendWord = has(/\b(?:spent|spend|spends|spending|expenses?|bills?|total|paid|cost)\b/);
  if (period && (asked || spendWord) && !has(OWING)) return { to: 'spent', ...scope, ...words };

  if (
    (has(/\b(?:last|latest|recent|previous|newest|new)\b/) && noun !== undefined) ||
    has(/\bwhat did (?:i|we) (?:add|spend|buy|put in|log)\b.*\b(?:last|recently|just now)\b/) ||
    has(/^(?:recent|latest) activity\b/) ||
    /^(?:(?:my|our|the|all)\s+)*(?:expenses|spends|bills|transactions|activity|splits|entries)$/.test(rest.replace(/\s(?:in|for|of)$/, '')) ||
    has(/^(?:show|list|see|view|check)\b.*\b(?:expenses|spends|bills|transactions|activity|splits)\b/) ||
    (asked && has(/\b(?:what s|whats|what is|anything|any) new\b/))
  ) {
    return { to: 'recent', group: g, count: countIn(f, noun) };
  }
  if (
    has(/\b(?:how much|total|sum|altogether|overall|how many)\b.*\b(?:spent|spend|spends|spending|expenses?|bills)\b/) ||
    has(/\b(?:spent|spending|expenses?)\b.*\b(?:total|so far|altogether|in all)\b/) ||
    has(/\bwhat (?:did|have|has) (?:i|we|everyone|they|the group)(?: all)? (?:spend|spent|paid|pay)\b/) ||
    has(/\b(?:my|our) share\b/) ||
    (!has(OWING) && (has(/\btotal\b/) || (asked && has(/\b(?:spent|spending|expenses|spends)\b/))))
  ) {
    return { to: 'spent', ...scope, ...words };
  }
  // "How much on dinner": what was spent on it.
  if (asked && spentOn.length && /^how much (?:(?:was|is|were|did|have)\s+)?(?:(?:i|we|it)\s+)?(?:spent\s+|spend\s+)?(?:on|for)\b/.test(plain) && !has(OWING)) {
    return { to: 'spent', ...scope, ...words };
  }
  if (has(OWING) || (asked && has(PAYING))) {
    const side = has(OWED_SIDE) ? ('owed' as const) : has(OWE_SIDE) ? ('owe' as const) : undefined;
    return { to: 'balance', person, ...(people.length > 1 ? { also: people.slice(1, 4) } : {}), group: g, ...(side ? { side } : {}) };
  }
  if (asked) {
    for (const re of FIND) {
      const m = re.exec(plain);
      const what = m ? wordsOf(m[1]) : [];
      if (what.length) return { to: 'find', group: g, words: what };
    }
    // "What was the villa": perhaps a spend, when there's one of that name.
    const about = /^(?:what|how) (?:was|is|were|about) (?:the |that |my |our )?(.+)$/.exec(plain);
    const what = about ? wordsOf(about[1]) : [];
    if (what.length) return { to: 'find', group: g, words: what, soft: true, ...(people[0] ? { person: people[0] } : {}) };
  }
  return undefined;
}

/** What's bought, and nobody's name: it tells "add dinner to Goa trip", a spend, from "add tanish to Goa trip". */
const BOUGHT =
  /\b(?:dinner|lunch|breakfast|brunch|food|meals?|snacks?|drinks?|coffee|tea|chai|beer|pizza|cake|groceries|grocery|vegetables|veggies|milk|water|rent|cab|taxi|auto|rickshaw|petrol|fuel|diesel|gas|tickets?|movie|hotel|stay|flight|train|bus|metro|fare|toll|parking|shopping|bills?|electricity|wifi|internet|recharge|maid|cook|laundry|medicines?|gift|party|booking|tip|tax|expenses?|spends?|splits?|payments?)\b/;

/** Paid for by name, and written with a capital as a person's is: "add Uber to Goa trip" is a spend all the same. */
const BRANDS =
  /\b(?:uber|ola|rapido|swiggy|zomato|blinkit|zepto|instamart|bigbasket|dunzo|netflix|spotify|hotstar|amazon|flipkart|myntra|irctc|airbnb|makemytrip|oyo|dominos|mcdonalds|kfc|starbucks|airtel|jio)\b/;

/** The words around the names of who's added: "my friend Tanish as a new member". */
const ADDED_AS =
  /\b(?:as\s+)?(?:(?:an?|one|another|some|more)\s+)?(?:new\s+)?(?:members?|person|people|friends?|someone|somebody|guys)\b|\b(?:my|our|the|also|too|now|here|there)\b/gi;

/** Said where a name would be, and nobody's name: "add him", "add two people", "hmm, what". */
const NOBODY =
  /^(?:him|her|them|they|he|she|it|this|that|these|those|everyone|everybody|anyone|anybody|nobody|all|both|what|who|whom|why|how|when|where|which|hm+|um+|uh+|er+|yes|yeah|yep|no|ok|okay|sure|well|one|two|three|four|five|six|seven|eight|nine|ten|few|couple|some|more|others?|else|names?|i|dont|t|know|not|flatmates|roommates|housemates|colleagues|coworkers|classmates|teammates|batchmates|family|team|folks|buddies|mates|cousins|parents|siblings|neighbours|neighbors|kids|boys|girls)$/;

/** "I don't know", "not sure": no name in it, though "Don" alone is one. */
const DUNNO = /\b(?:don t|dont|do not)\b|^dunno\b|\bnot sure\b|\bno idea\b/;

/**
 * Who is added to a group, when that's what was said: "add Tanish to
 * United", "invite Dev", "put Riya and Kabir in Flat 4B", "add someone to a
 * group" (nobody yet: an empty list). `hit` is the group found in the words.
 * With `bare`, the words may be the names alone, as a reply to "Who should I
 * add?" is: "Tanish", "it's Tanish and Riya", "Tanish to United".
 *
 * Something bought is a spend still to get its amount, not a person ("add
 * dinner to Goa trip"). So is a name nobody known has, added to nowhere
 * ("add Uber"). A name written small is a name all the same when one of the
 * speaker's groups, or "a group", is where it goes.
 */
function addedIn(s: string, hit: ReturnType<typeof groupIn>, known: Known, bare = false): string[] | undefined {
  const cut = hit ? withoutGroup(s, hit.said) : undefined;
  let words = (cut ? cut.text : s).replace(/\bas\s+(?:an?\s+)?(?:new\s+)?members?\s+of\b/gi, ' to ').replace(/\s+/g, ' ').trim();
  const led = /^(add|invite|include|put|bring|get)\b\s*(.*)$/i.exec(words);
  if (!led && !bare) return undefined;
  const verb = led ? led[1].toLowerCase() : '';
  words = (led ? led[2] : words).replace(/^(?:it(?:[’']s| is)|with)\s+/i, '');
  // Where to, when it isn't a group found by name: "to a group", "in my group", or somewhere else altogether.
  const place = /(?:^|\s+)(?:to|in|into|on|of)\b\s*(.*)$/i.exec(words);
  const where = place ? fold(place[1]).replace(/\b(?:a|an|the|my|our|this|that|one|of|some|any)\b/g, ' ').trim() : undefined;
  if (place) words = words.slice(0, place.index);
  const aGroup = where !== undefined && /^(?:groups?)?$/.test(where);
  const elsewhere = where !== undefined && !aGroup;
  const said = unjoin(readNames(words.replace(ADDED_AS, ' ').replace(/\s+/g, ' ').trim()), known.members.map((m) => m.displayName));
  const names = said.filter((n) => !DUNNO.test(fold(n)) && !fold(n).split(' ').every((w) => NOBODY.test(w)));
  // Someone, not yet named: "add someone", "add two people", "add him". "Add it" and "add this" are of a thing.
  const someone = /\b(?:members?|person|people|friends?|someone|somebody|him|her|them|everyone|everybody)\b/i.test(words);
  const to = Boolean(cut) || aGroup;

  if (names.length === 0) {
    // "Add it to Goa trip" is of a thing, whose amount is still to come.
    const thing = said.length > 0 && said.every((n) => /^(?:it|this|that|these|those)$/.test(fold(n)));
    return someone || (to && !elsewhere && !thing) ? [] : undefined;
  }
  const isKnown = (n: string) => membersNamed(n, known.members).length > 0;
  // Something bought, not someone: a word for it written small ("add dinner to Goa trip", where "Add Bill to Flat 4B" is Bill), or a brand.
  const bought = (n: string) => BRANDS.test(fold(n)) || (/^\p{Ll}/u.test(n) && BOUGHT.test(fold(n)));
  if (!names.every(isKnown)) {
    if (names.some((n) => n.split(/\s+/).length > 3 || !/^[\p{L}\p{M}'’. -]+$/u.test(n))) return undefined;
    if (verb !== 'invite' && names.some((n) => !isKnown(n) && bought(n))) return undefined;
    // Nobody known, and nowhere of the speaker's to add them: "add Uber", "add Netflix to subscriptions".
    if (!bare && verb !== 'invite' && (!to || elsewhere)) return undefined;
  }
  return names.map((n) => (/^\p{Ll}/u.test(n) ? asName(n) : n));
}

/**
 * What's wanted, from the words. In order: what is plain whatever else is
 * said (cancel, help, undo, the default group, a new group, someone added to
 * one, what needs the app); a question; a payment that says who got the
 * money; then what the phrase that started it was for (`hint`); then a
 * spend, if there's an amount or a word for one.
 *
 * Two things it holds to. A sentence that starts as a question and has no
 * amount in it is answered or asked again, never saved as a spend. And one
 * that starts by changing or removing something is sent to the app, never
 * saved as a spend of that name.
 */
export function route(said: string, known: Known, hint?: Hint): Route {
  const raw = fold(said);
  if (OPEN_APP.test(raw)) return { to: 'open_app' };
  if (THANKS.test(raw)) return { to: 'thanks' };
  const s = clean(said);
  const f = fold(s);
  if (!f) return { to: 'empty' };
  if (CANCEL.test(f)) return { to: 'cancel' };
  const named = fold(clean(said.replace(/\bsattle(?:\s+app)?\b/gi, 'it')));
  if (HELP_ASKED.test(f) || HELP_ASKED.test(named)) return { to: 'help' };

  const hit = groupIn(f, known);
  const g = hit?.group;
  const rest = hit ? hit.rest : f;
  // The words without the group's name: a group can be called "5 to 1".
  const outside = g ? s.replace(new RegExp(escape(g.name), 'i'), ' ') : s;
  const uncounted = rest.replace(COUNTED, ' ');
  const hasAmount = /\d/.test(uncounted) || digitsFor(uncounted) !== uncounted;
  const asked = QUESTION.test(f);
  const startsWith = (re: RegExp) => re.test(f);

  /**
   * A spend, with the group it names taken out of the words: "Goa trip
   * dinner 900", "dinner 900 in Goa". Without an "in" before it, a name is
   * the group only when something is left to be what the spend was for: in
   * a group called Dinner, "dinner 900" is still dinner.
   */
  const spend = (): Route => {
    const cut = hit ? withoutGroup(s, hit.said) : undefined;
    if (!hit || !cut || !(cut.led || readSpend(cut.text).description)) return { to: 'spend', text: s };
    return { to: 'spend', text: cut.text, group: hit.group };
  };

  if (UNDO.test(f)) return { to: 'undo' };
  if (/\bdefault\b/.test(f)) {
    if (asked && !/\b(?:make|set|change|use|switch)\b/.test(f)) return { to: 'default_say' };
    if (/\b(?:clear|remove|unset|no|delete|stop|forget)\b/.test(f)) return { to: 'default_clear' };
    return { to: 'default_set', group: g };
  }
  if (HOW_TO.test(f) && !OWING.test(f) && !PAYING.test(f)) return { to: 'help' };
  // "Why can't I add a split": something went wrong, so what it can do, and how to say it.
  if (/^why\b/.test(f) && !OWING.test(f)) return { to: 'help' };

  const opening = /^(?:open|show|go to|take me to|view|see|launch|bring up)\b/;
  if (g && startsWith(opening) && wordsOf(rest.replace(opening, '')).filter((w) => w !== 'up' && w !== 'page').length === 0) {
    return { to: 'open_group', group: g };
  }

  // "Payments", "my expenses": the plural with no "add" before it asks for a list, and isn't a door.
  const listed = /(?:payments|settlements|transactions|entries|expenses|spends|bills|splits)$/.test(f) && !/^(?:add|new|create|make|log|record|enter|start|do|note|put|mark)\b/.test(f);
  // One word with a capital, at "Who should I add?", is a name even when it's also a word for a spend: "Bill".
  const aName = hint === 'member' && /^\p{Lu}[\p{L}'’-]*$/u.test(s);
  const door = listed || aName ? null : DOOR.exec(f);
  if (door) return { to: 'door', hint: /^(?:payment|settlement|settle|mark)$/.test(door[1] ?? door[3] ?? door[4] ?? '') ? 'settle' : 'spend' };

  // "Add Tanish to United", "invite Dev": someone for a group, when nothing in it is an amount.
  const joining = hasAmount ? undefined : addedIn(s, hit, known);
  if (joining) return { to: 'member', people: joining, group: g };

  if (
    startsWith(/^(?:make|create|start|set up|setup|form|build)\b.*\bgroup\b/) ||
    startsWith(/^(?:a |an |one )?(?:new|another) group\b/) ||
    startsWith(/^add (?:a |an |one |another )?(?:new )?group\b/) ||
    startsWith(/^group (?:called|named)\b/) ||
    // "The group will be called 5 to 1 and add Aman": a new one, said without "make".
    (!asked && /\bgroup(?: \w+){0,3} (?:called|named)\b|^(?:the |a |my |our )?(?:new )?group(?: s)? name\b/.test(f))
  ) {
    return { to: 'group', text: s };
  }
  if (EDITING.test(f) || (!hasAmount && UNSUPPORTED.test(f))) return { to: 'unsupported', group: g };

  if (/^(?:pay|repay|pay back|pay up|pay someone|pay somebody|make a payment|send money|pay now)$/.test(f)) return { to: 'pay' };
  const pay = /^(?:pay back|pay off|pay|repay|send money to|transfer money to|transfer to)\s+(.+)$/i.exec(s);
  if (pay && !/^(?:for|the|a|an)\b/i.test(pay[1])) {
    return { to: 'pay', person: personIn(fold(pay[1]), known.members) ?? personSaid(pay[1].replace(/\s+(?:back|now)\b.*$/i, '').replace(/[\d₹$].*$/, '').trim()) };
  }

  const question = ACTING.test(f) ? undefined : questionIn(outside, f, rest, g, known, asked);
  if (asked && question) return question;
  // "I can't pay Aman 500", "Priya hasn't paid me": something that didn't happen is never saved as if it had.
  if (NEGATED.test(f.replace(/\b(?:but not|not including)\b/g, ' '))) return { to: 'help' };

  // "Aman owes me 500", "I lent Aman 500": a debt said outright, kept as a spend that's all one side's.
  if (hasAmount && !asked && /\b(?:owes? me|(?:i|we)(?: still)? owe|lent|lend|loaned|borrowed)\b/.test(f)) return spend();

  const st = readSettle(outside);
  const who = st.person && membersNamed(st.person, known.members).length > 0 ? st.person : undefined;
  if (who && SETTLE_SAID.test(f)) return { to: 'settle', text: s, group: g };

  // At "What's the group called?", anything that isn't a question is the name: "Monthly expenses" is a fine one.
  // Unless it has an amount and the words for adding a spend, which no name has.
  // A question there's no answer for isn't a name either: it's asked again, below.
  if (hint === 'group' && !(asked && !hasAmount)) return hasAmount && ADDING.test(f) ? spend() : { to: 'group', text: s };
  // At "Who should I add?", names are who, with or without the group: "Tanish", "Tanish and Riya to United".
  if (hint === 'member' && !asked && !hasAmount && !SETTLE_SAID.test(f)) {
    const who = addedIn(s, hit, known, true);
    // Names; or only the group ("Goa trip", at "…and to which group?"), which is kept while who is asked.
    if (who?.length || (who && g)) return { to: 'member', people: who, group: g };
  }
  if (question && !hasAmount) return question;
  const someone = personIn(rest, known.members);
  if (asked && !hasAmount) {
    // A question there's no answer for, about someone or a group there is: where things stand with them.
    if (someone) return { to: 'balance', person: someone, group: g };
    return g ? { to: 'about', group: g } : { to: 'unknown' };
  }
  if (hint === 'settle') {
    // "Dinner 500 with Aman", said at "Who paid whom?": something shared and what it was for, so a spend.
    const shared = /\b(?:with|split|between|among|amongst|shared)\b|^(?:add|log|note|enter|spent|bought)\b|\b(?:i|we) (?:spent|bought)\b|\b(?:expense|spend|bill)\b/.test(f);
    if (hasAmount && shared && !SETTLE_SAID.test(f) && !/\b(?:payment|from|back)\b/.test(f) && readSpend(outside).description) return spend();
    return { to: 'settle', text: s, person: st.person ? undefined : someone, group: g };
  }
  if (hint === 'spend') return spend();

  if (who && !/\bfor\b/.test(f)) return { to: 'settle', text: s, group: g };
  if (readAmount(outside).amount !== undefined || SPEND_WORDS.test(f)) return spend();
  // "Had dinner with Aman": something shared with someone known, the amount still to come.
  if (someone && /\b(?:with|between|among|amongst)\b/.test(f)) return spend();
  // Only a group's name, or someone's: where things stand there.
  if (g && wordsOf(rest).length === 0) return { to: 'about', group: g };
  if (someone && fold(someone) === rest) return { to: 'balance', person: someone };
  return { to: 'unknown', ...(!hasAmount && f.split(' ').length <= 4 ? { words: s } : {}) };
}

// ─── The tasks that ask before they act ───────────────────────────────────

/** "Just me", "nobody yet", "skip": said at "Who's in it?" by someone starting a group alone. */
const ONLY_ME =
  /^(?:(?:it s |its |it is |there s |there is )?(?:just |only )?(?:me|myself|i|us)(?: (?:alone|only|myself|for now|right now|so far))*|(?:no ?one|nobody|none|no people|no members|no other|no others)(?: (?:else|yet|for now|right now|so far|but me|except me|other than me))*|alone|skip(?: (?:it|that|this))?|later|not now|(?:i ll |i will |we ll |will )?add (?:them|people|someone|members|some|others)(?: (?:in|to it))? later)$/;

/** A new group as heard, with "just for me" at its end read as nobody else in it, and not as part of its name. */
function groupSaid(text: string): { name?: string; people: string[]; alone?: boolean } {
  const cut = text.replace(/[\s,]+(?:(?:(?:just|only)\s+for|for\s+(?:just|only))\s+(?:me|myself)|for\s+myself)(?:\s+(?:alone|only|for now))?[\s.!]*$/i, '');
  const heard = readGroup(cut);
  return cut === text || heard.people.length ? heard : { ...heard, alone: true };
}

/**
 * A new group: named, asked who's in it when nobody was named with it, then
 * said back and checked before it's made, since the name and the people are
 * as Siri heard them.
 */
function groupTask(state: State, env: Env): AssistantAnswer {
  const { ctx, userId, known } = env;
  const b = state.body;
  const name = b.name?.trim();
  if (!name) return { kind: 'ask', field: 'name', say: 'What should the group be called?' };
  if (name.split(/\s+/).length > 6 || name.length > 40) {
    b.name = undefined;
    return { kind: 'ask', field: 'name', say: 'That’s long for a name. What should the group be called? Just the name.' };
  }
  // "With just me" is nobody else, and an answer to who's in it.
  const said = (b.people ?? []).filter((n) => !ONLY_ME.test(fold(n)));
  if (said.length < (b.people ?? []).length && said.length === 0) b.alone = true;
  const people = unjoin(said, known.members.map((m) => m.displayName));
  b.people = people;
  const again = known.groups.some((g) => fold(g.name) === fold(name));
  if (people.length === 0 && !b.alone) {
    const who = again ? `You already have a group called ${name}. Who’s in the new one?` : `Who’s in ${name}?`;
    return { kind: 'ask', field: 'people', say: `${who} Say their names, or “just me”.` };
  }
  if (!b.confirmed) {
    const who = people.length ? `, with ${andList(['you', ...people])}` : ', with only you in it';
    return {
      kind: 'confirm',
      action: 'make',
      say: again ? `You already have a group called ${name}. Make another${who}?` : `Make a group called ${name}${who}?`,
    };
  }
  const made = startGroup(ctx, userId, { name, people });
  if (made.kind !== 'done' || people.length) return made;
  // A group made here isn't one Siri knows by name until the app has been opened, so the phrase that names none.
  return { ...made, say: `${made.say} To put people in it, say “Add someone to a group in Sattle”.` };
}

/** Someone added to a group, without a spend: checked first, as adding people always is. */
function memberTask(state: State, env: Env): AssistantAnswer {
  const { ctx, userId, known } = env;
  const { db, repo } = ctx;
  const b = state.body;
  const people = b.people ?? [];
  if (known.groups.length === 0) return { kind: 'done', say: 'You’re not in a group yet. Say “make a group” to start one.' };
  const g = b.groupId ? chosenGroup(groupsOf(repo, userId), b.groupId) : known.groups.length === 1 ? known.groups[0] : undefined;
  if (g) checkNotPair(g);
  if (people.length === 0) return { kind: 'ask', field: 'person', say: g && known.groups.length > 1 ? `Who should I add to ${g.name}?` : 'Who should I add?' };
  if (!g) {
    return {
      kind: 'choose_group',
      reason: 'several',
      options: known.groups.slice(0, 8).map((x) => ({ id: x.id, name: x.name, adds: [] })),
      say: `Which group should I add ${andList(people)} to?`,
    };
  }
  const members = repo.members(g.id);
  const isIn = (n: string) => members.some((m) => fold(m.displayName) === fold(n));
  const adding = people.filter((n) => !isIn(n));
  if (adding.length === 0) return { kind: 'done', say: `${andList(people)} ${people.length === 1 ? 'is' : 'are'} already in ${g.name}.`, groupId: g.id };
  if (!b.confirmed) return { kind: 'confirm', action: 'add', say: `Add ${andList(adding)} to ${g.name}?` };
  transaction(db, () => {
    const me = repo.memberForUser(g.id, userId);
    for (const displayName of adding) {
      const m = repo.appendMember({ id: newId('m'), groupId: g.id, displayName: displayName.slice(0, 40), status: 'ghost' });
      repo.noteGroupChange(g.id, me?.id, { kind: 'member_added', name: m.displayName });
    }
  });
  return { kind: 'done', say: `Added ${andList(adding)} to ${g.name}.`, groupId: g.id };
}

/** The default group, set to the one named, or picked from the speaker's groups. */
function defaultTask(state: State, env: Env): AssistantAnswer {
  const { ctx, userId, known } = env;
  if (known.groups.length === 0) return { kind: 'done', say: 'You’re not in a group yet. Say “make a group” to start one.' };
  if (!state.body.groupId) {
    return {
      kind: 'choose_group',
      reason: 'several',
      options: known.groups.slice(0, 8).map((x) => ({ id: x.id, name: x.name, adds: [] })),
      say: 'Which group should be your default?',
    };
  }
  const g = chosenGroup(known.groups, state.body.groupId);
  ctx.repo.setDefaultGroup(userId, g.id);
  return { kind: 'done', say: `${g.name} is your default group now. A spend that doesn’t name a group goes there.`, groupId: g.id };
}

/** What you owe someone, opened in the app to pay it: only when there is something, and the client can open it. */
function payAnswer(person: string | undefined, env: Env): AssistantAnswer {
  if (!person) return { kind: 'ask', field: 'person', say: 'Who do you want to pay?' };
  const now = balance(env.repo, env.userId, { with: person });
  if (now.kind !== 'done') return now;
  if (!now.youOwe) return { kind: 'done', say: `Nothing to pay. ${now.say}` };
  if (!env.canOpen) return { kind: 'done', say: `${now.say} Say “Pay ${person} in Sattle” to pay it.` };
  return { kind: 'open', open: 'pay', name: person, say: `Opening what you owe ${person}.` };
}

// ─── The conversation ─────────────────────────────────────────────────────

function run(state: State, env: Env): AssistantAnswer {
  const { ctx, userId } = env;
  const b = state.body;
  switch (state.task) {
    case 'spend':
      return addSpend(ctx, userId, { text: b.text, amount: b.amount, description: b.description, groupId: b.groupId, newGroup: b.newGroup, confirmed: b.confirmed });
    case 'settle':
      return settle(ctx, userId, { text: b.text, person: b.person, amount: b.amount, groupId: b.groupId });
    case 'group':
      return groupTask(state, env);
    case 'member':
      return memberTask(state, env);
    case 'undo':
      return undoLastSpend(ctx, userId, { expenseId: b.expenseId, confirmed: b.confirmed });
    case 'default':
      return defaultTask(state, env);
    case 'pay':
      return payAnswer(b.person, env);
    case 'route':
      return { kind: 'unclear', say: DIDNT };
  }
}

/** "Just us", "between me and Aman", "outside any group": choosing what's only between two people. */
const JUST_US = /\b(?:just|only|between|us|two|outside|personal|no group)\b/;

const hintOf = (task: Task): Hint | undefined => (task === 'spend' || task === 'settle' || task === 'group' ? task : undefined);

/** An answer that asks something, with the state to hand back. */
function hand(state: State, answer: Exclude<AssistantAnswer, { kind: 'done' | 'unclear' | 'open' }>): Asked {
  const pairs = answer.kind === 'choose_group' ? answer.options.filter((o) => o.pair) : [];
  const carry: z.infer<typeof Carry> = {
    task: state.task,
    ...(state.hint ? { hint: state.hint } : {}),
    tries: state.tries,
    pending: answer.kind,
    ...(answer.kind === 'ask' ? { field: answer.field } : {}),
    ...(pairs.length === 1 ? { pair: pairs[0].id } : {}),
    body: state.body,
  };
  return { ...answer, carry: JSON.stringify(carry) };
}

/** Where a turn ends: the answer, or the next question with its state. What couldn't be followed is asked again, not left there. */
function finish(state: State, answer: AssistantAnswer): Asked {
  switch (answer.kind) {
    case 'done':
    case 'open':
      return answer;
    case 'unclear':
      // Nothing to take back is an answer: saying it again wouldn't change it.
      if (state.tries >= MAX_TRIES || state.task === 'undo') return { kind: 'done', say: answer.say };
      return hand(
        { task: 'route', hint: state.hint ?? hintOf(state.task), tries: state.tries + 1, body: {} },
        { kind: 'ask', field: 'request', expects: 'text', say: `${answer.say} Say it again, or say cancel.` }
      );
    case 'ask':
      return hand(state, { ...answer, expects: answer.field === 'amount' ? 'amount' : 'text' });
    case 'confirm': {
      const action = answer.action ?? (state.task === 'undo' ? 'remove' : 'add');
      const body = answer.expenseId ? { ...state.body, expenseId: answer.expenseId } : state.body;
      return hand({ ...state, body }, { ...answer, action });
    }
    case 'choose_group':
      return hand(state, answer);
  }
}

/**
 * One go at the task. What a rule refuses ("a Lightning payment for this is
 * under way") is an answer like any other: its sentence is written to be
 * read out, so it's said, and nothing has changed.
 */
function step(state: State, env: Env): Asked {
  try {
    return finish(state, run(state, env));
  } catch (err) {
    if (err instanceof SattleError) return { kind: 'done', say: err.message };
    throw err;
  }
}

/** The same question again, when the reply to it couldn't be used. */
function again(state: State, env: Env): Asked {
  if (state.tries >= MAX_TRIES) return { kind: 'done', say: 'I didn’t catch that. You can do it in Sattle.' };
  return step({ ...state, tries: state.tries + 1 }, env);
}

function topicRoute(topic: Topic): Route {
  switch (topic) {
    case 'balance':
      return { to: 'balance' };
    case 'owe':
      return { to: 'balance', side: 'owe' };
    case 'owed':
      return { to: 'balance', side: 'owed' };
    case 'groups':
      return { to: 'groups' };
    case 'last_spend':
      return { to: 'recent', count: 1 };
    case 'recent_spends':
      return { to: 'recent', count: 3 };
    case 'spent_today':
      return { to: 'spent', period: 'today' };
    case 'spent_this_week':
      return { to: 'spent', period: 'this_week' };
    case 'spent_this_month':
      return { to: 'spent', period: 'this_month' };
    case 'spent_last_month':
      return { to: 'spent', period: 'last_month' };
    case 'payments':
      return { to: 'payments' };
    case 'default_group':
      return { to: 'default_say' };
    case 'set_default_group':
      return { to: 'default_set' };
    case 'undo_last_spend':
      return { to: 'undo' };
    case 'help':
      return { to: 'help' };
  }
}

/** Follows a route: answers it, or starts the task it names. */
function go(r: Route, hint: Hint | undefined, tries: number, env: Env, said = false): Asked {
  const { repo, userId, known, canOpen } = env;
  const fresh = (task: Task, body: State['body'] = {}): State => ({ task, hint, tries, body });
  const asking = fresh('route');
  const gaveUp: Asked = canOpen
    ? { kind: 'open', open: 'app', say: 'I’m still not getting it. Opening Sattle so you can do it there.' }
    : { kind: 'done', say: 'I’m still not getting it. You can do it in Sattle.' };
  const reask = (say: string): Asked =>
    hand({ task: 'route', hint, tries: tries + 1, body: {} }, { kind: 'ask', field: 'request', expects: 'text', say });

  switch (r.to) {
    case 'empty':
      // Nothing heard is a go at being understood too, once the first question has been asked.
      if (tries >= MAX_TRIES) return gaveUp;
      // "Add someone to United in Sattle" says the group and nothing else: who, then.
      if (hint === 'member' && !said) return step(fresh('member', { people: [], groupId: env.given.groupId }), env);
      return hand({ ...asking, tries: tries + (said ? 1 : 0) }, { kind: 'ask', field: 'request', expects: 'text', say: OPENERS[hint ?? 'any'] });
    case 'door':
      // Nothing behind the door in words, but a shortcut may have brought it: whom, or how much for what.
      if (r.hint === 'settle' && env.given.person) return go({ to: 'settle', text: '' }, hint, tries, env, said);
      if (r.hint === 'spend' && (env.given.amount || env.given.description)) return go({ to: 'spend', text: '' }, hint, tries, env, said);
      return hand({ ...asking, hint: r.hint }, { kind: 'ask', field: 'request', expects: 'text', say: OPENERS[r.hint] });
    case 'cancel':
      return NOTHING;
    case 'thanks':
      return { kind: 'done', say: 'Anytime.' };
    case 'help':
      return hand(asking, { kind: 'ask', field: 'request', expects: 'text', say: HELP });
    case 'unknown':
      if (tries >= MAX_TRIES) return gaveUp;
      // The words are kept: an amount said next makes them what a spend was for.
      return hand(
        { task: 'route', hint, tries: tries + 1, body: r.words ? { description: r.words.charAt(0).toUpperCase() + r.words.slice(1) } : {} },
        { kind: 'ask', field: 'request', expects: 'text', say: DIDNT }
      );
    case 'open_app':
      return canOpen ? { kind: 'open', open: 'app', say: 'Opening Sattle.' } : { kind: 'done', say: 'Open Sattle on your phone for that.' };
    case 'undo':
      return step(fresh('undo'), env);
    case 'default_say':
      return defaultSaid(env);
    case 'default_clear':
      repo.setDefaultGroup(userId, null);
      return { kind: 'done', say: 'You have no default group now. I’ll ask which group when it isn’t clear.' };
    case 'default_set':
      return step(fresh('default', { groupId: r.group?.id }), env);
    case 'group': {
      const heard = groupSaid(r.text);
      return step(fresh('group', { name: heard.name, people: heard.people, ...(heard.alone ? { alone: true } : {}) }), env);
    }
    case 'member':
      return step(fresh('member', { people: r.people, groupId: r.group?.id ?? env.given.groupId }), env);
    case 'unsupported':
      if (!canOpen) return { kind: 'done', say: 'That’s done in the app: open Sattle for it.' };
      if (r.group) return { kind: 'open', open: 'group', groupId: r.group.id, say: `That’s done in the app. Opening ${r.group.name}.` };
      return { kind: 'open', open: 'app', say: 'That’s done in the app. Opening Sattle.' };
    case 'open_group':
      return canOpen
        ? { kind: 'open', open: 'group', groupId: r.group.id, say: `Opening ${r.group.name}.` }
        : { kind: 'done', say: `Say “Open ${r.group.name} in Sattle” and I’ll open it.` };
    case 'pay':
      return step(fresh('pay', r.person ? { person: r.person } : {}), env);
    case 'groups':
      return groupsSaid(env);
    case 'members': {
      const g = r.group ?? (known.groups.length === 1 ? known.groups[0] : undefined);
      if (g) return membersSaid(env, g, r.person);
      if (known.groups.length === 0) return groupsSaid(env);
      return finish(asking, { kind: 'unclear', say: `Which group? Say “who’s in ${known.groups[0].name}”.` });
    }
    case 'recent':
      return recentSaid(env, { group: r.group, count: r.count });
    case 'spent':
      return spentSaid(env, { group: r.group, period: r.period, words: r.words });
    case 'biggest':
      return biggestSaid(env, { group: r.group, period: r.period });
    case 'paid':
      return finish(asking, paidSaid(env, { group: r.group, period: r.period, person: r.person }));
    case 'find':
      if (r.soft && spendsFor(env, r).length === 0) {
        // No spend of that name: where things stand with whoever, or whichever group, it names.
        const instead: Route = r.person ? { to: 'balance', person: r.person, group: r.group } : r.group ? { to: 'about', group: r.group } : { to: 'unknown' };
        return go(instead, hint, tries, env, said);
      }
      return finish(asking, findSpendSaid(env, { words: r.words, group: r.group }));
    case 'currency':
      return currencySaid(env, r.group);
    case 'debts': {
      // The group named; else the one the people named share; else the only one there is.
      const both = (g: Group) => r.people.length > 0 && r.people.every((n) => membersNamed(n, known.members.filter((m) => m.groupId === g.id)).length > 0);
      const g = r.group ?? known.groups.find(both) ?? (known.groups.length === 1 ? known.groups[0] : undefined);
      if (g) return debtsSaid(env, g);
      return finish(asking, balance(repo, userId, { with: r.people[0] }));
    }
    case 'about': {
      const spent = spentSaid(env, { group: r.group });
      const stand = balance(repo, userId, { groupId: r.group.id });
      return { kind: 'done', say: `${spent.say} ${stand.say}`, groupId: r.group.id };
    }
    case 'payments':
      return finish(asking, paymentsSaid(env, { person: r.person }));
    case 'balance': {
      const first = balance(repo, userId, { with: r.person, groupId: r.group?.id, side: r.person ? undefined : r.side });
      if (first.kind !== 'done' || !r.also?.length) return finish(asking, first);
      // Each of the others named, where they're someone known.
      const rest = r.also.map((n) => balance(repo, userId, { with: n, groupId: r.group?.id })).filter((a) => a.kind === 'done');
      return { kind: 'done', say: [first, ...rest].map((a) => a.say).join(' '), ...(first.groupId ? { groupId: first.groupId } : {}) };
    }
    case 'settle': {
      const person = r.person ?? env.given.person;
      return step(fresh('settle', { text: r.text, ...(person ? { person } : {}), amount: env.given.amount, groupId: env.given.groupId ?? r.group?.id }), env);
    }
    case 'spend':
      return step(fresh('spend', { text: r.text, amount: env.given.amount, description: env.given.description, groupId: env.given.groupId ?? r.group?.id }), env);
  }
}

/** Takes the reply to the question that was out, and goes on from there. */
function resume(c: z.infer<typeof Carry>, req: AskRequest, env: Env): Asked {
  const state: State = { task: c.task, hint: c.hint, tries: c.tries, body: { ...c.body } };
  if (c.pending === 'confirm') {
    if (!req.confirmed) return NOTHING;
    state.body.confirmed = true;
    return step(state, env);
  }
  if (c.pending === 'choose_group') {
    if (req.newGroup) state.body.newGroup = true;
    else if (req.groupId) state.body.groupId = req.groupId;
    else {
      // Said, where the client can't show a list: a group's name, or that it's just the two of them.
      const said = fold(clean(req.text ?? ''));
      const justUs = c.pair && (JUST_US.test(said) || personIn(said, env.known.members)) ? c.pair : undefined;
      const id = groupIn(said, env.known)?.group.id ?? justUs;
      if (!id) return NOTHING;
      state.body.groupId = id;
    }
    return step(state, env);
  }

  const text = clean(req.text ?? '');
  // "None" and "skip" end anything else that's asked; at "Who's in it?" they're an answer.
  const onlyMe = c.field === 'people' && ONLY_ME.test(fold(text));
  if (!onlyMe && req.amount === undefined && CANCEL.test(fold(text))) return NOTHING;
  switch (c.field) {
    case 'amount': {
      const amount = req.amount ?? readAmount(text).amount;
      if (!amount || !(amount > 0)) return again(state, env);
      state.body.amount = amount;
      break;
    }
    case 'description': {
      // "It was for the cab, with Aman": read with the words before it, so who it's with is heard too.
      const what = text.replace(/^(?:(?:it|that|this)(?:[’']s| was| is)|was)\s+/i, '').trim();
      if (!what) return again(state, env);
      const before = state.body.text ?? '';
      const first = readSpend(before);
      state.body.amount ??= first.amount;
      // Only a name so far ("Aman", then "coffee"): what it was for goes before it, as it would be said.
      const named = first.description && first.people.length === 0 ? namesAtEnd(first.description, env.known.members.map((m) => m.displayName)) : undefined;
      const joined = (named?.people.length && !named.description
        ? `${what} ${before}`
        : `${before} ${/^(?:for|on|with|to|in|between|split)\b/i.test(what) ? what : `for ${what}`}`
      )
        .trim()
        .slice(0, 600);
      if (readSpend(joined).description) state.body.text = joined;
      else state.body.description = what.slice(0, 200);
      break;
    }
    case 'person': {
      if (state.task === 'member') {
        // The names, and the group if it's said with them ("Tanish to United"); or something else altogether, which is followed.
        const meant = route(req.text ?? '', env.known, 'member');
        if (meant.to !== 'member') {
          // "What can I say?", or nothing that can be followed: the question again.
          const lost = !text || meant.to === 'unknown' || meant.to === 'empty' || meant.to === 'help';
          return lost ? again(state, env) : go(meant, state.hint, state.tries, env, true);
        }
        const before = state.body.groupId;
        if (meant.group) state.body.groupId = meant.group.id;
        // Only the group was said: that's taken, and who is asked, which isn't a go wasted.
        if (meant.people.length === 0) return meant.group && meant.group.id !== before ? step(state, env) : again(state, env);
        state.body.people = meant.people.map((n) => n.slice(0, 80));
        break;
      }
      const who = personSaid(text);
      if (!who) return again(state, env);
      state.body.person = who.slice(0, 80);
      break;
    }
    case 'people': {
      if (onlyMe) {
        state.body.alone = true;
        break;
      }
      // Names, however they're led into ("it's just Aman and Riya"); or something else altogether, which is followed and the group left.
      const names = text.replace(/^(?:(?:it(?:[’']s| is| has| will be)|its|just|only|with|there(?:[’']s| is| are| will be)|we(?:[’']re| are| have)|(?:the\s+)?(?:members|people)\s+(?:are|is|will be))\s+)+/i, '');
      const meant = route(names, env.known, 'member');
      if (meant.to !== 'member') {
        // "What?", or nothing that can be followed: the question again, which says what to say.
        const lost = !names || meant.to === 'unknown' || meant.to === 'empty' || meant.to === 'help';
        return lost ? again(state, env) : go(meant, state.hint, state.tries, env, true);
      }
      if (meant.people.length === 0) return again(state, env);
      state.body.people = meant.people.map((n) => n.slice(0, 80));
      break;
    }
    case 'name': {
      if (!text) return again(state, env);
      // Something else asked for where a name was wanted ("who owes me"): that, and the group is left.
      const meant = route(req.text ?? '', env.known, 'group');
      if (meant.to !== 'group') return go(meant, 'group', state.tries, env, true);
      const heard = groupSaid(text);
      state.body.name = (heard.name ?? text).slice(0, 200);
      if (heard.people.length && !state.body.people?.length) state.body.people = heard.people;
      if (heard.alone) state.body.alone = true;
      break;
    }
    default: {
      // A request, said again or for the first time.
      const r = route(req.text ?? '', env.known, state.hint);
      // "Dinner", not followed, and then "500": the words before are what it was for.
      if (r.to === 'spend' && c.body.description && !readSpend(r.text).description) env.given = { ...env.given, description: c.body.description };
      return go(r, state.hint, state.tries, env, true);
    }
  }
  return step(state, env);
}

/**
 * One turn. The first has `text`, a `topic`, or nothing (then it asks what's
 * wanted); each later one has `carry` and the reply to what was asked.
 */
export function ask(ctx: Pick<Ctx, 'db' | 'repo' | 'wallets'>, userId: string, req: AskRequest, now = new Date()): Asked {
  const { repo } = ctx;
  const groups = groupsOf(repo, userId);
  const env: Env = {
    ctx,
    repo,
    userId,
    tz: zoneOr(req.tz),
    now,
    canOpen: req.canOpen === true,
    known: { groups: withoutPairs(groups), members: groups.flatMap((g) => repo.members(g.id).filter((m) => !isHeldBy(m, userId))) },
    given: {},
  };

  if (req.carry) {
    let carried: z.infer<typeof Carry> | undefined;
    try {
      carried = Carry.parse(JSON.parse(req.carry));
    } catch {
      carried = undefined;
    }
    if (carried) return resume(carried, req, env);
  }
  env.given = { groupId: req.groupId, amount: req.amount !== undefined && req.amount > 0 ? req.amount : undefined, description: req.description?.trim() || undefined, person: req.person?.trim() || undefined };
  if (req.topic) return go(topicRoute(req.topic), req.hint, 0, env);
  return go(route(req.text ?? '', env.known, req.hint), req.hint, 0, env);
}

import { describe, expect, it } from 'vitest';

import { isHeldBy, type Debt, type Expense, type Group, type Member, type OpenedPair, type User } from '@sattle/core';

import { createApp } from './app';
import { groupsOf } from './assistant';
import { ask, clean, groupIn, route, TOPICS, type AskRequest, type Asked, type Hint } from './assistantAsk';
import { dayIn, periodIn, rangeOf, whenSaid, withoutPeriod } from './assistantInfo';
import { openDb, seedIfEmpty } from './db';
import { SimulatedPayments } from './payments';
import { createRepo } from './repo';
import { createWalletStore } from './walletStore';

/**
 * The seeded account is Yash, in Goa trip (with Om, Aman and Priya) and
 * Flat 4B (with Om and Priya). He owes Om ₹1,700 and Aman ₹1,400 in Goa
 * trip, and is owed ₹1,200 each by Om and Priya in Flat 4B, where Om has a
 * Lightning payment to him under way.
 */
function setup() {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const app = createApp({
    db,
    demoUserId: 'u-yash',
    payments: (repo) => new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  const repo = createRepo(db);
  const ctx = { db, repo, wallets: createWalletStore(db) };

  async function call<T = unknown>(method: string, path: string, body?: unknown) {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  /** One turn, as the phone sends it. */
  const turn = async (body: AskRequest) => {
    const res = await call<Asked>('POST', '/assistant/ask', { tz: 'Asia/Kolkata', ...body });
    expect(res.status).toBe(200);
    return res.body;
  };
  /** Something said, with nothing before it. */
  const say = (text: string, more: AskRequest = {}) => turn({ text, ...more });
  /** The reply to a question: what was said, or picked, with what the question handed over. */
  const reply = (to: Asked, body: AskRequest) => {
    expect(to.carry).toBeTypeOf('string');
    return turn({ carry: to.carry, ...body });
  };

  const expenses = async (groupId: string) => (await call<Expense[]>('GET', `/groups/${groupId}/expenses`)).body;
  const everySpend = async () => [...(await expenses('g-goa')), ...(await expenses('g-flat'))];
  const members = async (groupId: string) => (await call<Member[]>('GET', `/groups/${groupId}/members`)).body;
  const groups = async () => (await call<Group[]>('GET', '/groups')).body;
  const newest = async (groupId: string) => (await expenses(groupId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

  const mine = groupsOf(repo, 'u-yash');
  const known = { groups: mine, members: mine.flatMap((g) => repo.members(g.id).filter((m) => !isHeldBy(m, 'u-yash'))) };
  const to = (text: string, hint?: Hint) => route(text, known, hint).to;

  return { db, ctx, call, turn, say, reply, expenses, everySpend, members, groups, newest, known, to };
}

describe('clean', () => {
  it('takes Siri, the app’s name and the politeness off what was said', () => {
    expect(clean('Hey Siri, ask Sattle how much I owe')).toBe('how much I owe');
    expect(clean('Can you please add dinner 500 with Aman in Sattle')).toBe('add dinner 500 with Aman');
    expect(clean('I want to split a bill, please')).toBe('split a bill');
    expect(clean('  Sattle  ')).toBe('');
  });
});

describe('groupIn', () => {
  it('finds a group by its name, a letter off, or its first word after "in"', () => {
    const { known } = setup();
    expect(groupIn('how much did we spend in goa trip', known)?.group.name).toBe('Goa trip');
    expect(groupIn('balance in flat 4b', known)).toMatchObject({ group: { name: 'Flat 4B' }, rest: 'balance in' });
    expect(groupIn('expenses in goa trap', known)?.group.name).toBe('Goa trip');
    expect(groupIn('what did we spend in goa', known)?.group.name).toBe('Goa trip');
    expect(groupIn('how much do i owe', known)).toBeUndefined();
  });
});

describe('periods', () => {
  it('reads the period a question names', () => {
    expect(periodIn('how much did i spend today')).toBe('today');
    expect(periodIn('today s expenses')).toBe('today');
    expect(periodIn('what did we spend this month')).toBe('this_month');
    expect(periodIn('expenses last week')).toBe('last_week');
    expect(periodIn('spending in the last 30 days')).toEqual({ days: 30 });
    expect(periodIn('what did we spend in the last seven days')).toEqual({ days: 7 });
    expect(periodIn('what did we spend in december')).toEqual({ month: 12 });
    expect(periodIn('november expenses')).toEqual({ month: 11 });
    expect(periodIn('may i add an expense')).toBeUndefined();
    expect(periodIn('how much do i owe')).toBeUndefined();
  });

  it('takes the period out of a question', () => {
    expect(withoutPeriod('how much did we spend on food this month')).toBe('how much did we spend on food');
    expect(withoutPeriod('today s expenses')).toBe('expenses');
    expect(withoutPeriod('what did we spend in december')).toBe('what did we spend');
    expect(withoutPeriod('spending in the last 30 days')).toBe('spending');
  });

  it('gives each period its first and last day, a week starting on Monday', () => {
    // 13 December 2026 is a Sunday.
    expect(rangeOf('today', '2026-12-13')).toMatchObject({ from: '2026-12-13', to: '2026-12-13' });
    expect(rangeOf('yesterday', '2026-12-01')).toMatchObject({ from: '2026-11-30', to: '2026-11-30' });
    expect(rangeOf('this_week', '2026-12-13')).toMatchObject({ from: '2026-12-07', to: '2026-12-13' });
    expect(rangeOf('last_week', '2026-12-13')).toMatchObject({ from: '2026-11-30', to: '2026-12-06' });
    expect(rangeOf('this_month', '2026-12-13')).toMatchObject({ from: '2026-12-01', to: '2026-12-13' });
    expect(rangeOf('last_month', '2026-01-15')).toMatchObject({ from: '2025-12-01', to: '2025-12-31' });
    expect(rangeOf('last_year', '2026-01-15')).toMatchObject({ from: '2025-01-01', to: '2025-12-31' });
    expect(rangeOf({ days: 7 }, '2026-12-13')).toMatchObject({ from: '2026-12-07', to: '2026-12-13', said: 'In the last 7 days' });
    expect(rangeOf({ month: 2 }, '2028-03-10')).toMatchObject({ from: '2028-02-01', to: '2028-02-29', said: 'In February' });
    // A month still to come this year is last year's.
    expect(rangeOf({ month: 12 }, '2026-03-10')).toMatchObject({ from: '2025-12-01', to: '2025-12-31', tail: 'in December 2025' });
  });

  it('says a day as the speaker’s own time zone has it', () => {
    const now = new Date('2026-12-13T20:00:00Z'); // already the 14th in India
    expect(dayIn(now, 'Asia/Kolkata')).toBe('2026-12-14');
    expect(dayIn(now, 'UTC')).toBe('2026-12-13');
    expect(whenSaid('2026-12-13T19:00:00Z', 'Asia/Kolkata', now)).toBe('today');
    expect(whenSaid('2026-12-13T10:00:00Z', 'Asia/Kolkata', now)).toBe('yesterday');
    expect(whenSaid('2026-12-02T10:00:00Z', 'Asia/Kolkata', now)).toBe('on 2 December');
    expect(whenSaid('2025-12-02T10:00:00Z', 'Asia/Kolkata', now)).toBe('on 2 December 2025');
  });
});

describe('route', () => {
  it('knows a question, however it’s asked', () => {
    const { to } = setup();
    const asks: [string, string][] = [
      ['how much do I owe overall', 'balance'],
      ['Hey Siri ask Sattle how much I owe', 'balance'],
      ['who owes me', 'balance'],
      ['am I settled up', 'balance'],
      ['what does Aman owe me', 'balance'],
      ['who should I pay', 'balance'],
      ['who do I need to pay', 'balance'],
      ['how much do I get back', 'balance'],
      ['who hasn’t paid me', 'balance'],
      ['my balance', 'balance'],
      ['flat 4b balance', 'balance'],
      ['summary', 'balance'],
      ['is everything settled in Goa trip', 'balance'],
      ['kitna dena hai', 'balance'],
      ['mera hisaab', 'balance'],
      ['who owes whom in Goa trip', 'debts'],
      ['does Aman owe Priya', 'debts'],
      ['what groups am I in', 'groups'],
      ['my groups', 'groups'],
      ['who is in Goa trip', 'members'],
      ['who all are there in flat 4b', 'members'],
      ['is Aman in Goa trip', 'members'],
      ['what was my last expense', 'recent'],
      ['recent expenses', 'recent'],
      ['last 3 expenses in Goa trip', 'recent'],
      ['show my expenses', 'recent'],
      ['expenses', 'recent'],
      ['anything new in Flat 4B', 'recent'],
      ['how much did we spend in Goa trip', 'spent'],
      ['how much did I spend this month', 'spent'],
      ['today’s expenses', 'spent'],
      ['what did we spend on food', 'spent'],
      ['how much on dinner', 'spent'],
      ['what’s the total', 'spent'],
      ['how much did I pay', 'spent'],
      ['what’s the biggest expense', 'biggest'],
      ['who paid the most in Goa trip', 'paid'],
      ['how much did Aman pay', 'paid'],
      ['what did Om pay for', 'paid'],
      ['how much was the dinner', 'find'],
      ['who paid for the villa', 'find'],
      ['when was the cab', 'find'],
      ['did I add the scooter', 'find'],
      ['did Priya pay me', 'payments'],
      ['how much did I pay Aman', 'payments'],
      ['payment history', 'payments'],
      ['payments', 'payments'],
      ['my payments', 'payments'],
      ['what currency is Goa trip', 'currency'],
      ['what is my default group', 'default_say'],
      ['what can you do', 'help'],
      ['what is Sattle', 'help'],
      ['what can Sattle do', 'help'],
      ['what can u actually do in sattle', 'help'],
      ['why can’t I add a spend', 'help'],
      ['how do I add an expense', 'help'],
      ['tell me about Goa trip', 'about'],
      ['Goa trip', 'about'],
    ];
    for (const [text, where] of asks) expect([text, to(text)]).toEqual([text, where]);
  });

  it('knows what’s to be done, and what only the app does', () => {
    const { to } = setup();
    const does: [string, string][] = [
      ['dinner 500 with Aman', 'spend'],
      ['I paid 500 for dinner with Aman and Priya', 'spend'],
      ['Aman paid 1200 for cab', 'spend'],
      ['add 250 for chai', 'spend'],
      ['we spent two thousand on petrol', 'spend'],
      ['had dinner with Aman', 'spend'],
      ['Aman paid for the cab', 'spend'],
      ['pay for dinner 500 with Aman', 'spend'],
      ['Goa trip dinner 900', 'spend'],
      ['Aman owes me 500', 'spend'],
      ['I lent Aman 500', 'spend'],
      ['borrowed 200 from Om', 'spend'],
      ['add an expense', 'door'],
      ['new split', 'door'],
      ['split the bill', 'door'],
      ['mark a payment', 'door'],
      ['settle up', 'door'],
      ['settle with everyone', 'door'],
      ['add expenses', 'door'],
      ['Priya paid me 500', 'settle'],
      ['I paid Aman 400', 'settle'],
      ['settle up with Aman', 'settle'],
      ['mark Priya as paid', 'settle'],
      ['I got 100 from Priya', 'settle'],
      ['Om settled', 'settle'],
      ['I sent 500 to Aman', 'settle'],
      ['Aman has paid me', 'settle'],
      ['I settled with Om', 'settle'],
      ['make a group called Manali with Riya and Kabir', 'group'],
      ['new group', 'group'],
      ['The group will called as 5 to 1 and add Aman and Tanishq', 'group'],
      ['add Rohan to Goa trip', 'member'],
      ['invite Dev to Goa trip', 'member'],
      ['add someone to Goa trip', 'member'],
      ['add tanish to goa trip', 'member'],
      ['Add Tanish to Goa trip in Sattle', 'member'],
      ['add my friend Zoya to Goa trip', 'member'],
      ['add Tanish as a member of Flat 4B', 'member'],
      ['add Rohan to Goa trp', 'member'],
      ['add Tanish to a group', 'member'],
      ['invite Tanish', 'member'],
      ['add Aman', 'member'],
      ['add him to Goa trip', 'member'],
      // What's bought, an amount, or nobody known with nowhere to go: a spend still.
      ['add dinner to Goa trip', 'spend'],
      ['add 500 to Goa trip', 'spend'],
      ['add Uber', 'spend'],
      ['add Netflix to subscriptions', 'spend'],
      ['open Goa trip', 'open_group'],
      ['pay Aman', 'pay'],
      ['pay Om 500', 'pay'],
      ['pay', 'pay'],
      ['undo', 'undo'],
      ['delete the last expense', 'undo'],
      ['make Goa trip my default group', 'default_set'],
      ['clear my default group', 'default_clear'],
      ['change the dinner to 600', 'unsupported'],
      ['remove dinner', 'unsupported'],
      ['rename Goa trip', 'unsupported'],
      ['remind Aman to pay', 'unsupported'],
      ['open Sattle', 'open_app'],
      ['cancel', 'cancel'],
      ['never mind', 'cancel'],
      ['thanks', 'thanks'],
      ['Sattle', 'empty'],
      ['', 'empty'],
      ['play some music', 'unknown'],
    ];
    for (const [text, where] of does) expect([text, to(text)]).toEqual([text, where]);
  });

  it('takes "what was the villa" for a spend only as a guess', () => {
    const { known } = setup();
    expect(route('what was the villa', known)).toMatchObject({ to: 'find', words: ['villa'], soft: true });
    expect(route('what about Aman', known)).toMatchObject({ to: 'find', soft: true, person: 'Aman' });
  });

  it('takes what’s said at a phrase’s question as what the phrase was for', () => {
    const { to } = setup();
    expect(to('Aman', 'spend')).toBe('spend');
    expect(to('groceries', 'spend')).toBe('spend');
    expect(to('Om', 'settle')).toBe('settle');
    expect(to('Monthly expenses', 'group')).toBe('group');
    expect(to('The group will called as 5 to 1 and add Aman drug and Tanishq in it', 'group')).toBe('group');
    // …unless it's plainly something else.
    expect(to('how much do I owe', 'spend')).toBe('balance');
    expect(to('how much do I owe', 'group')).toBe('balance');
    expect(to('Priya paid me 500', 'spend')).toBe('settle');
    expect(to('cancel', 'group')).toBe('cancel');
    expect(to('dinner 500 with Aman', 'settle')).toBe('spend');
    // A question it has no answer for isn't a group's name: it's asked again.
    expect(to('what is the weather', 'group')).not.toBe('group');
  });

  it('keeps a group out of a spend’s words only when something is left to be what it was for', () => {
    const { known } = setup();
    expect(route('Goa trip dinner 900', known)).toMatchObject({ to: 'spend', text: 'dinner 900', group: { name: 'Goa trip' } });
    expect(route('dinner 900 in Goa with Aman', known)).toMatchObject({ to: 'spend', text: 'dinner 900 with Aman', group: { name: 'Goa trip' } });
    // In a group called Dinner, "dinner 900" is still dinner.
    const dinner = { ...known, groups: [...known.groups, { ...known.groups[0], id: 'g-dinner', name: 'Dinner' }] };
    expect(route('dinner 900 with Aman', dinner)).toEqual({ to: 'spend', text: 'dinner 900 with Aman' });
  });

  it('never takes what didn’t happen for a spend or a payment', () => {
    const { to } = setup();
    for (const text of ['I can’t pay Aman 500', 'Aman didn’t pay me 500', 'Priya has not paid me', 'I did not spend 500 on dinner', 'I cant add split']) {
      expect([text, to(text)]).toEqual([text, 'help']);
      expect([text, to(text, 'spend')]).toEqual([text, 'help']);
      expect([text, to(text, 'settle')]).toEqual([text, 'help']);
    }
    // Asked, it's still a question; and "but not Om" is who's left out.
    expect(to('who hasn’t paid me')).toBe('balance');
    expect(to('pizza 800 with everyone but not Om in Goa trip')).toBe('spend');
  });

  it('never takes a question for a spend, even one with a number or a spend’s words in it', () => {
    const { to } = setup();
    for (const text of ['last 3 expenses in Goa trip', 'what did we spend on food', 'how many expenses are there', 'what was the bill', 'is there a split for the cab']) {
      expect([text, to(text)]).not.toEqual([text, 'spend']);
      expect([text, to(text, 'spend')]).not.toEqual([text, 'spend']);
    }
  });
});

describe('POST /assistant/ask: questions', () => {
  it('says what’s owed, each way', async () => {
    const { say } = setup();
    expect(await say('how much do I owe overall')).toEqual({
      kind: 'done',
      say: 'You owe ₹3,100 in all. You owe Om ₹1,700 in Goa trip. You owe Aman ₹1,400 in Goa trip.',
      head: 'You owe ₹3,100 in all.',
      more: ['You owe Om ₹1,700 in Goa trip', 'You owe Aman ₹1,400 in Goa trip'],
    });
    expect((await say('who owes me')).say).toBe('You’re owed ₹2,400 in all. Om owes you ₹1,200 in Flat 4B. Priya owes you ₹1,200 in Flat 4B.');
    expect((await say('what does Aman owe me')).say).toBe('You owe Aman ₹1,400 in Goa trip.');
    expect((await say('balance with Om')).say).toBe('You owe Om ₹1,700 in Goa trip. Om owes you ₹1,200 in Flat 4B.');
    expect((await say('what’s the balance in Flat 4B')).say).toBe('In Flat 4B: Om owes you ₹1,200. Priya owes you ₹1,200.');
    expect((await say('do I owe anyone in Flat 4B')).say).toBe('You don’t owe anyone in Flat 4B. You’re owed ₹2,400.');
    expect((await say('who owes whom in Goa trip')).say).toBe('In Goa trip: Priya owes Aman ₹4,300. You owe Om ₹1,700. You owe Aman ₹1,400.');
  });

  it('gives the total to say, apart from what it’s made of, which is shown', async () => {
    const { say, turn, reply, call } = setup();
    // Everything: the total each way, then every debt a line, the biggest first. `say` is still the whole of it.
    const all = {
      kind: 'done',
      say: 'You’re owed ₹2,400, and you owe ₹3,100. You owe Om ₹1,700 in Goa trip. You owe Aman ₹1,400 in Goa trip. Om owes you ₹1,200 in Flat 4B. And 1 more in Sattle.',
      head: 'You’re owed ₹2,400, and you owe ₹3,100.',
      more: ['You owe Om ₹1,700 in Goa trip', 'You owe Aman ₹1,400 in Goa trip', 'Om owes you ₹1,200 in Flat 4B', 'Priya owes you ₹1,200 in Flat 4B'],
    };
    expect(await turn({ topic: 'balance' })).toEqual(all);
    // The route the Check Balances action asks.
    expect((await call('GET', '/assistant/balance')).body).toEqual(all);
    // One group: its total, and the lines without its name.
    expect((await call('GET', '/assistant/balance?group=g-flat')).body).toEqual({
      kind: 'done',
      say: 'In Flat 4B: Om owes you ₹1,200. Priya owes you ₹1,200.',
      head: 'In Flat 4B, you’re owed ₹2,400.',
      more: ['Om owes you ₹1,200', 'Priya owes you ₹1,200'],
      groupId: 'g-flat',
    });
    expect(await say('who owes me')).toMatchObject({ head: 'You’re owed ₹2,400 in all.', more: ['Om owes you ₹1,200 in Flat 4B', 'Priya owes you ₹1,200 in Flat 4B'] });

    // One debt is still a total and a line: what Om saw was "You're owed ₹970. Aman owes you ₹970 in 521", all of it read out.
    const sure = await say('make a group called Duo with Zed');
    await reply(sure, { confirmed: true });
    expect((await say('lunch 600 in Duo with Zed')).say).toMatch(/^Added ₹600 for Lunch to Duo/);
    expect(await say('how much am I owed in Duo')).toMatchObject({ say: 'Zed owes you ₹300 in Duo.', head: 'You’re owed ₹300 in Duo.', more: ['Zed owes you ₹300'] });
    expect(await say('balance in Duo')).toMatchObject({ say: 'In Duo: Zed owes you ₹300.', head: 'In Duo, you’re owed ₹300.', more: ['Zed owes you ₹300'] });

    // A sentence that is the whole answer has nothing to show apart.
    for (const whole of ['balance with Aman', 'how much do I owe Om and Aman', 'do I owe anyone in Flat 4B', 'who is in Goa trip']) {
      const a = await say(whole);
      expect(a.kind).toBe('done');
      expect(a).not.toHaveProperty('head');
      expect(a).not.toHaveProperty('more');
    }
  });

  it('says where things stand with each of the people named', async () => {
    const { say } = setup();
    expect((await say('how much do I owe Om and Aman')).say).toBe('You owe Om ₹1,700 in Goa trip. Om owes you ₹1,200 in Flat 4B. You owe Aman ₹1,400 in Goa trip.');
  });

  it('says who and what is where', async () => {
    const { say } = setup();
    expect((await say('what groups am I in')).say).toBe('You’re in 2 groups: Goa trip and Flat 4B.');
    expect((await say('who is in Goa trip')).say).toBe('Goa trip has 4 people: you, Om, Aman and Priya.');
    expect((await say('is Aman in Flat 4B')).say).toBe('No, there’s no Aman in Flat 4B. It has you, Om and Priya.');
    expect((await say('is Priya part of Goa trip')).say).toBe('Yes, Priya is in Goa trip.');
    expect((await say('what currency is Goa trip')).say).toBe('Goa trip is kept in rupees. A group’s currency is set when it’s made.');
    expect((await say('what is my default group')).say).toBe('You don’t have a default group. Say “make Goa trip my default group” to pick one.');
  });

  it('says what was spent, by whom and on what', async () => {
    const { say } = setup();
    expect((await say('how much did we spend in Goa trip')).say).toBe(
      'Goa trip has spent ₹25,200 together, over 4 spends. Your share is ₹6,300, and you paid ₹3,200.'
    );
    expect((await say('what’s the total')).say).toBe('₹28,800 was spent, over 5 spends. Your share is ₹7,500, and you paid ₹6,800.');
    expect((await say('how much did we spend on dinner')).say).toBe('₹8,000 was spent on dinner, over 1 spend. Your share is ₹2,000, and you paid ₹0.');
    expect((await say('what did we spend on food')).say).toBe('Nothing was spent on food.');
    expect((await say('who paid the most in Goa trip')).say).toBe('Aman paid the most in Goa trip: ₹12,000. Then Om ₹8,000, you ₹3,200 and Priya ₹2,000.');
    expect((await say('how much did Aman pay')).say).toBe('Aman paid ₹12,000, over 1 spend: Villa, two nights.');
    expect((await say('how much did Rohan pay')).say).toMatch(/^I couldn’t find Rohan in any of your groups\./);
    expect((await say('what’s the biggest expense')).say).toMatch(/^The biggest spend was ₹12,000 for Villa, two nights in Goa trip, paid by Aman on \d+ \w+( \d{4})?\.$/);
    expect((await say('how much was the dinner')).say).toMatch(
      /^Dinner at Thalassa in Goa trip was ₹8,000, paid by Om on \d+ \w+( \d{4})?, split between you, Om, Aman and Priya\.$/
    );
    expect((await say('how much is the rent')).say).toMatch(/^Scooter rental in Goa trip was ₹3,200, paid by you /);
    expect((await say('how much was the pizza')).say).toBe('I couldn’t find a spend for “pizza”.');
    expect((await say('last 3 expenses in Goa trip')).say).toMatch(/^The last 3 in Goa trip: ₹3,200 for Scooter rental, on \d+ \w+( \d{4})?\. ₹8,000 for /);
    expect((await say('what was my last expense')).say).toMatch(/^The last spend was ₹3,600 for Electricity, August in Flat 4B, paid by you, on \d+ \w+( \d{4})?\.$/);
  });

  it('says what was paid between two people, and where they stand now', async () => {
    const { say } = setup();
    expect((await say('did Priya pay me')).say).toBe('There’s no payment between you and Priya yet. Priya owes you ₹1,200 in Flat 4B.');
    expect((await say('recent payments')).say).toBe('No payments have been made yet.');
    await say('Priya paid me 500');
    expect((await say('did Priya pay me')).say).toBe('Priya paid you ₹500 in Flat 4B, today. Priya owes you ₹700 in Flat 4B.');
    expect((await say('recent payments')).say).toBe('The last payment: Priya paid you ₹500 in Flat 4B, today.');
  });

  it('answers about someone, or a group, when that’s all it can make of the question', async () => {
    const { say } = setup();
    expect((await say('what about Aman')).say).toBe('You owe Aman ₹1,400 in Goa trip.');
    expect((await say('what was the villa')).say).toMatch(/^Villa, two nights in Goa trip was ₹12,000/);
    expect((await say('what is the weather')).say).toMatch(/^I didn’t get that\./);
    expect((await say('Priya')).say).toBe('Priya owes you ₹1,200 in Flat 4B.');
    expect((await say('how is Goa trip')).say).toBe(
      'Goa trip has spent ₹25,200 together, over 4 spends. Your share is ₹6,300, and you paid ₹3,200. In Goa trip: You owe Aman ₹1,400. You owe Om ₹1,700.'
    );
  });

  it('counts days where the speaker is', () => {
    const { ctx } = setup();
    const villa = ctx.repo.expenses('g-goa').find((e) => e.description.startsWith('Villa'))!;
    const at = new Date(villa.createdAt);
    const dayAfter = new Date(at.getTime() + 24 * 3600 * 1000);
    const said = (text: string, now: Date) => ask(ctx, 'u-yash', { text, tz: 'Asia/Kolkata' }, now).say;
    expect(said('how much did we spend today', at)).toBe('Today, ₹12,000 was spent, over 1 spend. Your share is ₹3,000, and you paid ₹0.');
    expect(said('what did we spend yesterday', dayAfter)).toBe('Yesterday, ₹12,000 was spent, over 1 spend. Your share is ₹3,000, and you paid ₹0.');
    expect(said('expenses in the last 2 days', dayAfter)).toBe('In the last 2 days, ₹22,000 was spent, over 3 spends. Your share is ₹5,500, and you paid ₹0.');
    expect(said('what did we spend yesterday', at)).toBe('Nothing was spent yesterday.');
  });

  it('answers each topic a phrase can name, without a word said', async () => {
    const { turn } = setup();
    for (const topic of TOPICS) {
      const a = await turn({ topic });
      // Nothing of Yash's to take back in the seeded account: "undo_last_spend" says so.
      expect([topic, a.kind]).toEqual([topic, topic === 'help' ? 'ask' : topic === 'set_default_group' ? 'choose_group' : 'done']);
      expect(a.say.length).toBeGreaterThan(10);
    }
    expect((await turn({ topic: 'owe' })).say).toBe('You owe ₹3,100 in all. You owe Om ₹1,700 in Goa trip. You owe Aman ₹1,400 in Goa trip.');
    expect((await turn({ topic: 'groups' })).say).toBe('You’re in 2 groups: Goa trip and Flat 4B.');
    expect(await turn({ topic: 'set_default_group' })).toMatchObject({ kind: 'choose_group', say: 'Which group should be your default?' });
  });

  it('never saves a question as a spend', async () => {
    const { say, everySpend } = setup();
    const before = (await everySpend()).length;
    for (const text of ['last 3 expenses in Goa trip', 'what did we spend on food', 'how many expenses are there in Goa trip', 'what is 2 plus 2', 'how much is 500 dollars']) {
      await say(text);
      await say(text, { hint: 'spend' });
    }
    expect((await everySpend()).length).toBe(before);
  });
});

describe('POST /assistant/ask: a spend', () => {
  it('adds it at once from one sentence, whichever phrase started it', async () => {
    const { say, newest } = setup();
    expect(await say('dinner 500 with Aman')).toMatchObject({ kind: 'done', say: 'Added ₹500 for Dinner to Goa trip, split between you and Aman, ₹250 each.' });
    // What Om said at "What did you spend, and who's it split with?".
    expect((await say('dinner 500 with Aman and split equally', { hint: 'spend' })).say).toBe(
      'Added ₹500 for Dinner to Goa trip, split between you and Aman, ₹250 each.'
    );
    expect((await say('Can you add an expense of 500 for groceries in Flat 4B', { hint: 'group' })).say).toBe(
      'Added ₹500 for Groceries to Flat 4B, split between you, Om and Priya.'
    );
    expect((await newest('g-flat')).description).toBe('Groceries');
  });

  it('reads who paid, who’s left out, and a number in words', async () => {
    const { say } = setup();
    // Aman is only in Goa trip, so the group needn't be asked.
    expect((await say('Aman paid 1200 for cab')).say).toBe('Added ₹1,200 for Cab to Goa trip, paid by Aman, split between all 4 of you, ₹300 each.');
    expect((await say('we spent two thousand on petrol in Goa trip')).say).toBe('Added ₹2,000 for Petrol to Goa trip, split between all 4 of you, ₹500 each.');
    expect((await say('pizza 800 in Goa trip everyone except Om')).say).toBe('Added ₹800 for Pizza to Goa trip, split between you, Aman and Priya.');
    expect((await say('momos 400 in Goa trip except Aman and Priya')).say).toBe('Added ₹400 for Momos to Goa trip, split between you and Om, ₹200 each.');
    expect((await say('600 for movie tickets paid by me with Priya in flat 4b')).say).toBe(
      'Added ₹600 for Movie tickets to Flat 4B, split between you and Priya, ₹300 each.'
    );
  });

  it('asks for the amount, then adds it', async () => {
    const { say, reply } = setup();
    const q = await say('split dinner with Aman');
    expect(q).toMatchObject({ kind: 'ask', field: 'amount', expects: 'amount', say: 'How much was it?' });
    expect((await reply(q, { amount: 600 })).say).toBe('Added ₹600 for Dinner to Goa trip, split between you and Aman, ₹300 each.');
    // The amount can come as words too, where the client can only listen.
    const again = await say('had lunch with Aman');
    expect((await reply(again, { text: 'six hundred and fifty rupees' })).say).toBe('Added ₹650 for Lunch to Goa trip, split between you and Aman, ₹325 each.');
  });

  it('asks what it was for, then which group, then adds it', async () => {
    const { say, reply } = setup();
    const what = await say('500');
    expect(what).toMatchObject({ kind: 'ask', field: 'description', expects: 'text', say: 'What was it for?' });
    const which = await reply(what, { text: 'cab to the airport' });
    expect(which).toMatchObject({ kind: 'choose_group', reason: 'no_default' });
    expect((await reply(which, { groupId: 'g-flat' })).say).toBe('Added ₹500 for Cab to the airport to Flat 4B, split between you, Om and Priya.');
  });

  it('hears who it’s with, and the group, in the reply to what it was for', async () => {
    const { say, reply } = setup();
    expect((await reply(await say('add 700'), { text: 'for the cab with Aman' })).say).toBe('Added ₹700 for Cab to Goa trip, split between you and Aman, ₹350 each.');
    expect((await reply(await say('500'), { text: 'it was dinner with Priya in Flat 4B' })).say).toBe('Added ₹500 for Dinner to Flat 4B, split between you and Priya, ₹250 each.');
  });

  it('keeps a word or two it couldn’t follow as what the spend was for, when an amount comes next', async () => {
    const { say, reply } = setup();
    const didnt = await say('dinner');
    expect(didnt).toMatchObject({ kind: 'ask', field: 'request' });
    expect((await reply(didnt, { text: '500 with Aman' })).say).toBe('Added ₹500 for Dinner to Goa trip, split between you and Aman, ₹250 each.');
    // What's said next has its own words for it: those win.
    expect((await reply(await say('blah'), { text: 'lunch 300 with Aman' })).say).toBe('Added ₹300 for Lunch to Goa trip, split between you and Aman, ₹150 each.');
  });

  it('takes a group named without "in", at the start or the end', async () => {
    const { say } = setup();
    expect((await say('Goa trip dinner 900')).say).toBe('Added ₹900 for Dinner to Goa trip, split between all 4 of you, ₹225 each.');
    expect((await say('wifi 999 flat 4b')).say).toBe('Added ₹999 for Wifi to Flat 4B, split between you, Om and Priya, ₹333 each.');
    expect((await say('dinner 900 in Goa with Aman')).say).toBe('Added ₹900 for Dinner to Goa trip, split between you and Aman, ₹450 each.');
  });

  it('takes someone named last, with no "with", as who it’s split with', async () => {
    const { say, reply } = setup();
    expect((await say('dinner 500 Aman')).say).toBe('Added ₹500 for Dinner to Goa trip, split between you and Aman, ₹250 each.');
    // After "for", the name is part of what it was for.
    expect((await say('gift for Aman 500 in Goa trip')).say).toBe('Added ₹500 for Gift for Aman to Goa trip, split between all 4 of you, ₹125 each.');
    // Only a name at the spend's phrase: the amount and what it was for are asked, and the name is kept.
    const much = await say('Aman', { hint: 'spend' });
    const what = await reply(much, { amount: 300 });
    expect(what).toMatchObject({ kind: 'ask', field: 'description' });
    expect((await reply(what, { text: 'coffee' })).say).toBe('Added ₹300 for Coffee to Goa trip, split between you and Aman, ₹150 each.');
  });

  it('reads "Aman and I", and names said with no commas between them', async () => {
    const { say } = setup();
    expect((await say('Aman and I had lunch for 640')).say).toBe('Added ₹640 for Lunch to Goa trip, split between you and Aman, ₹320 each.');
    expect((await say('split 900 between me Om and Priya for pizza in Flat 4B')).say).toBe('Added ₹900 for Pizza to Flat 4B, split between you, Om and Priya, ₹300 each.');
    const which = await say('dinner 900 with Rohan Sneha and Kabir');
    expect(which).toMatchObject({ kind: 'choose_group', reason: 'none', newGroup: 'Rohan, Sneha and Kabir' });
  });

  it('keeps money lent or borrowed as a spend that’s all one side’s', async () => {
    const { say, reply, newest } = setup();
    expect((await say('Aman owes me 500 for lunch')).say).toBe('Added ₹500 for Lunch to Goa trip, all on Aman.');
    const lunch = await newest('g-goa');
    expect(lunch.parts.map((p) => p.memberId)).toEqual(['m-goa-aman']);
    expect((await say('I lent Aman 500')).say).toBe('Added ₹500 for Loan to Goa trip, all on Aman.');
    expect((await say('I owe Aman 300 for the cab')).say).toBe('Added ₹300 for Cab to Goa trip, paid by Aman, all yours.');
    expect((await say('Om and Priya owe me 300 each in Flat 4B')).say).toBe('Added ₹600 for Loan to Flat 4B, split between Om and Priya, ₹300 each.');
    // "We owe" is something shared that someone else paid for.
    expect((await say('we owe Aman 2000 for the villa')).say).toBe('Added ₹2,000 for Villa to Goa trip, paid by Aman, split between all 4 of you, ₹500 each.');
    // The same at the payment's phrase: it's a debt, not one paid off.
    expect((await say('Aman owes me 500', { hint: 'settle' })).say).toBe('Added ₹500 for Loan to Goa trip, all on Aman.');
    // Someone new is checked first, as ever.
    const which = await say('Rohan owes me 400');
    const sure = await reply(which, { groupId: 'g-goa' });
    expect(sure).toMatchObject({ kind: 'confirm', say: 'Add Rohan to Goa trip, and ₹400 for Loan, all on Rohan?' });
    // And asked, it's a question.
    expect((await setup().say('how much does Aman owe me')).say).toBe('You owe Aman ₹1,400 in Goa trip.');
  });

  it('asks the amount again when the reply is zero', async () => {
    const { say, reply } = setup();
    const much = await say('dinner with Aman');
    const again = await reply(much, { amount: 0 });
    expect(again).toMatchObject({ kind: 'ask', field: 'amount', expects: 'amount' });
    expect((await reply(again, { amount: 300 })).say).toBe('Added ₹300 for Dinner to Goa trip, split between you and Aman, ₹150 each.');
  });

  it('starts from the phrase’s own question when nothing was said yet', async () => {
    const { turn, reply } = setup();
    const q = await turn({ hint: 'spend' });
    expect(q).toMatchObject({ kind: 'ask', field: 'request', expects: 'text', say: 'What did you spend, and who’s it split with?' });
    expect((await reply(q, { text: 'chai 90 with Om in Flat 4B' })).say).toBe('Added ₹90 for Chai to Flat 4B, split between you and Om, ₹45 each.');
    // "Add an expense", said to Ask Sattle, is the same question.
    expect(await turn({ text: 'add an expense' })).toMatchObject({ kind: 'ask', field: 'request', say: 'What did you spend, and who’s it split with?' });
  });

  it('uses what a shortcut was set up with: the group, the amount, what it was for', async () => {
    const { say } = setup();
    expect((await say('with Priya', { hint: 'spend', groupId: 'g-flat', amount: 450, description: 'Milk and eggs' })).say).toBe(
      'Added ₹450 for Milk and eggs to Flat 4B, split between you and Priya, ₹225 each.'
    );
    expect((await say('settle up', { hint: 'settle', person: 'Priya', amount: 300 })).say).toMatch(/^Marked in Flat 4B: Priya paid you ₹300\./);
    // A group that isn't the speaker's is refused in a sentence.
    expect(await say('chai 90', { hint: 'spend', groupId: 'g-nope' })).toMatchObject({ kind: 'done' });
  });

  it('offers a new group for someone who’s in none, and checks before making it', async () => {
    const { say, reply, groups } = setup();
    const which = await say('dinner 900 with Rohan');
    expect(which).toMatchObject({ kind: 'choose_group', reason: 'none', newGroup: 'Rohan' });
    const sure = await reply(which, { newGroup: true });
    expect(sure).toMatchObject({ kind: 'confirm', action: 'add', say: 'Make a new group, Rohan, and add ₹900 for Dinner, split between you and Rohan?' });
    expect((await groups()).length).toBe(2);
    expect((await reply(sure, { confirmed: true })).kind).toBe('done');
    expect((await groups()).map((g) => g.name)).toContain('Rohan');
  });

  it('changes nothing when the answer is no', async () => {
    const { say, reply, members } = setup();
    const which = await say('dinner 900 with Rohan');
    const sure = await reply(which, { groupId: 'g-goa' });
    expect(sure).toMatchObject({ kind: 'confirm', say: 'Add Rohan to Goa trip, and ₹900 for Dinner, split between you and Rohan?' });
    expect(await reply(sure, { confirmed: false })).toEqual({ kind: 'done', say: 'Okay, nothing changed.' });
    expect((await members('g-goa')).map((m) => m.displayName)).not.toContain('Rohan');
  });

  it('says whoever paid isn’t in a group before asking which group', async () => {
    const { say } = setup();
    const a = await say('Rohan paid 500 for cab');
    expect(a).toMatchObject({ kind: 'ask', field: 'request' });
    expect(a.say).toBe('I couldn’t find Rohan in any of your groups. Say “add Rohan to Goa trip” first, then the spend. Say it again, or say cancel.');
  });

  it('removes the last spend once it’s checked', async () => {
    const { say, turn, reply, expenses } = setup();
    await say('dinner 500 with Aman');
    const before = (await expenses('g-goa')).length;
    const sure = await say('undo');
    expect(sure).toMatchObject({ kind: 'confirm', action: 'remove', say: 'Remove ₹500 for Dinner from Goa trip?' });
    // "Remove my last spend in Sattle": the same, with no words said.
    expect(await turn({ topic: 'undo_last_spend' })).toMatchObject({ kind: 'confirm', action: 'remove', say: 'Remove ₹500 for Dinner from Goa trip?' });
    expect((await reply(sure, { confirmed: true })).kind).toBe('done');
    expect((await expenses('g-goa')).length).toBe(before - 1);
  });
});

describe('POST /assistant/ask: a payment', () => {
  it('marks it at once', async () => {
    const { say } = setup();
    expect((await say('Priya paid me 500')).say).toBe('Marked in Flat 4B: Priya paid you ₹500. Priya still owes you ₹700 there. You can undo it in Sattle.');
    expect((await say('I paid Aman 400')).say).toBe('Marked in Goa trip: you paid Aman ₹400. You still owe Aman ₹1,000 there. You can undo it in Sattle.');
    expect((await say('settle up with Aman')).say).toBe('Marked in Goa trip: you paid Aman ₹1,000. You’re settled up with Aman there. You can undo it in Sattle.');
  });

  it('asks who paid whom at its own phrase, and takes a name alone as that person', async () => {
    const { turn, say, reply } = setup();
    const q = await turn({ hint: 'settle' });
    expect(q.say).toBe('Who paid whom, and how much?');
    expect((await reply(q, { text: 'Priya paid me 200' })).say).toMatch(/^Marked in Flat 4B: Priya paid you ₹200\./);
    expect((await say('mark a payment')).say).toBe('Who paid whom, and how much?');
    // Om is owed in one group and owes in the other: which is asked.
    const which = await say('Om', { hint: 'settle' });
    expect(which).toMatchObject({ kind: 'choose_group', say: 'You owe Om ₹1,700 in Goa trip. Om owes you ₹1,200 in Flat 4B. Which group?' });
    expect((await reply(which, { groupId: 'g-goa' })).say).toMatch(/^Marked in Goa trip: you paid Om ₹1,700\./);
  });

  it('reads a payment however it’s said', async () => {
    const said: [string, string][] = [
      ['I sent 500 to Aman', 'Marked in Goa trip: you paid Aman ₹500. You still owe Aman ₹900 there. You can undo it in Sattle.'],
      ['I’ve paid Om 200', 'Marked in Goa trip: you paid Om ₹200. You still owe Om ₹1,500 there. You can undo it in Sattle.'],
      ['I transferred 1000 to Om', 'Marked in Goa trip: you paid Om ₹1,000. You still owe Om ₹700 there. You can undo it in Sattle.'],
      ['Priya has already paid me 500', 'Marked in Flat 4B: Priya paid you ₹500. Priya still owes you ₹700 there. You can undo it in Sattle.'],
      ['Priya gave 500 to me', 'Marked in Flat 4B: Priya paid you ₹500. Priya still owes you ₹700 there. You can undo it in Sattle.'],
      ['got it back from Priya', 'Marked in Flat 4B: Priya paid you ₹1,200. You’re settled up with Priya there. You can undo it in Sattle.'],
      ['clear my dues with Aman', 'Marked in Goa trip: you paid Aman ₹1,400. You’re settled up with Aman there. You can undo it in Sattle.'],
      ['Aman has paid me', 'Aman doesn’t owe you anything.'],
    ];
    for (const [text, expected] of said) {
      const { say } = setup();
      expect((await say(text)).say, text).toBe(expected);
    }
  });

  it('takes the group named with a payment', async () => {
    const { say, reply } = setup();
    // Debts with Om are in both groups: named, it isn't asked.
    const which = await say('settle up with Om');
    expect(which).toMatchObject({ kind: 'choose_group', reason: 'several' });
    expect((await reply(which, { groupId: 'g-goa' })).say).toMatch(/^Marked in Goa trip: you paid Om ₹1,700\./);
    expect((await setup().say('settle up with Om in Goa trip')).say).toMatch(/^Marked in Goa trip: you paid Om ₹1,700\./);
  });

  it('adds a spend said at the payment’s phrase, and still marks a payment there', async () => {
    const { say } = setup();
    expect((await say('dinner 500 with Aman', { hint: 'settle' })).say).toBe('Added ₹500 for Dinner to Goa trip, split between you and Aman, ₹250 each.');
    expect((await say('500 with Aman', { hint: 'settle' })).say).toMatch(/^Marked in Goa trip: you paid Aman ₹500\./);
    expect((await say('settle with Aman 500', { hint: 'settle' })).say).toMatch(/^Marked in Goa trip: you paid Aman ₹500\./);
  });

  it('says what a rule refuses, as a sentence and not an error', async () => {
    const { say } = setup();
    expect(await say('Om gave me 200')).toEqual({
      kind: 'done',
      say: 'A Lightning payment for this is under way. Wait for it to finish or its invoice to expire, then try again.',
    });
    expect((await say('Priya paid me 5000')).say).toBe('That’s more than is owed. Priya owes you ₹1,200 in Flat 4B. Say it again, or say cancel.');
  });
});

describe('POST /assistant/ask: groups and who’s in them', () => {
  it('makes a group from a whole sentence, once it’s checked', async () => {
    const { say, reply, groups, members } = setup();
    // What Om said at "What's the group called, and who's in it?".
    // Three names with no comma between them, as dictation writes a list said aloud.
    const sure = await say('The group will called as 5 to 1 and add Aman dhruv and Tanishq in it', { hint: 'group' });
    expect(sure).toMatchObject({ kind: 'confirm', action: 'make', say: 'Make a group called 5 to 1, with you, Aman, Dhruv and Tanishq?' });
    expect((await groups()).length).toBe(2);
    const made = await reply(sure, { confirmed: true });
    expect(made).toMatchObject({ kind: 'done', say: 'Made 5 to 1 with you, Aman, Dhruv and Tanishq.' });
    const g = (await groups()).find((x) => x.name === '5 to 1')!;
    expect((await members(g.id)).map((m) => m.displayName).sort()).toEqual(['Aman', 'Dhruv', 'Tanishq', 'Yash']);
  });

  it('makes one from the same sentence with no phrase before it, and from other ways of saying it', async () => {
    const { say } = setup();
    expect((await say('The group will called as 5 to 1 and add Aman and Tanishq')).say).toBe('Make a group called 5 to 1, with you, Aman and Tanishq?');
    expect((await say('make a new group for the Manali trip with Rohan')).say).toBe('Make a group called Manali trip, with you and Rohan?');
    expect((await say('Lunch gang, people are Rohan and Sneha', { hint: 'group' })).say).toBe('Make a group called Lunch gang, with you, Rohan and Sneha?');
    // Whole names stay whole: on their own, or when everyone named has one.
    expect((await say('create a group called Pune with Rohan Mehta and Kabir Singh')).say).toBe('Make a group called Pune, with you, Rohan Mehta and Kabir Singh?');
    expect((await say('create a group called Verma house with Aman Verma')).say).toBe('Make a group called Verma house, with you and Aman Verma?');
  });

  it('answers a question asked where the name was wanted, and makes nothing', async () => {
    const { say, reply, groups } = setup();
    const name = await say('make a group');
    expect((await reply(name, { text: 'who owes me' })).say).toMatch(/^You’re owed ₹2,400 in all\./);
    expect(await reply(await say('make a group'), { text: 'what is the weather' })).toMatchObject({ kind: 'ask', field: 'request' });
    expect(await say('what is the weather', { hint: 'group' })).toMatchObject({ kind: 'ask', field: 'request' });
    expect((await groups()).length).toBe(2);
  });

  it('asks for the name when there’s none, and again when it’s a sentence', async () => {
    const { say, reply, groups } = setup();
    const name = await say('create a group');
    expect(name).toMatchObject({ kind: 'ask', field: 'name', say: 'What should the group be called?' });
    const long = await reply(name, { text: 'well I think we should name it something nice like the weekend people' });
    expect(long).toMatchObject({ kind: 'ask', field: 'name', say: 'That’s long for a name. What should the group be called? Just the name.' });
    const sure = await reply(long, { text: 'Weekend plans with Aman' });
    expect(sure.say).toBe('Make a group called Weekend plans, with you and Aman?');
    expect((await reply(sure, { confirmed: true })).say).toBe('Made Weekend plans with you and Aman.');
    expect((await groups()).map((g) => g.name)).toContain('Weekend plans');
  });

  it('takes anything that isn’t a question as the name at its own phrase', async () => {
    const { say, reply } = setup();
    const who = await say('Monthly expenses', { hint: 'group' });
    expect(who).toMatchObject({ kind: 'ask', field: 'people', say: 'Who’s in Monthly expenses? Say their names, or “just me”.' });
    const sure = await reply(who, { text: 'just me' });
    expect(sure.say).toBe('Make a group called Monthly expenses, with only you in it?');
    expect((await reply(sure, { confirmed: true })).say).toBe(
      'Made Monthly expenses, with only you in it for now. To put people in it, say “Add someone to a group in Sattle”.'
    );
    const another = await say('Goa trip', { hint: 'group' });
    expect(another.say).toBe('You already have a group called Goa trip. Who’s in the new one? Say their names, or “just me”.');
    expect((await reply(another, { text: 'Riya' })).say).toBe('You already have a group called Goa trip. Make another, with you and Riya?');
  });

  it('asks who’s in a group named with nobody, and makes it once that’s said and checked', async () => {
    const { say, turn, reply, groups, members } = setup();
    // What Om said: "Make a group in Sattle called 508". A number is a name here.
    for (const first of [{ text: '508', hint: 'group' as const }, { text: 'Make a group in Sattle called 508' }, { text: 'called 508', hint: 'group' as const }]) {
      expect(await turn(first)).toMatchObject({ kind: 'ask', field: 'people', say: 'Who’s in 508? Say their names, or “just me”.' });
    }
    const who = await say('Make a group in Sattle called 508');
    const sure = await reply(who, { text: 'it’s Aman, riya and me' });
    expect(sure).toMatchObject({ kind: 'confirm', action: 'make', say: 'Make a group called 508, with you, Aman and Riya?' });
    expect((await groups()).length).toBe(2);
    expect((await reply(sure, { confirmed: true })).say).toBe('Made 508 with you, Aman and Riya.');
    const g = (await groups()).find((x) => x.name === '508')!;
    expect((await members(g.id)).map((m) => m.displayName).sort()).toEqual(['Aman', 'Riya', 'Yash']);

    // Asked the name first, then who.
    const name = await say('make a group');
    const then = await reply(name, { text: '509' });
    expect(then.say).toBe('Who’s in 509? Say their names, or “just me”.');
    expect((await reply(then, { text: 'Tanish' })).say).toBe('Make a group called 509, with you and Tanish?');
    // Nobody asked twice: the names came with the name.
    expect((await reply(name, { text: '509 with Tanish' })).say).toBe('Make a group called 509, with you and Tanish?');
  });

  it('takes “just me” for who’s in it, however it’s said, and “none” isn’t cancel there', async () => {
    const { say, reply, groups } = setup();
    for (const alone of ['just me', 'Only me.', 'nobody yet', 'no one else', 'none', 'skip', 'it’s just me for now', 'I’ll add them later']) {
      const sure = await reply(await say('make a group called 508'), { text: alone });
      expect(sure, alone).toMatchObject({ kind: 'confirm', say: 'Make a group called 508, with only you in it?' });
    }
    // Said with the name, it isn't asked, and isn't part of the name.
    expect((await say('make a group called Solo with just me')).say).toBe('Make a group called Solo, with only you in it?');
    expect((await say('make a group called Solo just for me')).say).toBe('Make a group called Solo, with only you in it?');
    // Cancel still is.
    for (const stop of ['cancel', 'never mind', 'no']) {
      expect(await reply(await say('make a group called 508'), { text: stop })).toEqual({ kind: 'done', say: 'Okay, nothing changed.' });
    }
    expect((await groups()).length).toBe(2);
  });

  it('asks who again for what isn’t a name, and follows anything else said there', async () => {
    const { say, reply, groups } = setup();
    const who = await say('make a group called 508');
    for (const lost of ['hmm', 'what', 'two people', 'my flatmates', 'everyone']) {
      expect(await reply(who, { text: lost }), lost).toMatchObject({ kind: 'ask', field: 'people', say: 'Who’s in 508? Say their names, or “just me”.' });
    }
    // Twice, then it stops asking.
    const again = await reply(who, { text: 'hmm' });
    const third = await reply(again, { text: 'hmm' });
    expect(await reply(third, { text: 'hmm' })).toEqual({ kind: 'done', say: 'I didn’t catch that. You can do it in Sattle.' });
    // A question is answered, and the group is left.
    expect((await reply(who, { text: 'who owes me' })).say).toMatch(/^You’re owed ₹2,400 in all\./);
    expect((await groups()).length).toBe(2);
  });

  it('adds someone to a group once it’s checked', async () => {
    const { say, reply, members } = setup();
    const sure = await say('add Rohan and Meera to Flat 4B');
    expect(sure).toMatchObject({ kind: 'confirm', action: 'add', say: 'Add Rohan and Meera to Flat 4B?' });
    expect((await reply(sure, { confirmed: true })).say).toBe('Added Rohan and Meera to Flat 4B.');
    expect((await members('g-flat')).map((m) => m.displayName)).toEqual(expect.arrayContaining(['Rohan', 'Meera']));
    expect((await say('add Aman to Goa trip')).say).toBe('Aman is already in Goa trip.');
  });

  it('asks who, and which group, when they aren’t said', async () => {
    const { say, reply } = setup();
    const who = await say('add a member');
    expect(who).toMatchObject({ kind: 'ask', field: 'person', say: 'Who should I add?' });
    const which = await reply(who, { text: 'Rohan' });
    expect(which).toMatchObject({ kind: 'choose_group', say: 'Which group should I add Rohan to?' });
    const sure = await reply(which, { groupId: 'g-goa' });
    expect(sure.say).toBe('Add Rohan to Goa trip?');
    expect((await reply(sure, { confirmed: true })).say).toBe('Added Rohan to Goa trip.');
  });

  it('takes a name written small, and a group heard a letter off', async () => {
    const { say } = setup();
    expect((await say('add tanish to goa trp')).say).toBe('Add Tanish to Goa trip?');
    expect((await say('add my friend Zoya to Flat 4B')).say).toBe('Add Zoya to Flat 4B?');
    expect((await say('add tanish and riya to Flat 4B')).say).toBe('Add Tanish and Riya to Flat 4B?');
    expect(await say('invite Tanish')).toMatchObject({ kind: 'choose_group', say: 'Which group should I add Tanish to?' });
    // Nobody's name: who, then.
    expect(await say('add him to Goa trip')).toMatchObject({ kind: 'ask', field: 'person', say: 'Who should I add to Goa trip?' });
    expect((await say('add dinner to Goa trip')).say).toBe('How much was it?');
  });

  it('adds to the group a phrase named, asking only who', async () => {
    const { turn, reply, to, members } = setup();
    // "Add someone to Flat 4B in Sattle": the group, and nothing said yet.
    const who = await turn({ hint: 'member', groupId: 'g-flat' });
    expect(who).toMatchObject({ kind: 'ask', field: 'person', say: 'Who should I add to Flat 4B?' });
    const sure = await reply(who, { text: 'tanish' });
    expect(sure).toMatchObject({ kind: 'confirm', action: 'add', say: 'Add Tanish to Flat 4B?' });
    expect((await reply(sure, { confirmed: true })).say).toBe('Added Tanish to Flat 4B.');
    expect((await members('g-flat')).map((m) => m.displayName)).toContain('Tanish');
    // Someone known, from "Add Aman to a group in Sattle", or said with the phrase.
    expect((await turn({ hint: 'member', text: 'Aman', groupId: 'g-flat' })).say).toBe('Add Aman to Flat 4B?');
    expect(await turn({ hint: 'member', text: 'Rohan' })).toMatchObject({ kind: 'choose_group', say: 'Which group should I add Rohan to?' });
    expect(to('Tanish and Riya to Flat 4B', 'member')).toBe('member');
    expect(to('how much do I owe', 'member')).toBe('balance');
    expect(to('dinner 500 with Aman', 'member')).toBe('spend');
  });

  it('hears the group with the name, and anything else said instead of a name', async () => {
    const { turn, reply } = setup();
    const who = await turn({ hint: 'member' });
    expect(who).toMatchObject({ kind: 'ask', field: 'person', say: 'Who should I add?' });
    expect((await reply(who, { text: 'Rohan to Flat 4B' })).say).toBe('Add Rohan to Flat 4B?');
    expect((await reply(who, { text: 'it’s Rohan and Meera, in Goa trip' })).say).toBe('Add Rohan and Meera to Goa trip?');
    expect((await reply(who, { text: 'how much do I owe' })).say).toMatch(/^You owe ₹3,100 in all\./);
    expect(await reply(who, { text: 'never mind' })).toEqual({ kind: 'done', say: 'Okay, nothing changed.' });
    // What isn't a name is asked again, then left for the app.
    const again = await reply(who, { text: 'hmm what' });
    expect(again).toMatchObject({ kind: 'ask', field: 'person', say: 'Who should I add?' });
    const third = await reply(again, { text: 'uh' });
    expect((await reply(third, { text: 'er' })).say).toBe('I didn’t catch that. You can do it in Sattle.');
  });

  it('takes only the group where who and which group were asked, and asks who', async () => {
    const { turn, reply, members } = setup();
    const who = await turn({ hint: 'member' });
    expect(who.say).toBe('Who should I add?');
    // The group alone isn't a question about the group: it's half the answer.
    const whom = await reply(who, { text: 'Goa trip' });
    expect(whom).toMatchObject({ kind: 'ask', field: 'person', say: 'Who should I add to Goa trip?' });
    // Another group said instead changes it, and neither was a go wasted.
    const other = await reply(whom, { text: 'to Flat 4B' });
    expect(other.say).toBe('Who should I add to Flat 4B?');
    const sure = await reply(other, { text: 'Tanish' });
    expect(sure.say).toBe('Add Tanish to Flat 4B?');
    await reply(sure, { confirmed: true });
    expect((await members('g-flat')).map((m) => m.displayName)).toContain('Tanish');
    // As the first words of the action, too.
    expect((await turn({ text: 'Flat 4B', hint: 'member' })).say).toBe('Who should I add to Flat 4B?');
  });

  it('takes a name that’s also an everyday word, and asks again when puzzled', async () => {
    const { say, turn, reply, to } = setup();
    const who = await turn({ hint: 'member', groupId: 'g-flat' });
    for (const name of ['Bill', 'Don', 'Guy']) expect((await reply(who, { text: name })).say, name).toBe(`Add ${name} to Flat 4B?`);
    for (const lost of ['what can I say', 'I don’t know', 'not sure', 'the guys']) {
      expect(await reply(who, { text: lost }), lost).toMatchObject({ kind: 'ask', field: 'person', say: 'Who should I add to Flat 4B?' });
    }
    // In a sentence, a capital is what tells Bill from the bill; a brand is a spend either way.
    expect((await say('Add Bill to Flat 4B')).say).toBe('Add Bill to Flat 4B?');
    for (const spend of ['add bill to Flat 4B', 'Add Uber to Goa trip', 'add Swiggy to Goa trip', 'add it to Goa trip', 'add it', 'add this']) expect(to(spend), spend).toBe('spend');
    // Someone not yet named is still someone.
    for (const someone of ['add him', 'add them', 'add him to Goa trip']) expect(to(someone), someone).toBe('member');
  });

  it('sets, says and clears the default group', async () => {
    const { say, reply } = setup();
    expect((await say('make Goa trip my default group')).say).toBe('Goa trip is your default group now. A spend that doesn’t name a group goes there.');
    expect((await say('what is my default group')).say).toBe('Goa trip is your default group: a spend that doesn’t name a group goes there.');
    expect((await say('uber 350')).say).toBe('Added ₹350 for Uber to Goa trip, split between all 4 of you, ₹87.50 each.');
    const which = await say('change my default group');
    expect(which).toMatchObject({ kind: 'choose_group', say: 'Which group should be your default?' });
    expect((await reply(which, { groupId: 'g-flat' })).say).toMatch(/^Flat 4B is your default group now\./);
    expect((await say('clear my default group')).say).toBe('You have no default group now. I’ll ask which group when it isn’t clear.');
  });
});

describe('POST /assistant/ask: what needs the app', () => {
  it('opens the app where it can, on the debt or the group meant', async () => {
    const { say } = setup();
    expect(await say('pay Om', { canOpen: true })).toEqual({ kind: 'open', open: 'pay', name: 'Om', say: 'Opening what you owe Om.' });
    expect(await say('open Goa trip', { canOpen: true })).toEqual({ kind: 'open', open: 'group', groupId: 'g-goa', say: 'Opening Goa trip.' });
    expect(await say('rename Goa trip', { canOpen: true })).toEqual({ kind: 'open', open: 'group', groupId: 'g-goa', say: 'That’s done in the app. Opening Goa trip.' });
    expect(await say('remind Aman to pay', { canOpen: true })).toEqual({ kind: 'open', open: 'app', say: 'That’s done in the app. Opening Sattle.' });
    expect(await say('open Sattle', { canOpen: true })).toEqual({ kind: 'open', open: 'app', say: 'Opening Sattle.' });
  });

  it('says so where it can’t open it', async () => {
    const { say } = setup();
    expect(await say('pay Om')).toMatchObject({ kind: 'done', say: 'You owe Om ₹1,700 in Goa trip. Om owes you ₹1,200 in Flat 4B. Say “Pay Om in Sattle” to pay it.' });
    expect(await say('rename Goa trip')).toEqual({ kind: 'done', say: 'That’s done in the app: open Sattle for it.' });
  });

  it('asks whom to pay when nobody is named', async () => {
    const { say, reply } = setup();
    const who = await say('pay', { canOpen: true });
    expect(who).toMatchObject({ kind: 'ask', field: 'person', say: 'Who do you want to pay?' });
    expect(await reply(who, { text: 'to Aman', canOpen: true })).toMatchObject({ kind: 'open', open: 'pay', name: 'Aman' });
    expect((await reply(await say('pay', { canOpen: true }), { text: 'Priya', canOpen: true })).say).toBe('Nothing to pay. Priya owes you ₹1,200 in Flat 4B.');
  });

  it('pays only what’s owed', async () => {
    const { say } = setup();
    expect((await say('pay Priya', { canOpen: true })).say).toBe('Nothing to pay. Priya owes you ₹1,200 in Flat 4B.');
    expect((await say('pay', { canOpen: true })).kind).not.toBe('open');
  });

  it('never saves a change to a spend as a new one', async () => {
    const { say, everySpend } = setup();
    const before = (await everySpend()).length;
    for (const text of ['change the dinner to 600', 'edit the villa amount to 9000', 'delete the cab expense 2000', 'update scooter rental 3500']) {
      expect((await say(text, { canOpen: true })).kind).toBe('open');
      expect((await say(text, { hint: 'spend' })).say).toBe('That’s done in the app: open Sattle for it.');
    }
    expect((await everySpend()).length).toBe(before);
  });
});

describe('what’s between the speaker and one person (Group.pair)', () => {
  /** Yash has shared a cab with Aman, outside Goa trip: ₹300, half each. */
  async function setupPair(currency = 'INR') {
    const t = setup();
    const { pair } = (await t.call<OpenedPair>('POST', '/pairs', { memberId: 'm-goa-aman', currency })).body;
    const [me, aman] = pair.group.memberIds;
    const add = (amount: number, description = 'Cab') =>
      t.call('POST', `/groups/${pair.group.id}/expenses`, {
        description, amount, paidByMemberId: me, splitMode: 'equal', parts: [{ memberId: me }, { memberId: aman }],
      });
    await add(30_000);
    return { ...t, pair: pair.group, me, aman, add };
  }
  const choices = (asked: Asked) => (asked.kind === 'choose_group' ? asked.options : []);

  it('is never a group to them', async () => {
    const { say, turn } = await setupPair();
    expect((await say('what groups am I in')).say).toBe('You’re in 2 groups: Goa trip and Flat 4B.');
    expect((await say('what currency are we using')).say).toBe('Your groups are all kept in rupees.');
    expect((await turn({ topic: 'default_group' })).say).toBe('You don’t have a default group. Say “make Goa trip my default group” to pick one.');
    const which = await say('petrol 500');
    expect(which).toMatchObject({ kind: 'choose_group', options: [{ name: 'Goa trip' }, { name: 'Flat 4B' }] });
    expect(await say('Tanish', { hint: 'member' })).toMatchObject({ kind: 'choose_group', options: [{ name: 'Goa trip' }, { name: 'Flat 4B' }] });
    expect(await turn({ topic: 'set_default_group' })).toMatchObject({ kind: 'choose_group', options: [{ name: 'Goa trip' }, { name: 'Flat 4B' }] });
  });

  it('nobody else gets into it, however it’s asked', async () => {
    const { say, reply, turn, call, members, pair } = await setupPair();
    // Two people, one of whom is in it: it isn't offered.
    const which = await say('dinner 600 with Aman and Kabir');
    expect(which).toMatchObject({ kind: 'choose_group', reason: 'none', options: [{ name: 'Goa trip', adds: ['Kabir'] }, { name: 'Flat 4B' }] });
    // A client that sends it all the same, as an app from before pairs could, having taken it for a group.
    expect((await reply(which, { groupId: pair.id })).say).toMatch(/^That’s just between you and Aman, so Kabir can’t be in it\. Name a group for it\./);
    expect((await call('POST', '/assistant/spend', { text: 'Kabir paid 600 for dinner', groupId: pair.id })).body).toMatchObject({ kind: 'unclear' });
    expect((await turn({ hint: 'member', text: 'Kabir', groupId: pair.id })).say).toBe('This is just between the two of you. Make a group to add someone.');
    expect((await say('add Kabir to Yash Aman')).kind).not.toBe('done');
    expect((await members(pair.id)).map((m) => m.displayName)).toEqual(['Yash', 'Aman']);
  });

  it('is one of the places for a spend with that person, which is asked, and said', async () => {
    const { say, reply, newest, pair } = await setupPair();
    const which = await say('dinner 600 with Aman');
    expect(which).toMatchObject({
      kind: 'choose_group',
      reason: 'several',
      say: 'Is that in Goa trip or just between you and Aman?',
      options: [{ id: 'g-goa', name: 'Goa trip' }, { id: pair.id, name: 'Just you and Aman', pair: true }],
    });
    expect((await reply(which, { groupId: pair.id })).say).toBe('Added ₹600 for Dinner, just between you and Aman, ₹300 each.');
    expect((await newest(pair.id)).description).toBe('Dinner');
    // Said, where there's no list to tap.
    for (const text of ['just us', 'between me and Aman', 'with Aman']) {
      expect((await reply(await say('snacks 200 with Aman'), { text })).say).toBe('Added ₹200 for Snacks, just between you and Aman, ₹100 each.');
    }
    expect((await reply(await say('snacks 200 with Aman'), { text: 'in Goa trip' })).say).toMatch(/ to Goa trip, /);
    expect((await reply(await say('snacks 200 with Aman'), { text: 'leave it' })).say).toBe('Okay, nothing changed.');
  });

  it('is said by both their names in an app from before pairs, which shows it as a group called that', async () => {
    const { say, newest, call, pair } = await setupPair();
    expect(pair.name).toBe('Yash & Aman');
    for (const text of ['coffee 100 in Yash & Aman', 'coffee 100 in Yash and Aman']) {
      expect((await say(text)).say).toBe('Added ₹100 for Coffee, just between you and Aman, ₹50 each.');
    }
    expect((await newest(pair.id)).description).toBe('Coffee');
    // Not when a group really is called that, whichever of them is newer.
    await call('POST', '/groups', { name: 'Yash & Aman', currency: 'INR', memberNames: ['Kabir'] });
    await new Promise((done) => setTimeout(done, 3));
    expect((await call<OpenedPair>('POST', '/pairs', { memberId: 'm-goa-aman', currency: 'USD' })).body.pair.group.name).toBe('Yash & Aman');
    const toTheGroup = 'Added ₹100 for Coffee to Yash & Aman, split between you and Kabir, ₹50 each.';
    expect((await say('coffee 100 in Yash & Aman')).say).toBe(toTheGroup);
    expect((await call('POST', '/assistant/spend', { text: 'coffee 100 in Yash & Aman' })).body).toMatchObject({ say: toTheGroup });
  });

  it('takes who paid, and who it’s all on', async () => {
    const { say, reply, pair } = await setupPair();
    const add = async (text: string) => (await reply(await say(text), { groupId: pair.id })).say;
    expect(await add('Aman paid 400 for lunch')).toBe('Added ₹400 for Lunch, just between you and Aman, paid by Aman, ₹200 each.');
    expect(await add('I lent Aman 500')).toMatch(/, just between you and Aman, all on Aman\.$/);
  });

  it('goes to the default group when that person is in it, as it did', async () => {
    const { say, call } = await setupPair();
    await call('PUT', '/me/default-group', { groupId: 'g-goa' });
    expect((await say('dinner 600 with Aman')).say).toMatch(/^Added ₹600 for Dinner to Goa trip, /);
  });

  it('is picked by the currency that’s said, when there’s one in each', async () => {
    const t = await setupPair('USD');
    const inr = (await t.call<OpenedPair>('POST', '/pairs', { memberId: 'm-goa-aman', currency: 'INR' })).body.pair.group;
    const which = await t.say('dinner 20 dollars with Aman');
    expect(which).toMatchObject({ options: [{ id: 'g-goa' }, { name: 'Just you and Aman', id: t.pair.id }] });
    expect((await t.reply(which, { groupId: inr.id })).say).toMatch(/^What’s between you and Aman is kept in rupees\. Say the amount in rupees\./);
    expect((await t.say('dinner 20 with Aman')).say).toMatch(/just between you and Aman, in rupees/);
  });

  it('counts in what’s owed, and isn’t called by a group’s name', async () => {
    const { say, turn, reply, pair, call } = await setupPair();
    // ₹1,400 to Aman in Goa trip, and ₹150 from him here.
    expect((await say('how much do I owe Aman')).say).toBe('Aman owes you ₹150 outside any group. You owe Aman ₹1,400 in Goa trip.');
    expect((await call('GET', `/assistant/balance?group=${pair.id}`)).body).toMatchObject({
      say: 'Between you and Aman: Aman owes you ₹150.',
      head: 'Between you and Aman, you’re owed ₹150.',
    });
    expect((await say('last expense')).say).toMatch(/^The last spend was ₹300 for Cab with Aman, paid by you, today\.$/);
    expect((await say('how much was the cab')).say).toMatch(/^Cab with Aman was ₹300, paid by you today, split between you and Aman\./);

    const which = await say('settle up with Aman');
    expect(which).toMatchObject({
      kind: 'choose_group',
      say: 'Aman owes you ₹150 outside any group. You owe Aman ₹1,400 in Goa trip. Which one?',
      options: [{ id: pair.id, name: 'Just you and Aman' }, { name: 'Goa trip' }],
    });
    expect((await reply(which, { text: 'just us' })).say).toBe('Marked: Aman paid you ₹150. You’re settled up with Aman outside any group. You can undo it in Sattle.');
    expect((await turn({ topic: 'payments' })).say).toMatch(/^The last payment: Aman paid you ₹150 outside any group, today\.$/);
    expect((await call('GET', `/assistant/balance?group=${pair.id}`)).body).toMatchObject({ say: 'You and Aman are settled up outside any group.' });
  });

  it('says what was settled together as the one payment it was', async () => {
    /** Settles all there is between Yash and Aman, in Goa trip and here, once Aman owes him this much here. */
    const settled = async (here: number) => {
      const t = await setupPair();
      await t.add(here * 2 - 30_000, 'Rent');
      const debts = (await Promise.all(['g-goa', t.pair.id].map((id) => t.call<Debt[]>('GET', `/groups/${id}/debts`)))).flatMap((d) => d.body);
      const withAman = debts.filter((d) => ['m-goa-aman', t.aman].includes(d.toMemberId) || ['m-goa-aman', t.aman].includes(d.fromMemberId))
        .filter((d) => ['m-goa-yash', t.me].includes(d.toMemberId) || ['m-goa-yash', t.me].includes(d.fromMemberId));
      const body = { debts: withAman.map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount })) };
      expect(body.debts).toHaveLength(2);
      expect((await t.call('POST', '/settlements/together', body)).status).toBe(201);
      return t;
    };
    // He owed Aman ₹1,400 in Goa trip.
    const paid = await settled(20_000);
    expect((await paid.say('did Aman pay me')).say).toBe('You paid Aman ₹1,200, today. You and Aman are settled up.');
    expect((await paid.say('recent payments')).say).toBe('The last payment: You paid Aman ₹1,200, today.');
    expect((await (await settled(200_000)).say('did Aman pay me')).say).toBe('Aman paid you ₹600, today. You and Aman are settled up.');
    expect((await (await settled(140_000)).say('did Aman pay me')).say).toBe('You and Aman settled up with nothing to pay, today. You and Aman are settled up.');

    // With what's between the two of them out of sight, what it came to can't be told.
    await paid.call('PUT', `/groups/${paid.pair.id}/hidden`, { hidden: true });
    expect((await paid.say('recent payments')).say).toBe('The last payment: You paid Aman ₹1,400 in Goa trip, today.');
  });

  it('can be taken back', async () => {
    const { turn, reply, expenses, pair } = await setupPair();
    const q = await turn({ topic: 'undo_last_spend' });
    expect(q).toMatchObject({ kind: 'confirm', say: 'Remove ₹300 for Cab with Aman?' });
    expect((await reply(q, { confirmed: true })).say).toBe('Removed ₹300 for Cab with Aman.');
    expect(await expenses(pair.id)).toEqual([]);
  });

  it('isn’t said once it’s hidden', async () => {
    const { say, turn, call, pair } = await setupPair();
    await call('PUT', `/groups/${pair.id}/hidden`, { hidden: true });
    expect((await say('how much do I owe Aman')).say).toBe('You owe Aman ₹1,400 in Goa trip.');
    expect((await say('dinner 600 with Aman')).say).toMatch(/^Added ₹600 for Dinner to Goa trip, /);
    expect((await turn({ topic: 'undo_last_spend' })).say).toBe('Remove ₹600 for Dinner from Goa trip?');
  });

  it('with two friends of one name, says which is which, and no two choices are called the same', async () => {
    const t = await setupPair();
    const trek = (await t.call<Group>('POST', '/groups', { name: 'Trek', currency: 'INR', memberNames: ['Aman'] })).body;
    const other = (await t.members(trek.id)).find((m) => m.displayName === 'Aman')!;
    const theirs = (await t.call<OpenedPair>('POST', '/pairs', { memberId: other.id, currency: 'INR' })).body.pair.group;

    const which = await t.say('dinner 600 with Aman');
    // An iPhone finds the one that was tapped by its name.
    expect(choices(which).map((o) => [o.name, o.id]).sort()).toEqual([
      ['Goa trip', 'g-goa'],
      ['Just you and Aman from Goa trip', t.pair.id],
      ['Just you and Aman from Trek', theirs.id],
      ['Trek', trek.id],
    ]);
    expect((await t.reply(which, { groupId: theirs.id })).say).toBe('Added ₹600 for Dinner, just between you and Aman from Trek, ₹300 each.');
    expect((await t.newest(theirs.id)).description).toBe('Dinner');
    expect((await t.expenses(t.pair.id)).map((e) => e.description)).toEqual(['Cab']);
  });

  it('with one friend it was started with twice, is one place to add to, and two to settle', async () => {
    const t = await setupPair();
    const again = (await t.call<OpenedPair>('POST', '/pairs', { name: 'Aman', someoneElse: true, currency: 'INR' })).body.pair.group;
    // One person after all, so there are two of these for him.
    await t.call('PUT', '/me/friends', { people: [['m-goa-aman', t.aman, again.memberIds[1]]] });
    const [me, aman] = again.memberIds;
    await t.call('POST', `/groups/${again.id}/expenses`, {
      description: 'Tea', amount: 8_000, paidByMemberId: me, splitMode: 'equal', parts: [{ memberId: me }, { memberId: aman }],
    });

    const add = await t.say('dinner 600 with Aman');
    expect(choices(add).map((o) => o.name)).toEqual(['Goa trip', 'Just you and Aman']);
    const settle = await t.say('settle up with Aman');
    expect(choices(settle).map((o) => o.name).sort()).toEqual(['Goa trip', 'Just you and Aman: owes you ₹150', 'Just you and Aman: owes you ₹40']);
    expect((await t.reply(settle, { groupId: again.id })).say).toMatch(/^Marked: Aman paid you ₹40\./);
  });

  it('lets a friend who has joined since into it as something is added, as the app does', async () => {
    const t = await setupPair();
    const { user } = (await t.call<{ user: User }>('POST', '/accounts', { displayName: 'Aman' })).body;
    t.ctx.repo.claimMember('m-goa-aman', user.id, 'joined');
    const his = async () => (await t.members(t.pair.id)).find((m) => m.id === t.aman);
    // Asking changes nothing.
    const which = await t.say('dinner 600 with Aman');
    expect(await his()).toMatchObject({ status: 'ghost' });
    await t.reply(which, { groupId: t.pair.id });
    expect(await his()).toMatchObject({ status: 'joined', claimedByUserId: user.id });
  });

  it('knows someone who is in no group, and says what to do when there is none', async () => {
    const t = setup();
    const { pair } = (await t.call<OpenedPair>('POST', '/pairs', { name: 'Ravi', currency: 'INR' })).body;
    expect((await t.say('dinner 600 with Ravi')).say).toBe('Added ₹600 for Dinner, just between you and Ravi, ₹300 each.');
    expect((await t.say('how much does Ravi owe me')).say).toBe('Ravi owes you ₹300 outside any group.');
    // With no groups left, only that: it isn't offered as one.
    t.db.prepare(`DELETE FROM member_accounts WHERE group_id != ?`).run(pair.group.id);
    t.db.prepare(`UPDATE members SET claimed_by_user_id = NULL, status = 'ghost' WHERE claimed_by_user_id = 'u-yash' AND group_id != ?`).run(pair.group.id);
    expect((await t.say('what groups am I in')).say).toBe('You’re not in any group yet. Say “make a group” to start one.');
    expect((await t.say('dinner 600')).say).toMatch(/^You’re not in a group yet\. Say who it’s split with, and I’ll make one\./);
    expect((await t.say('Kabir paid 600 for dinner')).say).toMatch(/^I couldn’t find Kabir in any of your groups\. Add the spend in Sattle\./);
    expect((await t.say('dinner 300 with Ravi')).say).toBe('Added ₹300 for Dinner, just between you and Ravi, ₹150 each.');
  });
});

describe('POST /assistant/ask: when it can’t follow', () => {
  it('says what it can do and asks again, twice, then opens the app', async () => {
    const { say, reply } = setup();
    const first = await say('play some music', { canOpen: true });
    expect(first).toMatchObject({ kind: 'ask', field: 'request', expects: 'text' });
    expect(first.say).toMatch(/^I didn’t get that\. Say a spend, like “dinner 2400 with Priya”/);
    const second = await reply(first, { text: 'blah blah', canOpen: true });
    expect(second).toMatchObject({ kind: 'ask', field: 'request' });
    expect(await reply(second, { text: 'more blah', canOpen: true })).toEqual({
      kind: 'open',
      open: 'app',
      say: 'I’m still not getting it. Opening Sattle so you can do it there.',
    });
    // Where the app can't be opened, it says where to go.
    const again = await reply(second, { text: 'more blah' });
    expect(again).toEqual({ kind: 'done', say: 'I’m still not getting it. You can do it in Sattle.' });
  });

  it('follows what’s said at the second go', async () => {
    const { say, reply } = setup();
    const first = await say('umm what');
    expect((await reply(first, { text: 'how much do I owe Aman' })).say).toBe('You owe Aman ₹1,400 in Goa trip.');
    const help = await say('what can you do');
    expect(help).toMatchObject({ kind: 'ask', field: 'request' });
    expect(help.say).toMatch(/^I can add a spend, mark a payment, make a group/);
    expect((await reply(help, { text: 'dinner 500 with Aman' })).say).toBe('Added ₹500 for Dinner to Goa trip, split between you and Aman, ₹250 each.');
  });

  it('asks again with the reason when a spend can’t be added as said', async () => {
    const { say, reply } = setup();
    const a = await say('dinner 500 with Aman in Flat 4B paid by Aman');
    expect(a).toMatchObject({ kind: 'ask', field: 'request' });
    expect(a.say).toMatch(/Say it again, or say cancel\.$/);
    expect((await reply(a, { text: 'dinner 500 with Aman' })).say).toBe('Added ₹500 for Dinner to Goa trip, split between you and Aman, ₹250 each.');
  });

  it('asks the same thing again when the reply to it can’t be used, and stops after two', async () => {
    const { say, reply } = setup();
    const q = await say('split dinner with Aman');
    const again = await reply(q, { text: 'I am not sure' });
    expect(again).toMatchObject({ kind: 'ask', field: 'amount', say: 'How much was it?' });
    const third = await reply(again, { text: 'no idea' });
    expect(third).toMatchObject({ kind: 'ask', field: 'amount' });
    expect((await reply(third, { text: 'really no idea' })).kind).toBe('done');
  });

  it('says there’s nothing to take back, and doesn’t ask for it again', async () => {
    const { say } = setup();
    expect(await say('undo')).toEqual({ kind: 'done', say: 'You haven’t added a spend I can take back.' });
  });

  it('stops, with nothing changed, at "cancel" or "never mind"', async () => {
    const { say, reply, everySpend } = setup();
    const before = (await everySpend()).length;
    expect(await say('never mind')).toEqual({ kind: 'done', say: 'Okay, nothing changed.' });
    const q = await say('split dinner with Aman');
    expect(await reply(q, { text: 'cancel' })).toEqual({ kind: 'done', say: 'Okay, nothing changed.' });
    const opener = await say('', { hint: 'spend' });
    expect(await reply(opener, { text: 'Forget it.' })).toEqual({ kind: 'done', say: 'Okay, nothing changed.' });
    expect(await say('thanks')).toEqual({ kind: 'done', say: 'Anytime.' });
    expect((await everySpend()).length).toBe(before);
  });

  it('reads what comes back with a question as carefully as anything else', async () => {
    const { turn, call } = setup();
    // A carry that isn't one is a fresh request.
    expect((await turn({ carry: 'not json', text: 'who owes me' })).say).toMatch(/^You’re owed ₹2,400 in all\./);
    expect((await turn({ carry: JSON.stringify({ task: 'spend', tries: 99, pending: 'ask', body: {} }), text: 'who owes me' })).say).toMatch(/^You’re owed/);
    // A group that isn't the speaker's can't be picked.
    const which = await turn({ text: 'uber 350' });
    const other = await call('POST', '/assistant/ask', { carry: which.carry, groupId: 'g-nope' });
    expect(other.status).toBe(200);
    expect((other.body as Asked).kind).toBe('done');
    expect((await call('POST', '/assistant/ask', { topic: 'nonsense' })).status).toBe(400);
    expect((await call('POST', '/assistant/ask', { text: 'x'.repeat(601) })).status).toBe(400);
  });
});

import { describe, expect, it } from 'vitest';

import type { Debt, Expense, Group, Member, SyncAnswer } from '@sattle/core';

import { createApp } from './app';
import { membersNamed, readGroup, readSettle, readSpend, unjoin, type AssistantAnswer } from './assistant';
import { openDb, seedIfEmpty } from './db';
import { SimulatedPayments } from './payments';

/**
 * The seeded account is Yash, in Goa trip (with Om, Aman and Priya) and
 * Flat 4B (with Om and Priya). Om has a Lightning payment to Yash under way
 * in Flat 4B.
 */
function setup() {
  const db = openDb(':memory:');
  seedIfEmpty(db);
  const app = createApp({
    db,
    demoUserId: 'u-yash',
    payments: (repo) =>
      new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });

  async function call<T = unknown>(method: string, path: string, body?: unknown) {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  const spend = async (body: Record<string, unknown>) => {
    const res = await call<AssistantAnswer>('POST', '/assistant/spend', body);
    expect(res.status).toBe(200);
    return res.body;
  };
  const expenses = async (groupId: string) => (await call<Expense[]>('GET', `/groups/${groupId}/expenses`)).body;
  const members = async (groupId: string) => (await call<Member[]>('GET', `/groups/${groupId}/members`)).body;
  const newest = async (groupId: string) => (await expenses(groupId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const namesIn = async (e: Expense) => {
    const ms = await members(e.groupId);
    return e.parts.map((p) => ms.find((m) => m.id === p.memberId)!.displayName);
  };
  const setDefault = (groupId: string | null) => call('PUT', '/me/default-group', { groupId });

  return { db, call, spend, expenses, members, newest, namesIn, setDefault };
}

describe('readSpend', () => {
  it('reads the amount, what it was for and who it’s split with', () => {
    expect(readSpend('Dinner 2400 with Priya and Aman')).toEqual({
      amount: 2400,
      description: 'Dinner',
      people: ['Priya', 'Aman'],
      everyone: false,
    });
    expect(readSpend('₹2,400 for dinner at Thalassa with Priya, Aman and Om')).toMatchObject({
      amount: 2400,
      description: 'Dinner at Thalassa',
      people: ['Priya', 'Aman', 'Om'],
    });
    expect(readSpend('add 1,20,000 rupees for the villa split between Om & Aman')).toMatchObject({
      amount: 120000,
      currency: 'INR',
      description: 'Villa',
      people: ['Om', 'Aman'],
    });
  });

  it('reads "everyone", and nobody named, as the whole group', () => {
    expect(readSpend('add a spend for dinner, split it with everyone')).toEqual({ description: 'Dinner', people: [], everyone: true });
    expect(readSpend('Groceries 850')).toEqual({ amount: 850, description: 'Groceries', people: [], everyone: false });
    expect(readSpend('dinner for 4 people 2400 with everybody')).toMatchObject({ amount: 2400, description: 'Dinner for 4 people', everyone: true });
  });

  it('takes a number said with a currency, or the biggest, as the amount', () => {
    expect(readSpend('2 pizzas 800 with Om')).toMatchObject({ amount: 800, description: '2 pizzas' });
    expect(readSpend('2.5k on groceries')).toMatchObject({ amount: 2500, description: 'Groceries' });
    expect(readSpend('15000 sats for the boat')).toMatchObject({ amount: 15000, currency: 'BTC', description: 'Boat' });
    expect(readSpend('$12.50 coffee')).toMatchObject({ amount: 12.5, currency: 'USD', description: 'Coffee' });
    expect(readSpend('0.765 rials for karak')).toMatchObject({ amount: 0.765, currency: 'OMR', description: 'Karak' });
    expect(readSpend('5 Omani riyals for the taxi')).toMatchObject({ amount: 5, currency: 'OMR', description: 'Taxi' });
    expect(readSpend('OMR 1.250 lunch')).toMatchObject({ amount: 1.25, currency: 'OMR', description: 'Lunch' });
    // A thousandth of a rial, never a whole one.
    expect(readSpend('500 baisa for karak')).toMatchObject({ amount: 0.5, currency: 'OMR', description: 'Karak' });
    expect(readSpend('five hundred baisa for karak with Ali')).toMatchObject({ amount: 0.5, currency: 'OMR', people: ['Ali'] });
    expect(readSpend('2 rials 500 baisa for lunch')).toMatchObject({ amount: 2.5, currency: 'OMR', description: 'Lunch' });
    expect(readSpend('two rials and five baisa for water')).toMatchObject({ amount: 2.005, currency: 'OMR', description: 'Water' });
    // "rs" inside a word isn't rupees.
    expect(readSpend('drinks 400')).toMatchObject({ amount: 400, description: 'Drinks' });
  });

  it('picks out a group named in it before anything else', () => {
    expect(readSpend('500 for snacks to Flat 4B', ['Goa trip', 'Flat 4B'])).toMatchObject({
      amount: 500,
      description: 'Snacks',
      group: 'Flat 4B',
    });
    expect(readSpend('cab 300 with Om in the goa trip group', ['Goa trip'])).toMatchObject({
      amount: 300,
      description: 'Cab',
      people: ['Om'],
      group: 'Goa trip',
    });
  });

  it('reads who paid, when it wasn’t the speaker', () => {
    expect(readSpend('Priya paid 900 for the cab with Aman')).toMatchObject({ payer: 'Priya', amount: 900, description: 'Cab', people: ['Aman'] });
    expect(readSpend('900 for tickets paid by Om')).toMatchObject({ payer: 'Om', description: 'Tickets' });
    expect(readSpend('I paid 1200 for petrol')).toEqual({ amount: 1200, description: 'Petrol', people: [], everyone: false });
  });
});

describe('readSpend, and how it’s split', () => {
  it('doesn’t take “split equally” for a name', () => {
    expect(readSpend('Dinner 500 with Aman and split equally')).toMatchObject({ amount: 500, description: 'Dinner', people: ['Aman'] });
    expect(readSpend('500 for lunch with Aman, split equally')).toMatchObject({ description: 'Lunch', people: ['Aman'] });
    expect(readSpend('Cab 300 with Aman and Priya split it equally')).toMatchObject({ description: 'Cab', people: ['Aman', 'Priya'] });
    expect(readSpend('Snacks 200 with Tanishq equally')).toMatchObject({ description: 'Snacks', people: ['Tanishq'] });
    expect(readSpend('Movie 600 with Aman and Priya, divided evenly')).toMatchObject({ description: 'Movie', people: ['Aman', 'Priya'] });
  });
});

describe('readGroup', () => {
  it('finds the name and the people, however they’re said', () => {
    // As Siri wrote it down on a phone, 13 Dec 2026.
    expect(readGroup('The group will called as 5 to 1 and add Aman drug and Tanishq in it')).toEqual({
      name: '5 to 1',
      people: ['Aman drug', 'Tanishq'],
    });
    expect(readGroup('make a group called Manali with Riya, Kabir and Dev')).toEqual({ name: 'Manali', people: ['Riya', 'Kabir', 'Dev'] });
    expect(readGroup('Goa trip with Priya and Aman')).toEqual({ name: 'Goa trip', people: ['Priya', 'Aman'] });
    expect(readGroup('Call it Flatmates and add Riya')).toEqual({ name: 'Flatmates', people: ['Riya'] });
    expect(readGroup('The group should be named Office lunch, add Om and Priya to it')).toEqual({ name: 'Office lunch', people: ['Om', 'Priya'] });
    expect(readGroup('Name it Weekend, with Kabir')).toEqual({ name: 'Weekend', people: ['Kabir'] });
    expect(readGroup('It’s called Trek. Add Dev and Riya.')).toEqual({ name: 'Trek', people: ['Dev', 'Riya'] });
    expect(readGroup('Its name is Book club, including Asha and Meera')).toEqual({ name: 'Book club', people: ['Asha', 'Meera'] });
    expect(readGroup('Create a new group named Badminton')).toEqual({ name: 'Badminton', people: [] });
    expect(readGroup('Tom and Jerry')).toEqual({ name: 'Tom and Jerry', people: [] });
    expect(readGroup('make a group')).toEqual({ people: [] });
  });
});

describe('readSettle', () => {
  it('reads who paid whom, and how much', () => {
    expect(readSettle('Priya paid me 500')).toEqual({ person: 'Priya', direction: 'they_paid', amount: 500 });
    expect(readSettle('I paid Aman 300')).toEqual({ person: 'Aman', direction: 'i_paid', amount: 300 });
    expect(readSettle('got 1,200 from Om')).toEqual({ person: 'Om', direction: 'they_paid', amount: 1200 });
    expect(readSettle('Priya Shah paid me back')).toEqual({ person: 'Priya Shah', direction: 'they_paid' });
    expect(readSettle('settle up with Priya')).toEqual({ person: 'Priya' });
    expect(readSettle('mark Priya as paid')).toEqual({ person: 'Priya' });
  });
});

describe('readSettle, however a payment is said', () => {
  it('reads who paid whom', () => {
    expect(readSettle('I sent 500 to Aman')).toEqual({ person: 'Aman', direction: 'i_paid', amount: 500 });
    expect(readSettle('I’ve paid Om')).toEqual({ person: 'Om', direction: 'i_paid' });
    expect(readSettle('I transferred 1000 to Om')).toEqual({ person: 'Om', direction: 'i_paid', amount: 1000 });
    expect(readSettle('Aman has paid me')).toEqual({ person: 'Aman', direction: 'they_paid' });
    expect(readSettle('Priya has already paid me 500')).toEqual({ person: 'Priya', direction: 'they_paid', amount: 500 });
    expect(readSettle('Priya gave 500 to me')).toEqual({ person: 'Priya', direction: 'they_paid', amount: 500 });
    expect(readSettle('got it back from Priya')).toEqual({ person: 'Priya', direction: 'they_paid' });
    // Either way: the debt says which.
    expect(readSettle('I settled with Om')).toEqual({ person: 'Om' });
    expect(readSettle('clear my dues with Aman')).toEqual({ person: 'Aman' });
  });

  it('takes no word of the sentence for a name', () => {
    expect(readSettle('I paid for dinner').person).toBeUndefined();
    expect(readSettle('I paid the bill').person).toBeUndefined();
    expect(readSettle('has paid me').person).toBeUndefined();
  });
});

describe('unjoin', () => {
  const known = ['Om', 'Aman', 'Priya', 'Kabir Das'];

  it('takes apart names that dictation ran together', () => {
    expect(unjoin(['Aman Priya', 'Om'], known)).toEqual(['Aman', 'Priya', 'Om']);
    // A list said aloud ends in one name: the ones before it are a word each.
    expect(unjoin(['Rohan Sneha', 'Kabir'], known)).toEqual(['Rohan', 'Sneha', 'Kabir']);
    expect(unjoin(['Aman dhruv', 'Tanishq'], known)).toEqual(['Aman', 'Dhruv', 'Tanishq']);
    expect(unjoin(['me Om', 'Priya'], known)).toEqual(['Om', 'Priya']);
  });

  it('leaves whole names whole', () => {
    expect(unjoin(['Aman Verma'], known)).toEqual(['Aman Verma']);
    expect(unjoin(['Rohan Mehta', 'Kabir Singh'], known)).toEqual(['Rohan Mehta', 'Kabir Singh']);
    // Someone known by two names stays one person in a list.
    expect(unjoin(['Kabir Das Rohan', 'Sneha'], known)).toEqual(['Kabir Das', 'Rohan', 'Sneha']);
  });
});

describe('readSpend, money lent and borrowed', () => {
  it('reads who owes whom', () => {
    expect(readSpend('Aman owes me 500 for lunch')).toMatchObject({ amount: 500, description: 'Lunch', people: ['Aman'], only: 'them' });
    expect(readSpend('I lent 500 to Aman')).toMatchObject({ amount: 500, description: 'Loan', people: ['Aman'], only: 'them' });
    expect(readSpend('Aman and Priya owe me 500 each')).toMatchObject({ amount: 1000, people: ['Aman', 'Priya'], only: 'them' });
    expect(readSpend('I owe Aman 300 for the cab')).toMatchObject({ amount: 300, description: 'Cab', payer: 'Aman', only: 'me', people: [] });
    expect(readSpend('borrowed 200 from Om')).toMatchObject({ amount: 200, description: 'Loan', payer: 'Om', only: 'me' });
    // "We owe" is shared, and whoever is owed paid.
    const shared = readSpend('we owe Aman 2000 for the villa');
    expect(shared).toMatchObject({ amount: 2000, description: 'Villa', payer: 'Aman' });
    expect(shared.only).toBeUndefined();
  });

  it('reads "Aman and I" as who it was with', () => {
    expect(readSpend('Aman and I had lunch for 640')).toMatchObject({ amount: 640, description: 'Lunch', people: ['Aman'] });
    expect(readSpend('me and Priya went for a movie 800')).toMatchObject({ amount: 800, description: 'Movie', people: ['Priya'] });
    expect(readSpend('rupees 500 chai')).toMatchObject({ amount: 500, currency: 'INR', description: 'Chai' });
  });
});

describe('readGroup, said other ways', () => {
  it('reads what a group is for as its name, and "people are" as who’s in it', () => {
    expect(readGroup('make a new group for the Manali trip with Rohan')).toEqual({ name: 'Manali trip', people: ['Rohan'] });
    expect(readGroup('Lunch gang, people are Rohan and Sneha')).toEqual({ name: 'Lunch gang', people: ['Rohan', 'Sneha'] });
  });
});

describe('membersNamed', () => {
  const m = (displayName: string) => ({ id: displayName, groupId: 'g', displayName, status: 'ghost' }) as Member;
  const people = [m('Priya Shah'), m('Aman'), m('Abhishek Rao'), m('Zoë')];

  it('finds someone by their whole name, first name, any name, its start, or a letter off', () => {
    expect(membersNamed('priya shah', people).map((x) => x.displayName)).toEqual(['Priya Shah']);
    expect(membersNamed('Priya', people).map((x) => x.displayName)).toEqual(['Priya Shah']);
    expect(membersNamed('Rao', people).map((x) => x.displayName)).toEqual(['Abhishek Rao']);
    expect(membersNamed('Abhi', people).map((x) => x.displayName)).toEqual(['Abhishek Rao']);
    expect(membersNamed('Amman', people).map((x) => x.displayName)).toEqual(['Aman']);
    expect(membersNamed('zoe', people).map((x) => x.displayName)).toEqual(['Zoë']);
    expect(membersNamed('Rohan', people)).toEqual([]);
  });

  it('finds both of two people with the name said', () => {
    expect(membersNamed('Priya', [...people, m('Priya Rao')]).map((x) => x.displayName)).toEqual(['Priya Shah', 'Priya Rao']);
  });
});

describe('POST /assistant/spend', () => {
  it('adds it at once to the one group everyone named is in, and says where', async () => {
    const t = setup();
    const a = await t.spend({ text: 'Dinner 2400 with Priya and Aman' });
    expect(a).toEqual({
      kind: 'done',
      say: 'Added ₹2,400 for Dinner to Goa trip, split between you, Priya and Aman, ₹800 each.',
      groupId: 'g-goa',
      expenseId: expect.any(String),
    });
    const e = await t.newest('g-goa');
    expect(e).toMatchObject({ id: (a as { expenseId: string }).expenseId, amount: 240000, paidByMemberId: 'm-goa-yash', addedByMemberId: 'm-goa-yash' });
    expect(await t.namesIn(e)).toEqual(['Yash', 'Priya', 'Aman']);
  });

  it('asks which group when the people named are in more than one, and adds it at once to the one picked', async () => {
    const t = setup();
    const a = await t.spend({ text: 'coffee 300 with Om and Priya' });
    expect(a).toEqual({
      kind: 'choose_group',
      reason: 'several',
      options: [
        { id: 'g-goa', name: 'Goa trip', adds: [] },
        { id: 'g-flat', name: 'Flat 4B', adds: [] },
      ],
      say: 'Om and Priya are in Goa trip and Flat 4B. Which group?',
    });
    const done = await t.spend({ text: 'coffee 300 with Om and Priya', groupId: 'g-flat' });
    expect(done).toMatchObject({ kind: 'done', say: 'Added ₹300 for Coffee to Flat 4B, split between you, Om and Priya, ₹100 each.' });
  });

  it('takes the default group, without asking, when it’s one of the groups that fit', async () => {
    const t = setup();
    expect((await t.setDefault('g-flat')).status).toBe(200);
    const a = await t.spend({ text: 'coffee 300 with Om and Priya' });
    expect(a).toMatchObject({ kind: 'done', groupId: 'g-flat' });
  });

  it('splits with everyone in the default group when nobody is named', async () => {
    const t = setup();
    const ask = await t.spend({ text: 'add a spend for dinner 3000, split it with everyone' });
    expect(ask).toMatchObject({ kind: 'choose_group', reason: 'no_default' });
    expect((ask as { say: string }).say).toBe(
      'Which group: Goa trip or Flat 4B? You can pick a default group in Sattle, so I don’t have to ask.'
    );

    await t.setDefault('g-goa');
    const a = await t.spend({ text: 'add a spend for dinner 3000, split it with everyone' });
    expect(a).toMatchObject({ kind: 'done', say: 'Added ₹3,000 for Dinner to Goa trip, split between all 4 of you, ₹750 each.' });
    expect(await t.namesIn(await t.newest('g-goa'))).toEqual(['Yash', 'Om', 'Aman', 'Priya']);
  });

  it('uses a group named in what was said, whoever is the default', async () => {
    const t = setup();
    await t.setDefault('g-goa');
    const a = await t.spend({ text: '600 for snacks in Flat 4B' });
    expect(a).toMatchObject({ kind: 'done', say: 'Added ₹600 for Snacks to Flat 4B, split between you, Om and Priya, ₹200 each.' });
  });

  it('asks which group, or a new one, when nobody named is in any, then checks before adding them', async () => {
    const t = setup();
    const text = 'coffee 600 with Rohan';
    const ask = await t.spend({ text });
    expect(ask).toEqual({
      kind: 'choose_group',
      reason: 'none',
      options: [
        { id: 'g-goa', name: 'Goa trip', adds: ['Rohan'] },
        { id: 'g-flat', name: 'Flat 4B', adds: ['Rohan'] },
      ],
      newGroup: 'Rohan',
      say: 'Rohan isn’t in any of your groups. Which group should I add Rohan to, or should I make a new group?',
    });

    const check = await t.spend({ text, groupId: 'g-flat' });
    expect(check).toEqual({ kind: 'confirm', say: 'Add Rohan to Flat 4B, and ₹600 for Coffee, split between you and Rohan?' });
    expect((await t.members('g-flat')).map((m) => m.displayName)).not.toContain('Rohan');

    const done = await t.spend({ text, groupId: 'g-flat', confirmed: true });
    expect(done).toMatchObject({ kind: 'done', say: 'Added Rohan to Flat 4B, and ₹600 for Coffee, split between you and Rohan, ₹300 each.' });
    const rohan = (await t.members('g-flat')).find((m) => m.displayName === 'Rohan')!;
    expect(rohan.status).toBe('ghost');
    expect(await t.namesIn(await t.newest('g-flat'))).toEqual(['Yash', 'Rohan']);
    const log = (await t.call<{ change: { kind: string; name?: string } }[]>('GET', '/groups/g-flat/log')).body;
    expect(log.some((l) => l.change.kind === 'member_added' && l.change.name === 'Rohan')).toBe(true);
  });

  it('says who paid, and that they share it, before adding someone', async () => {
    const t = setup();
    const text = 'Priya paid 900 for lunch with Rohan';
    expect(await t.spend({ text })).toMatchObject({ kind: 'choose_group' });
    expect(await t.spend({ text, groupId: 'g-flat' })).toEqual({
      kind: 'confirm',
      say: 'Add Rohan to Flat 4B, and ₹900 for Lunch, paid by Priya, split between you, Rohan and Priya?',
    });
    expect(await t.spend({ text, groupId: 'g-flat', confirmed: true })).toMatchObject({
      say: 'Added Rohan to Flat 4B, and ₹900 for Lunch, paid by Priya, split between you, Rohan and Priya, ₹300 each.',
    });
  });

  it('adds only who’s missing when some of the people named are in the group picked', async () => {
    const t = setup();
    const text = 'lunch 900 with Om and Rohan';
    expect(await t.spend({ text })).toMatchObject({
      kind: 'choose_group',
      say: 'Om and Rohan aren’t together in any of your groups. Which group should I add them to, or should I make a new group?',
    });
    expect(await t.spend({ text, groupId: 'g-flat' })).toEqual({
      kind: 'confirm',
      say: 'Add Rohan to Flat 4B, and ₹900 for Lunch, split between you, Om and Rohan?',
    });
    expect(await t.spend({ text, groupId: 'g-flat', confirmed: true })).toMatchObject({
      say: 'Added Rohan to Flat 4B, and ₹900 for Lunch, split between you, Om and Rohan, ₹300 each.',
    });
  });

  it('makes a new group of the people named, once that’s confirmed', async () => {
    const t = setup();
    const text = 'movie 900 with Rohan and Kiran';
    expect(await t.spend({ text, newGroup: true })).toEqual({
      kind: 'confirm',
      say: 'Make a new group, Rohan and Kiran, and add ₹900 for Movie, split between you, Rohan and Kiran?',
    });
    const done = await t.spend({ text, newGroup: true, confirmed: true });
    expect(done).toMatchObject({
      kind: 'done',
      say: 'Made a new group, Rohan and Kiran, and added ₹900 for Movie, split between you, Rohan and Kiran, ₹300 each.',
    });
    const g = (await t.call<Group>('GET', `/groups/${(done as { groupId: string }).groupId}`)).body;
    expect(g).toMatchObject({ name: 'Rohan and Kiran', currency: 'INR' });
    expect((await t.members(g.id)).map((m) => [m.displayName, m.status])).toEqual([
      ['Yash', 'joined'],
      ['Rohan', 'ghost'],
      ['Kiran', 'ghost'],
    ]);
  });

  it('asks for what wasn’t said', async () => {
    const t = setup();
    expect(await t.spend({ text: 'dinner with Priya' })).toEqual({ kind: 'ask', field: 'amount', say: 'How much was it?' });
    expect(await t.spend({ text: '2400 with Priya and Aman' })).toEqual({ kind: 'ask', field: 'description', say: 'What was it for?' });
    // The parts given on their own count over the words.
    expect(await t.spend({ text: 'with Priya and Aman', amount: 2400, description: 'Dinner' })).toMatchObject({ kind: 'done', groupId: 'g-goa' });
    expect(await t.spend({ amount: 120, description: 'Chai', people: ['Priya and Aman'] })).toMatchObject({ kind: 'done', groupId: 'g-goa' });
  });

  it('notes who paid when it was someone else', async () => {
    const t = setup();
    const a = await t.spend({ text: 'Priya paid 900 for the cab with Aman' });
    expect(a).toMatchObject({ kind: 'done', say: 'Added ₹900 for Cab to Goa trip, paid by Priya, split between you, Aman and Priya, ₹300 each.' });
    expect(await t.newest('g-goa')).toMatchObject({ paidByMemberId: 'm-goa-priya', addedByMemberId: 'm-goa-yash' });
  });

  it('gives the payer one share when the whole group splits it', async () => {
    const t = setup();
    expect(await t.spend({ text: 'Rent 6000 paid by Priya in Flat 4B' })).toMatchObject({
      say: 'Added ₹6,000 for Rent to Flat 4B, paid by Priya, split between you, Om and Priya, ₹2,000 each.',
    });
    const e = await t.newest('g-flat');
    expect(e.parts.map((p) => [p.memberId, p.amount])).toEqual([
      ['m-flat-yash', 200000],
      ['m-flat-om', 200000],
      ['m-flat-priya', 200000],
    ]);
  });

  it('says so, and adds nothing, when the amount is in another currency than the group’s', async () => {
    const t = setup();
    const before = (await t.expenses('g-goa')).length;
    expect(await t.spend({ text: '15000 sats for the boat in Goa trip' })).toEqual({
      kind: 'unclear',
      say: 'Goa trip is kept in rupees. Say the amount in rupees.',
    });
    expect(await t.expenses('g-goa')).toHaveLength(before);
  });

  it('asks for the whole name when two people in the group have the name said', async () => {
    const t = setup();
    await t.call('POST', '/groups/g-goa/members', { displayName: 'Kabir Das' });
    await t.call('POST', '/groups/g-goa/members', { displayName: 'Kabir Singh' });
    expect(await t.spend({ text: 'tea 100 with Kabir in Goa trip' })).toEqual({
      kind: 'unclear',
      say: 'Goa trip has Kabir Das and Kabir Singh. Say which Kabir by their whole name.',
    });
    expect(await t.spend({ text: 'tea 100 with Kabir Singh in Goa trip' })).toMatchObject({ kind: 'done' });
    // Someone with only that name is who it means.
    await t.call('POST', '/groups/g-goa/members', { displayName: 'Priya Rao' });
    expect(await t.spend({ text: 'tea 100 with Priya in Goa trip' })).toMatchObject({ say: expect.stringContaining('between you and Priya,') });
  });

  it('won’t take a group the caller isn’t in', async () => {
    const t = setup();
    const res = await t.call('POST', '/assistant/spend', { text: 'tea 100', groupId: 'g-nope' });
    expect(res.status).toBe(404);
  });
});

describe('POST /assistant/undo-spend', () => {
  it('takes back the last spend the caller added, once they say yes', async () => {
    const t = setup();
    const added = (await t.spend({ text: 'Dinner 2400 with Priya and Aman' })) as { expenseId: string };
    const ask = await t.call<AssistantAnswer>('POST', '/assistant/undo-spend', {});
    expect(ask.body).toEqual({ kind: 'confirm', say: 'Remove ₹2,400 for Dinner from Goa trip?', expenseId: added.expenseId });
    expect((await t.expenses('g-goa')).some((e) => e.id === added.expenseId)).toBe(true);

    const done = await t.call<AssistantAnswer>('POST', '/assistant/undo-spend', { expenseId: added.expenseId, confirmed: true });
    expect(done.body).toMatchObject({ kind: 'done', say: 'Removed ₹2,400 for Dinner from Goa trip.' });
    expect((await t.expenses('g-goa')).some((e) => e.id === added.expenseId)).toBe(false);

    const again = await t.call<AssistantAnswer>('POST', '/assistant/undo-spend', { expenseId: added.expenseId, confirmed: true });
    expect(again.body).toEqual({ kind: 'unclear', say: 'That spend is already gone.' });
  });
});

describe('GET /assistant/balance', () => {
  it('says where the caller stands overall, with someone, and in a group', async () => {
    const t = setup();
    const debts = (await t.call<Debt[]>('GET', '/groups/g-flat/debts')).body;
    expect(debts.filter((d) => d.toMemberId === 'm-flat-yash').map((d) => [d.fromMemberId, d.amount])).toEqual(
      expect.arrayContaining([['m-flat-priya', 120000]])
    );

    const overall = (await t.call<AssistantAnswer>('GET', '/assistant/balance')).body as { say: string };
    expect(overall.say).toMatch(/^You’re owed ₹[\d,]+, and you owe ₹[\d,]+\. /);

    const priya = (await t.call<AssistantAnswer>('GET', '/assistant/balance?with=priya')).body as { say: string; youOwe?: boolean };
    expect(priya.say).toContain('Priya owes you ₹1,200 in Flat 4B');
    expect(priya.youOwe).toBe(false);
    const aman = (await t.call<AssistantAnswer>('GET', '/assistant/balance?with=aman')).body as { say: string; youOwe?: boolean };
    expect(aman.say).toMatch(/^You owe Aman ₹[\d,]+ in Goa trip\.$/);
    expect(aman.youOwe).toBe(true);

    const flat = (await t.call<AssistantAnswer>('GET', '/assistant/balance?group=g-flat')).body as { say: string };
    expect(flat.say).toMatch(/^In Flat 4B: /);
    expect(flat.say).toContain('Priya owes you ₹1,200');

    expect((await t.call<AssistantAnswer>('GET', '/assistant/balance?with=Rohan')).body).toEqual({
      kind: 'unclear',
      say: 'I couldn’t find Rohan in any of your groups.',
    });
  });

  it('keeps to the group when a person and a group are both given', async () => {
    const t = setup();
    expect((await t.call<AssistantAnswer>('GET', '/assistant/balance?with=priya&group=g-flat')).body).toEqual({
      kind: 'done',
      say: 'Priya owes you ₹1,200 in Flat 4B.',
      groupId: 'g-flat',
      youOwe: false,
    });
    // Aman is in Goa trip, not Flat 4B.
    expect((await t.call<AssistantAnswer>('GET', '/assistant/balance?with=Aman&group=g-flat')).body).toEqual({
      kind: 'unclear',
      say: 'I couldn’t find Aman in Flat 4B.',
    });
  });
});

describe('POST /assistant/settle', () => {
  it('marks part of what someone owes paid, at once, and says what’s left', async () => {
    const t = setup();
    const a = await t.call<AssistantAnswer>('POST', '/assistant/settle', { text: 'Priya paid me 500' });
    expect(a.body).toEqual({
      kind: 'done',
      say: 'Marked in Flat 4B: Priya paid you ₹500. Priya still owes you ₹700 there. You can undo it in Sattle.',
      groupId: 'g-flat',
      settlementId: expect.any(String),
    });
    const s = (await t.call<{ status: string; rail: string; amount: number; recordedByMemberId: string }>('GET', `/settlements/${(a.body as { settlementId: string }).settlementId}`)).body;
    expect(s).toMatchObject({ status: 'manually_confirmed', rail: 'manual', amount: 50000, recordedByMemberId: 'm-flat-yash' });

    const rest = await t.call<AssistantAnswer>('POST', '/assistant/settle', { person: 'Priya', direction: 'they_paid' });
    expect(rest.body).toMatchObject({ say: 'Marked in Flat 4B: Priya paid you ₹700. You’re settled up with Priya there. You can undo it in Sattle.' });
    expect((await t.call<AssistantAnswer>('POST', '/assistant/settle', { text: 'Priya paid me' })).body).toEqual({
      kind: 'done',
      say: 'Priya doesn’t owe you anything.',
    });
  });

  it('marks a debt the caller owes paid', async () => {
    const t = setup();
    const owe = (await t.call<Debt[]>('GET', '/groups/g-goa/debts')).body.find((d) => d.fromMemberId === 'm-goa-yash')!;
    const to = (await t.members('g-goa')).find((m) => m.id === owe.toMemberId)!.displayName;
    const a = await t.call<AssistantAnswer>('POST', '/assistant/settle', { text: `I paid ${to} 100` });
    expect(a.body).toMatchObject({ kind: 'done', groupId: 'g-goa' });
    expect((a.body as { say: string }).say).toMatch(new RegExp(`^Marked in Goa trip: you paid ${to} ₹100\\. You still owe ${to} ₹`));
  });

  it('says it’s more than is owed, and marks nothing', async () => {
    const t = setup();
    expect((await t.call<AssistantAnswer>('POST', '/assistant/settle', { text: 'Priya paid me 5000' })).body).toEqual({
      kind: 'unclear',
      say: 'That’s more than is owed. Priya owes you ₹1,200 in Flat 4B.',
    });
  });

  it('won’t mark a debt with a Lightning payment under way', async () => {
    const t = setup();
    const res = await t.call<{ message: string }>('POST', '/assistant/settle', { text: 'Om paid me', groupId: 'g-flat' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Lightning payment for this is under way/);
  });

  it('asks who with', async () => {
    const t = setup();
    expect((await t.call<AssistantAnswer>('POST', '/assistant/settle', { text: 'paid 500' })).body).toEqual({
      kind: 'ask',
      field: 'person',
      say: 'Who with?',
    });
  });
});

describe('POST /assistant/group', () => {
  it('makes a group from what was said', async () => {
    const t = setup();
    const a = await t.call<AssistantAnswer>('POST', '/assistant/group', { text: 'make a group called Manali with Riya, Kabir and Dev' });
    expect(a.body).toMatchObject({ kind: 'done', say: 'Made Manali with you, Riya, Kabir and Dev.' });
    const id = (a.body as { groupId: string }).groupId;
    expect((await t.members(id)).map((m) => m.displayName)).toEqual(['Yash', 'Riya', 'Kabir', 'Dev']);
  });

  it('makes it from a whole sentence, as Siri hears one', async () => {
    const t = setup();
    const a = await t.call<AssistantAnswer>('POST', '/assistant/group', {
      text: 'The group will called as 5 to 1 and add Aman drug and Tanishq in it',
    });
    expect(a.body).toMatchObject({ kind: 'done', say: 'Made 5 to 1 with you, Aman drug and Tanishq.' });
  });
});

describe('the default group', () => {
  it('is set, read, cleared, and in /sync', async () => {
    const t = setup();
    expect((await t.call('GET', '/me/default-group')).body).toEqual({ groupId: null });
    expect((await t.setDefault('g-goa')).body).toEqual({ groupId: 'g-goa' });
    expect((await t.call('GET', '/me/default-group')).body).toEqual({ groupId: 'g-goa' });
    expect((await t.call<SyncAnswer>('GET', '/sync')).body).toMatchObject({ defaultGroupId: 'g-goa' });
    expect((await t.setDefault(null)).body).toEqual({ groupId: null });
    expect((await t.call<SyncAnswer>('GET', '/sync')).body).toMatchObject({ defaultGroupId: null });
  });

  it('can only be one of the caller’s groups', async () => {
    const t = setup();
    expect((await t.setDefault('g-nope')).status).toBe(404);
  });

  it('is none once the group is deleted', async () => {
    const t = setup();
    const g = (await t.call<Group>('POST', '/groups', { name: 'Brief', memberNames: ['Riya'] })).body;
    await t.setDefault(g.id);
    expect((await t.call('DELETE', `/groups/${g.id}`)).status).toBe(200);
    expect((await t.call('GET', '/me/default-group')).body).toEqual({ groupId: null });
  });
});

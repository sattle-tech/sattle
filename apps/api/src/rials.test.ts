/**
 * Groups kept in Omani rials, counted in baisa, a thousandth of one; and
 * expenses and debts paid in another currency than their group's.
 */

import { describe, expect, it } from 'vitest';

import { conversionRate, convertForeign, type Debt, type Expense, type ExpenseInput, type Group, type GroupGuestView, type GroupLink, type GuestView, type HistoryEntry, type JoinView, type LinkPayment, type Member, type Settlement, type User } from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import type { FxService } from './fx';
import { SimulatedPayments } from './payments';

const PER_USD = { USD: 1, INR: 93.63, OMR: 0.3845, BTC: 0.00002 };
const fx: FxService = {
  convert: async (from, to) => ({ from, to, rate: conversionRate(from, to, PER_USD)!, provider: 'Test', fetchedAt: '2026-12-30T00:00:00.000Z' }),
};

/** Riya keeps a group in `currency` with Kabir, who hasn't joined. */
async function setup(currency: string, rates: FxService = fx) {
  const app = createApp({
    db: openDb(':memory:'),
    fx: rates,
    payments: (repo) => new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  const account = async (displayName: string) =>
    ((await (await app.request('/accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ displayName }) })).json()) as { user: User; token: string }).token;
  const riya = await account('Riya');
  async function call<T = { code: string; message: string }>(method: string, path: string, body?: unknown, token = riya) {
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  }
  const group = (await call<Group>('POST', '/groups', { name: 'Muscat', currency, memberNames: ['Kabir'] })).body;
  const base = `/groups/${group.id}`;
  const expense = (amount: number, original?: ExpenseInput['original']) => ({
    description: 'Dinner', amount, paidByMemberId: group.memberIds[0], splitMode: 'equal',
    parts: group.memberIds.map((memberId) => ({ memberId })), ...(original ? { original } : {}),
  });
  return { call, account, group, base, expense };
}

describe('a group kept in rials', () => {
  it('splits and settles to the baisa', async () => {
    const { call, base, expense, group } = await setup('OMR');
    const [riya, kabir] = group.memberIds;
    // OMR 0.765 between two: the odd baisa is on the first.
    const added = await call<Expense>('POST', `${base}/expenses`, expense(765));
    expect(added.body.parts.map((p) => p.amount)).toEqual([383, 382]);
    expect((await call<Debt[]>('GET', `${base}/debts`)).body).toMatchObject([{ fromMemberId: kabir, toMemberId: riya, amount: 382 }]);

    const part = { fromMemberId: kabir, toMemberId: riya, amount: 182 };
    expect((await call('POST', `${base}/settlements/manual`, part)).status).toBe(201);
    expect((await call<Debt[]>('GET', `${base}/debts`)).body).toMatchObject([{ amount: 200 }]);
  });

  it('is paid from its link over Lightning, in sats at a rial’s price', async () => {
    const { call, base, expense } = await setup('OMR');
    await call('POST', `${base}/expenses`, expense(3_090));
    const { token } = (await call<GroupLink>('POST', `${base}/link`)).body;
    const [debt] = (await call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    const link = (await call<{ token: string }>('POST', `/g/${token}/debts/${debt!.ref}/pay-link`)).body.token;
    await call('POST', `/s/${link}/open`);
    await expect.poll(async () => (await call<GuestView>('GET', `/s/${link}`)).body.settlement?.status).toBe('confirmed');
    const [paid] = (await call<Settlement[]>('GET', `${base}/settlements`)).body;
    // OMR 1.545 at ₹90,00,000 a bitcoin, ₹93.60 a dollar and OMR 0.3845 a dollar.
    expect(paid!.quote).toMatchObject({ currency: 'OMR', amountFiat: 1_545, amountSat: 4_179 });
    expect((await call<Debt[]>('GET', `${base}/debts`)).body).toEqual([]);
  });

  it('can’t be joined by an app from before rials, which would show a tenfold of everything', async () => {
    for (const path of ['/join', '/join-requests']) {
      const { call, account, base } = await setup('OMR');
      const { token } = (await call<GroupLink>('POST', `${base}/link`)).body;
      const [, kabir] = (await call<JoinView>('GET', `/join/${token}`)).body.members;
      const friend = await account('Kabir');
      const old = await call('POST', path, { token, ref: kabir.ref }, friend);
      expect(old).toMatchObject({ status: 409, body: { message: 'Muscat is kept in rials. Update Sattle to join it.' } });
      expect((await call<Member>('POST', path, { token, ref: kabir.ref, appVersion: '0.2.14' }, friend)).status).toBe(201);
    }
  });

  it('leaves joining a rupee group as it was', async () => {
    const { call, account, base } = await setup('INR');
    const { token } = (await call<GroupLink>('POST', `${base}/link`)).body;
    expect((await call('POST', '/join', { token, displayName: 'Dev' }, await account('Dev'))).status).toBe(201);
  });
});

describe('GET /rates/convert', () => {
  it('says what one is worth in the other’s smallest unit', async () => {
    const { call } = await setup('INR');
    expect(await call('GET', '/rates/convert?from=OMR&to=INR')).toMatchObject({ status: 200, body: { rate: 24351.1, provider: 'Test' } });
    // With no account too: a group's page asks it.
    expect(await call('GET', '/rates/convert?from=USD&to=OMR', undefined, 'nobody')).toMatchObject({ status: 200, body: { rate: 384.5 } });
  });

  it('refuses a pair no expense can have', async () => {
    const { call } = await setup('INR');
    for (const pair of ['from=INR&to=INR', 'from=BTC&to=INR', 'from=EUR&to=INR', 'from=OMR']) {
      expect((await call('GET', `/rates/convert?${pair}`)).status).toBe(400);
    }
  });

  it('says so when there’s no rate to be had', async () => {
    const { call } = await setup('INR', { convert: async () => null });
    expect(await call('GET', '/rates/convert?from=OMR&to=INR')).toMatchObject({
      status: 503, body: { code: 'network', message: 'Couldn’t get today’s rate for rials.' },
    });
  });
});

describe('an expense paid in another currency', () => {
  const ten = { currency: 'OMR', amount: 10_000, rate: 24351.1 };

  it('keeps what was paid beside what everyone owes, through an edit and in the history', async () => {
    const { call, base, expense } = await setup('INR');
    const added = await call<Expense>('POST', `${base}/expenses`, expense(convertForeign(ten), ten));
    expect(added).toMatchObject({ status: 201, body: { amount: 243_511, original: ten } });
    expect((await call<Expense[]>('GET', `${base}/expenses`)).body[0]!.original).toEqual(ten);

    const five = { ...ten, amount: 5_000 };
    await call('PUT', `${base}/expenses/${added.body.id}`, expense(convertForeign(five), five));
    expect((await call<Expense[]>('GET', `${base}/expenses`)).body[0]).toMatchObject({ amount: 121_756, original: five });
    const history = JSON.stringify((await call<unknown>('GET', `${base}/history`)).body);
    expect(history).toContain(JSON.stringify(ten));
    expect(history).toContain(JSON.stringify(five));
  });

  it('has none once it’s changed back to the group’s own', async () => {
    const { call, base, expense } = await setup('INR');
    const { id } = (await call<Expense>('POST', `${base}/expenses`, expense(convertForeign(ten), ten))).body;
    // The same amount: what it was paid in is a change by itself.
    await call('PUT', `${base}/expenses/${id}`, expense(convertForeign(ten)));
    expect((await call<Expense[]>('GET', `${base}/expenses`)).body[0]).not.toHaveProperty('original');
  });

  it('is refused when the two don’t agree, or it’s the group’s own currency', async () => {
    const { call, base, expense } = await setup('INR');
    const bad = [expense(1, ten), expense(10_000, { currency: 'INR', amount: 10_000, rate: 100 }), expense(10_000, { ...ten, rate: 0 })];
    for (const body of bad) {
      expect(await call('POST', `${base}/expenses`, body)).toMatchObject({ status: 400, body: { code: 'invalid_expense' } });
    }
  });
});

describe('a debt paid in another currency', () => {
  /** Kabir owes Riya OMR 1.545. */
  async function owing(rates?: FxService) {
    const at = await setup('OMR', rates);
    await at.call('POST', `${at.base}/expenses`, at.expense(3_090));
    const [riya, kabir] = at.group.memberIds;
    const mark = (amount: number, original?: Settlement['original']) =>
      at.call<Settlement>('POST', `${at.base}/settlements/manual`, { fromMemberId: kabir, toMemberId: riya, amount, original });
    const owed = async () => (await at.call<Debt[]>('GET', `${at.base}/debts`)).body[0]?.amount ?? 0;
    return { ...at, mark, owed };
  }

  it('is settled in the group’s own, keeping what was paid, in its history too', async () => {
    const { call, base, mark, owed } = await owing();
    const inDollars = { currency: 'USD', amount: 402, rate: 384.5 };
    expect(await mark(1_545, inDollars)).toMatchObject({ status: 201, body: { amount: 1_545, currency: 'OMR', original: inDollars } });
    expect(await owed()).toBe(0);
    const history = (await call<HistoryEntry[]>('GET', `${base}/history`)).body;
    expect(history.find((e) => e.kind === 'settled')).toMatchObject({ settlement: { original: inDollars } });
  });

  it('can be for a part of it', async () => {
    const { mark, owed } = await owing();
    // $2 at that rate.
    expect((await mark(769, { currency: 'USD', amount: 200, rate: 384.5 })).status).toBe(201);
    expect(await owed()).toBe(776);
  });

  it('is refused when it isn’t what was paid at that rate, or in a currency it can’t be', async () => {
    const { mark, owed } = await owing();
    expect(await mark(1_545, { currency: 'USD', amount: 100, rate: 384.5 })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await mark(1_545, { currency: 'OMR', amount: 1_545, rate: 1_000 })).toMatchObject({ status: 400 });
    expect(await mark(1_545, { currency: 'BTC', amount: 4_000, rate: 1 })).toMatchObject({ status: 400 });
    expect(await owed()).toBe(1_545);
  });

  it('has nothing of the kind when it was paid in the group’s own', async () => {
    const { mark } = await owing();
    expect((await mark(1_545)).body).not.toHaveProperty('original');
  });
});

describe('a debt on the link of a group kept in rials', () => {
  /** Kabir owes Riya OMR 1.545, and she takes UPI. */
  async function shared() {
    const at = await setup('OMR');
    await at.call('POST', `${at.base}/expenses`, at.expense(3_090));
    await at.call('PUT', '/me/upi', { upiId: 'riya@okhdfcbank' });
    const { token } = (await at.call<GroupLink>('POST', `${at.base}/link`)).body;
    const page = async () => (await at.call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    const [debt] = await page();
    const say = (how: 'paid-by-upi' | 'paid-another-way', paid: LinkPayment = {}) => at.call('POST', `/g/${token}/debts/${debt!.ref}/${how}`, paid);
    const settled = async () => (await at.call<Settlement[]>('GET', `${at.base}/settlements`)).body;
    return { ...at, token, page, debt: debt!, say, settled };
  }
  // ₹376.22 at 4.1066 baisa a rupee.
  const inRupees = { currency: 'INR', amount: 37_622, rate: 4.1066 };

  it('can be paid every way she has set up', async () => {
    const { debt } = await shared();
    expect(debt).toMatchObject({ payable: true, upiInRupees: true, markable: true });
    expect(debt).not.toHaveProperty('upi');
  });

  it('by UPI, settles the rials and keeps the rupees that were paid', async () => {
    const { say, page, settled } = await shared();
    expect((await say('paid-by-upi', { amount: 1_545, original: inRupees })).status).toBe(201);
    expect(await page()).toEqual([]);
    expect(await settled()).toMatchObject([{ rail: 'upi', amount: 1_545, currency: 'OMR', original: inRupees, viaLink: true }]);
  });

  it('by UPI, isn’t taken without the rupees, or with ones that aren’t what it comes to', async () => {
    const { say, page } = await shared();
    for (const paid of [{}, { amount: 1_545 }, { amount: 1_545, original: { currency: 'USD', amount: 402, rate: 384.5 } }, { amount: 1_545, original: { ...inRupees, amount: 100 } }]) {
      expect(await say('paid-by-upi', paid)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    }
    expect(await say('paid-by-upi', { amount: 3_090, original: { ...inRupees, amount: 75_245 } })).toMatchObject({ status: 409 });
    expect(await page()).toMatchObject([{ amount: 1_545 }]);
  });

  it('settles what’s left when all of it was paid and it has got smaller since', async () => {
    const { call, base, group, expense, page, say, settled } = await shared();
    // Kabir pays OMR 0.100 for the two of them while his UPI app is open: he owes OMR 1.495 now.
    await call('POST', `${base}/expenses`, { ...expense(100), paidByMemberId: group.memberIds[1] });
    expect(await page()).toMatchObject([{ amount: 1_495 }]);

    // Said as an amount and no more, it's refused, as a part would be. So are rupees that aren't what it came to.
    expect(await say('paid-by-upi', { amount: 1_545, original: inRupees })).toMatchObject({ status: 409 });
    expect(await say('paid-by-upi', { amount: 1_545, original: { ...inRupees, amount: 100 }, all: true })).toMatchObject({ status: 400 });

    expect((await say('paid-by-upi', { amount: 1_545, original: inRupees, all: true })).status).toBe(201);
    expect(await page()).toEqual([]);
    expect(await settled()).toMatchObject([{ rail: 'upi', amount: 1_495, original: inRupees }]);
  });

  it('another way, can have been paid in another currency, for part of it', async () => {
    const { say, page, settled } = await shared();
    const inDollars = { currency: 'USD', amount: 200, rate: 384.5 };
    expect((await say('paid-another-way', { amount: 769, original: inDollars })).status).toBe(201);
    expect(await page()).toMatchObject([{ amount: 776 }]);
    expect(await settled()).toMatchObject([{ rail: 'manual', amount: 769, original: inDollars }]);
    // And in the group's own, as an app from before this says it.
    expect((await say('paid-another-way')).status).toBe(201);
    expect(await page()).toEqual([]);
  });

  it('is over Lightning alone on its pay link, which asks for the debt as it stands', async () => {
    const { call, token, debt } = await shared();
    const link = (await call<{ token: string }>('POST', `/g/${token}/debts/${debt.ref}/pay-link`)).body.token;
    expect((await call<GuestView>('GET', `/s/${link}`)).body).not.toHaveProperty('upi');
    expect((await call('GET', `/s/${link}/upi`)).status).toBe(409);
  });
});

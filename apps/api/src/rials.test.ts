/**
 * Groups kept in Omani rials, counted in baisa, a thousandth of one; and
 * expenses paid in another currency than their group's.
 */

import { describe, expect, it } from 'vitest';

import { conversionRate, convertForeign, type Debt, type Expense, type ExpenseInput, type Group, type GroupLink, type JoinView, type Member, type User } from '@sattle/core';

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

  it('is settled by marking it, never over Lightning', async () => {
    const { call, base, expense, group } = await setup('OMR');
    await call('POST', `${base}/expenses`, expense(1_000));
    const [riya, kabir] = group.memberIds;
    const refused = await call('POST', `${base}/settlements`, { fromMemberId: kabir, toMemberId: riya, amount: 500, rail: 'invoice' });
    expect(refused).toMatchObject({ status: 400, body: { message: 'A group kept in rials is settled by marking it settled.' } });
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
    expect(await call('GET', '/rates/convert?from=USD&to=OMR')).toMatchObject({ status: 200, body: { rate: 384.5 } });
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

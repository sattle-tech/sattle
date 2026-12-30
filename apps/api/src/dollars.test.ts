import { describe, expect, it } from 'vitest';

import type { Debt, Group, GroupGuestView, GroupLink, GuestView, Settlement, User } from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import { SimulatedPayments } from './payments';

/**
 * Riya keeps a group in `currency` with Kabir, who hasn't joined but has a
 * Lightning address, so simulated payments could reach either of them.
 * Kabir paid 60 for dinner and Riya paid 20 for a cab, split equally: Riya
 * owes Kabir 20.
 */
async function setup(currency: string) {
  const db = openDb(':memory:');
  const app = createApp({
    db,
    payments: (repo) => new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 60_000, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  async function call<T = unknown>(method: string, path: string, body?: unknown, token?: string) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  }
  const riya = (await call<{ user: User; token: string }>('POST', '/accounts', { displayName: 'Riya' })).body;
  const group = (await call<Group>('POST', '/groups', { name: 'NYC', currency, memberNames: ['Kabir'] }, riya.token)).body;
  const [mRiya, mKabir] = group.memberIds;
  const base = `/groups/${group.id}`;
  const spend = (paidByMemberId: string, amount: number, description: string) =>
    call('POST', `${base}/expenses`, { description, amount, paidByMemberId, splitMode: 'equal', parts: group.memberIds.map((memberId) => ({ memberId })) }, riya.token);
  await spend(mKabir, 6000, 'Dinner');
  await spend(mRiya, 2000, 'Cab');
  await call('PUT', `/members/${mKabir}/payout-address`, { address: 'kabir@walletofsatoshi.com' }, riya.token);
  const debts = async () => (await call<Debt[]>('GET', `${base}/debts`, undefined, riya.token)).body;
  const owed = { fromMemberId: mRiya, toMemberId: mKabir, amount: 2000 };
  return { call, riya, group, base, mRiya, mKabir, debts, owed };
}

describe('a group kept in dollars', () => {
  it('is made, and its debts are counted in cents', async () => {
    const { group, debts, mRiya, mKabir } = await setup('USD');
    expect(group.currency).toBe('USD');
    expect(await debts()).toMatchObject([{ fromMemberId: mRiya, toMemberId: mKabir, amount: 2000 }]);
  });

  it('can be paid over Lightning, in sats at a dollar’s price', async () => {
    const { call, base, owed, riya } = await setup('USD');
    const started = await call<Settlement>('POST', `${base}/settlements`, { ...owed, rail: 'invoice' }, riya.token);
    expect(started.status).toBe(201);
    await expect
      .poll(async () => (await call<Settlement>('GET', `/settlements/${started.body.id}`, undefined, riya.token)).body.quote)
      // $20 at ₹90,00,000 a bitcoin and ₹93.60 a dollar.
      .toMatchObject({ currency: 'USD', amountFiat: 2000, amountSat: 20_800 });
  });

  it('is settled by marking it settled, at once, with who marked it kept', async () => {
    const { call, base, riya, owed, mRiya, debts } = await setup('USD');
    const marked = await call<Settlement>('POST', `${base}/settlements/manual`, { ...owed, note: 'Settled outside the app' }, riya.token);
    expect(marked.status).toBe(201);
    expect(marked.body).toMatchObject({ rail: 'manual', status: 'manually_confirmed', currency: 'USD', recordedByMemberId: mRiya });
    expect(await debts()).toEqual([]);
  });

  it('can be paid from its link, never by UPI', async () => {
    const { call, base, riya } = await setup('USD');
    const token = (await call<GroupLink>('POST', `${base}/link`, undefined, riya.token)).body.token;
    const [debt] = (await call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    expect(debt).toMatchObject({ from: 'Riya', to: 'Kabir', payable: true });
    expect(debt.upi).toBeUndefined();
    const link = await call<{ token: string }>('POST', `/g/${token}/debts/${debt.ref}/pay-link`);
    expect(link.status).toBe(201);
    expect(await call<GuestView>('POST', `/s/${link.body.token}/open`)).toMatchObject({
      status: 200,
      body: { amount: 2000, currency: 'USD', payable: true, settlement: { status: 'created' } },
    });
  });

  it('lets the link mark a debt to someone who has joined as paid, which settles it at once', async () => {
    const { call, base, riya, mKabir, mRiya } = await setup('USD');
    // Riya pays for the hotel: now Kabir owes her, and she has joined, so there is someone who could undo it.
    await call(
      'POST',
      `${base}/expenses`,
      { description: 'Hotel', amount: 10_000, paidByMemberId: mRiya, splitMode: 'equal', parts: [mRiya, mKabir].map((memberId) => ({ memberId })) },
      riya.token
    );
    const token = (await call<GroupLink>('POST', `${base}/link`, undefined, riya.token)).body.token;
    const [debt] = (await call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    expect(debt).toMatchObject({ from: 'Kabir', to: 'Riya', markable: true });
    expect((await call('POST', `/g/${token}/debts/${debt.ref}/paid-another-way`)).status).toBe(201);
    // The page's word settles it, outside the app; Riya can undo it if it never arrived.
    expect((await call<GroupGuestView>('GET', `/g/${token}`)).body.debts).toEqual([]);
    expect((await call<Debt[]>('GET', `${base}/debts`, undefined, riya.token)).body).toEqual([]);
  });
});

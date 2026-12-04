import { describe, expect, it } from 'vitest';

import type { Debt, Group, GroupGuestView, GroupLink, Settlement, User } from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import { SimulatedPayments } from './payments';

/**
 * Riya keeps a group in `currency` with Kabir, who hasn't joined but has a
 * Lightning address, so simulated payments could reach either of them.
 * Kabir paid 60 for dinner and Riya paid 20 for a cab, split equally: Riya
 * owes Kabir 20. The same setup in rupees is what a dollar group is held
 * against: there, Lightning pays it.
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

  it('can’t be paid over Lightning, where the same debt in rupees can', async () => {
    const usd = await setup('USD');
    const refused = await usd.call<{ code: string; message: string }>(
      'POST',
      `${usd.base}/settlements`,
      { ...usd.owed, rail: 'invoice' },
      usd.riya.token
    );
    expect(refused).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(refused.body.message).toContain('marking it settled');
    expect(await usd.call<Settlement[]>('GET', `${usd.base}/settlements`, undefined, usd.riya.token)).toMatchObject({ body: [] });

    const inr = await setup('INR');
    const paid = await inr.call<Settlement>('POST', `${inr.base}/settlements`, { ...inr.owed, rail: 'invoice' }, inr.riya.token);
    expect(paid.status).toBe(201);
  });

  it('is settled by marking it settled, at once, with who marked it kept', async () => {
    const { call, base, riya, owed, mRiya, debts } = await setup('USD');
    const marked = await call<Settlement>('POST', `${base}/settlements/manual`, { ...owed, note: 'Settled outside the app' }, riya.token);
    expect(marked.status).toBe(201);
    expect(marked.body).toMatchObject({ rail: 'manual', status: 'manually_confirmed', currency: 'USD', recordedByMemberId: mRiya });
    expect(await debts()).toEqual([]);
  });

  it('offers no payment on its link: only marking it paid, for the person owed to confirm', async () => {
    const { call, base, riya } = await setup('USD');
    const token = (await call<GroupLink>('POST', `${base}/link`, undefined, riya.token)).body.token;
    // Kabir has an address, which pays him in a rupee group. Here it doesn't.
    const [debt] = (await call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    expect(debt).toMatchObject({ from: 'Riya', to: 'Kabir', payable: false });
    expect(debt.upi).toBeUndefined();
    expect(await call('POST', `/g/${token}/debts/${debt.ref}/pay-link`)).toMatchObject({
      status: 409,
      body: { code: 'member_cannot_receive' },
    });
    // The same debt in rupees is paid from the page, over Lightning to Kabir's address.
    const inr = await setup('INR');
    const inrToken = (await inr.call<GroupLink>('POST', `${inr.base}/link`, undefined, inr.riya.token)).body.token;
    const [inrDebt] = (await inr.call<GroupGuestView>('GET', `/g/${inrToken}`)).body.debts;
    expect(inrDebt.payable).toBe(true);
    expect((await inr.call('POST', `/g/${inrToken}/debts/${inrDebt.ref}/pay-link`)).status).toBe(201);
  });

  it('lets the link mark a debt to someone who has joined as paid, which waits for them to confirm', async () => {
    const { call, base, riya, mKabir, mRiya } = await setup('USD');
    // Riya pays for the hotel: now Kabir owes her, and she has joined, so there is someone to confirm.
    await call(
      'POST',
      `${base}/expenses`,
      { description: 'Hotel', amount: 10_000, paidByMemberId: mRiya, splitMode: 'equal', parts: [mRiya, mKabir].map((memberId) => ({ memberId })) },
      riya.token
    );
    const token = (await call<GroupLink>('POST', `${base}/link`, undefined, riya.token)).body.token;
    const [debt] = (await call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    expect(debt).toMatchObject({ from: 'Kabir', to: 'Riya', payable: false, markable: true });
    expect((await call('POST', `/g/${token}/debts/${debt.ref}/paid-another-way`)).status).toBe(201);
    // A word from the page, not a payment: the debt stands until Riya confirms it.
    expect((await call<GroupGuestView>('GET', `/g/${token}`)).body.debts[0]).toMatchObject({ upiClaim: 'pending', claimAnotherWay: true });
    expect((await call<Debt[]>('GET', `${base}/debts`, undefined, riya.token)).body).toHaveLength(1);
  });
});

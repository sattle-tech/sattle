import { describe, expect, it } from 'vitest';

import type { Debt, Group, GroupLink, JoinView, Settlement, User } from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import { SimulatedPayments } from './payments';

type Err = { code?: string; message?: string };

/**
 * Riya made "Manali" in rupees with Kabir and Dev, who have both joined, and
 * Aman, a ghost. Riya paid for the cab, so each of the others owes her ₹10.
 */
async function setup() {
  const db = openDb(':memory:');
  const app = createApp({
    db,
    payments: (repo) =>
      new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  async function call<T = unknown>(method: string, path: string, body?: unknown, token?: string) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  }
  const signUp = async (displayName: string) =>
    (await call<{ user: User; token: string }>('POST', '/accounts', { displayName })).body;

  const riya = await signUp('Riya');
  const kabir = await signUp('Kabir');
  const dev = await signUp('Dev');
  const group = (await call<Group>('POST', '/groups', { name: 'Manali', currency: 'INR', memberNames: ['Kabir', 'Dev', 'Aman'] }, riya.token))
    .body;
  const [mRiya, mKabir, mDev, mAman] = group.memberIds;
  const base = `/groups/${group.id}`;
  const link = (await call<GroupLink>('POST', `${base}/link`, undefined, riya.token)).body.token;
  for (const [name, who] of [['Kabir', kabir], ['Dev', dev]] as const) {
    const offered = (await call<JoinView>('GET', `/join/${link}`)).body.members.find((m) => m.name === name)!;
    await call('POST', '/join', { token: link, ref: offered.ref }, who.token);
  }
  await call(
    'POST',
    `${base}/expenses`,
    { description: 'Cab', amount: 4000, paidByMemberId: mRiya, splitMode: 'equal', parts: group.memberIds.map((memberId) => ({ memberId })) },
    riya.token
  );

  const owes = async (from: string) =>
    (await call<Debt[]>('GET', `${base}/debts`, undefined, riya.token)).body.find((d) => d.fromMemberId === from && d.toMemberId === mRiya)
      ?.amount ?? 0;
  /** `by` marks `from`'s debt to Riya settled. */
  const mark = async (from: string, by: string) =>
    (await call<Settlement>('POST', `${base}/settlements/manual`, { fromMemberId: from, toMemberId: mRiya, amount: 1000 }, by)).body;
  const undo = (id: string, by?: string) => call<Settlement & Err>('POST', `/settlements/${id}/undo`, undefined, by);

  return { db, call, signUp, riya, kabir, dev, group, base, mRiya, mKabir, mDev, mAman, owes, mark, undo };
}

describe('POST /settlements/:id/undo', () => {
  it('lets the payer take back what they marked, and what it paid is owed again', async () => {
    const { kabir, mKabir, owes, mark, undo } = await setup();
    const marked = await mark(mKabir, kabir.token);
    expect(await owes(mKabir)).toBe(0);

    const res = await undo(marked.id, kabir.token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: marked.id, status: 'undone', updatedAt: marked.updatedAt, undone: { byMemberId: mKabir } });
    expect(await owes(mKabir)).toBe(1000);
  });

  it('lets the person owed say it never arrived', async () => {
    const { riya, kabir, mRiya, mKabir, owes, mark, undo } = await setup();
    const marked = await mark(mKabir, kabir.token);
    expect((await undo(marked.id, riya.token)).body).toMatchObject({ status: 'undone', undone: { byMemberId: mRiya } });
    expect(await owes(mKabir)).toBe(1000);
  });

  it('lets whoever marked it undo it, when that was someone else', async () => {
    const { dev, mDev, mAman, owes, mark, undo } = await setup();
    // Dev saw Aman, a ghost, pay Riya in cash.
    const marked = await mark(mAman, dev.token);
    expect(marked.recordedByMemberId).toBe(mDev);
    expect((await undo(marked.id, dev.token)).body).toMatchObject({ status: 'undone', undone: { byMemberId: mDev } });
    expect(await owes(mAman)).toBe(1000);
  });

  it('is nobody else’s to undo, in the group or out of it', async () => {
    const { signUp, kabir, dev, mKabir, owes, mark, undo } = await setup();
    const marked = await mark(mKabir, kabir.token);
    const res = await undo(marked.id, dev.token);
    expect(res).toMatchObject({ status: 400, body: { code: 'invalid_input', message: 'Only Kabir or Riya can undo this.' } });
    const stranger = await signUp('Zoe');
    expect((await undo(marked.id, stranger.token)).status).toBe(404);
    expect((await undo(marked.id)).status).toBe(401);
    expect(await owes(mKabir)).toBe(0);
  });

  it('names whoever marked it among those who can, when that was someone else', async () => {
    const { kabir, dev, mAman, mark, undo } = await setup();
    const marked = await mark(mAman, dev.token);
    expect((await undo(marked.id, kabir.token)).body.message).toBe('Only Aman or Riya, or Dev who marked it, can undo this.');
  });

  it('answers undoing it again with what it already is, and changes nothing', async () => {
    const { db, kabir, riya, mKabir, mark, undo } = await setup();
    const marked = await mark(mKabir, kabir.token);
    const first = (await undo(marked.id, kabir.token)).body;
    const again = await undo(marked.id, riya.token);
    expect(again).toMatchObject({ status: 200, body: first });
    expect((db.prepare('SELECT COUNT(*) AS n FROM settlements').get() as { n: number }).n).toBe(1);
  });

  it('won’t undo a Lightning payment, paid or under way: the money moved, or still could', async () => {
    const { db, riya, group, mRiya, mKabir, undo } = await setup();
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 500, 'INR', 'invoice', ?, ?, ?)`
    );
    insert.run('s-paid', group.id, mKabir, mRiya, 'confirmed', now, now);
    insert.run('s-open', group.id, mKabir, mRiya, 'awaiting_payment', now, now);
    expect(await undo('s-paid', riya.token)).toMatchObject({
      status: 409,
      body: { code: 'conflict', message: 'A payment over Lightning can’t be undone. The money has already moved.' },
    });
    expect(await undo('s-open', riya.token)).toMatchObject({
      status: 409,
      body: { code: 'conflict', message: 'This payment hasn’t been settled, so there’s nothing to undo.' },
    });
  });

  it('can be settled again once it is undone, and shows both in the history', async () => {
    const { call, base, riya, kabir, mKabir, owes, mark, undo } = await setup();
    const first = await mark(mKabir, kabir.token);
    await undo(first.id, riya.token);
    const second = await mark(mKabir, kabir.token);
    expect(await owes(mKabir)).toBe(0);

    const history = (await call<{ kind: string; id: string }[]>('GET', `${base}/history`, undefined, riya.token)).body;
    expect(history.slice(0, 3).map((e) => e.id)).toEqual([`settled-${second.id}`, `undone-${first.id}`, `settled-${first.id}`]);
  });
});

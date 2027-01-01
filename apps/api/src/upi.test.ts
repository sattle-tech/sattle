import { describe, expect, it } from 'vitest';

import type {
  Debt,
  Group,
  GroupGuestView,
  GroupLink,
  GuestView,
  HistoryEntry,
  JoinView,
  Member,
  Settlement,
  UpiOnGroupLink,
  UpiPayee,
  UpiProfile,
  User,
} from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import { SimulatedPayments } from './payments';

type Err = { code?: string; message?: string };

/**
 * A production-shaped server: no fixtures, no demo user. Riya made "Manali"
 * in rupees with Kabir and Aman as ghosts, Kabir has joined, and Riya paid
 * for the cab: Kabir and Aman each owe her ₹10. Riya has put her UPI ID on
 * her account.
 */
async function setup() {
  const db = openDb(':memory:');
  const app = createApp({
    db,
    payments: (repo) =>
      new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  async function call<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    token?: string,
    headers: Record<string, string> = {}
  ) {
    const all: Record<string, string> = { 'content-type': 'application/json', ...headers };
    if (token) all.authorization = `Bearer ${token}`;
    const res = await app.request(path, { method, headers: all, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  }
  const signUp = async (displayName: string) =>
    (await call<{ user: User; token: string }>('POST', '/accounts', { displayName })).body;

  const riya = await signUp('Riya');
  const kabir = await signUp('Kabir');
  const group = (await call<Group>('POST', '/groups', { name: 'Manali', currency: 'INR', memberNames: ['Kabir', 'Aman'] }, riya.token)).body;
  const [mRiya, mKabir, mAman] = group.memberIds;
  const base = `/groups/${group.id}`;

  /** Joins `as` to a group as the person called `name`, or as someone new, and `by` lets them in. */
  const join = async (groupId: string, name: string, as: string, by = riya.token) => {
    const link = (await call<GroupLink>('POST', `/groups/${groupId}/link`, undefined, by)).body.token;
    const offered = (await call<JoinView>('GET', `/join/${link}`)).body.members.find((m) => m.name === name);
    const asked = await call<{ id: string }>(
      'POST',
      '/join-requests',
      offered ? { token: link, ref: offered.ref } : { token: link, displayName: name },
      as
    );
    return call('POST', `/join-requests/${asked.body.id}/approve`, undefined, by);
  };
  await join(group.id, 'Kabir', kabir.token);

  await call(
    'POST',
    `${base}/expenses`,
    { description: 'Cab', amount: 3000, paidByMemberId: mRiya, splitMode: 'equal', parts: group.memberIds.map((memberId) => ({ memberId })) },
    riya.token
  );
  await call('PUT', '/me/upi', { upiId: 'riya@okhdfcbank' }, riya.token);

  const debts = async () => (await call<Debt[]>('GET', `${base}/debts`, undefined, riya.token)).body;
  const kabirOwes = async () => (await debts()).find((d) => d.fromMemberId === mKabir && d.toMemberId === mRiya)?.amount ?? 0;
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  return { db, call, signUp, join, riya, kabir, group, base, mRiya, mKabir, mAman, debts, kabirOwes, count };
}

describe('/me/upi', () => {
  it('starts empty, is set, and can be cleared', async () => {
    const { call, signUp } = await setup();
    const dev = await signUp('Dev');
    const none = { upiId: null, onGroupLinks: true };
    expect((await call<UpiProfile>('GET', '/me/upi', undefined, dev.token)).body).toEqual(none);

    const set = await call<UpiProfile>('PUT', '/me/upi', { upiId: '  Dev.D@OkAxis ' }, dev.token);
    expect(set).toEqual({ status: 200, body: { upiId: 'dev.d@okaxis', onGroupLinks: true } });
    expect((await call<UpiProfile>('GET', '/me/upi', undefined, dev.token)).body).toEqual({ upiId: 'dev.d@okaxis', onGroupLinks: true });

    expect((await call<UpiProfile>('DELETE', '/me/upi', undefined, dev.token)).body).toEqual(none);
    expect((await call<UpiProfile>('GET', '/me/upi', undefined, dev.token)).body).toEqual(none);
  });

  it('is on shared group links from the start, until the person turns it off', async () => {
    const { call, signUp } = await setup();
    const dev = await signUp('Dev');
    const links = (on: boolean) => call<UpiProfile>('PUT', '/me/upi/group-links', { on }, dev.token);

    await call('PUT', '/me/upi', { upiId: 'dev@okaxis' }, dev.token);
    expect((await call<UpiProfile>('GET', '/me/upi', undefined, dev.token)).body).toEqual({ upiId: 'dev@okaxis', onGroupLinks: true });
    expect((await links(false)).body).toEqual({ upiId: 'dev@okaxis', onGroupLinks: false });

    // It is their choice about shared links, not about one ID: a new one, or none, leaves it as they set it.
    expect((await call<UpiProfile>('PUT', '/me/upi', { upiId: 'dev@ybl' }, dev.token)).body.onGroupLinks).toBe(false);
    expect((await call<UpiProfile>('DELETE', '/me/upi', undefined, dev.token)).body.onGroupLinks).toBe(false);

    expect((await links(true)).body.onGroupLinks).toBe(true);
    expect((await call('PUT', '/me/upi/group-links', { on: 'yes' }, dev.token)).status).toBe(400);
  });

  it('can be chosen for one group, which wins over the choice for all of them', async () => {
    const { call, riya, group } = await setup();
    const path = `/me/upi/group-links/${group.id}`;
    const here = async (on: boolean | null) => (await call<UpiOnGroupLink>('PUT', path, { on }, riya.token)).body;
    const read = async () => (await call<UpiOnGroupLink>('GET', path, undefined, riya.token)).body;
    const everywhere = (on: boolean) => call('PUT', '/me/upi/group-links', { on }, riya.token);

    // Nothing chosen for this group, so it follows the one for all of them, which starts on.
    expect(await read()).toEqual({ on: true, choice: null });

    // Off here, and still on everywhere else.
    expect(await here(false)).toEqual({ on: false, choice: false });
    expect(await read()).toEqual({ on: false, choice: false });
    expect((await call<UpiProfile>('GET', '/me/upi', undefined, riya.token)).body.onGroupLinks).toBe(true);

    // Off everywhere, and on here.
    await everywhere(false);
    expect(await here(true)).toEqual({ on: true, choice: true });

    // No choice for this group again: it follows the one for all of them.
    expect(await here(null)).toEqual({ on: false, choice: null });
    await everywhere(true);
    expect(await read()).toEqual({ on: true, choice: null });

    // Like the one for all of them, it isn't about one ID.
    await here(false);
    await call('PUT', '/me/upi', { upiId: 'riya@ybl' }, riya.token);
    expect(await read()).toEqual({ on: false, choice: false });
  });

  it('is only for someone in the group, and takes on, off or no choice', async () => {
    const { call, riya, group, signUp } = await setup();
    const path = `/me/upi/group-links/${group.id}`;
    expect((await call('PUT', path, { on: 'yes' }, riya.token)).status).toBe(400);
    expect((await call('PUT', path, {}, riya.token)).status).toBe(400);

    const stranger = (await signUp('Stranger')).token;
    expect((await call('PUT', path, { on: false }, stranger)).status).toBe(404);
    expect((await call('GET', path, undefined, stranger)).status).toBe(404);
    expect((await call('GET', path)).status).toBe(401);
  });

  it('goes with the person when they leave the group, so whoever joins as that name next starts without it', async () => {
    const { db, call, base, kabir, group, mRiya, mKabir } = await setup();
    await call('PUT', `/me/upi/group-links/${group.id}`, { on: false }, kabir.token);
    const stored = () => db.prepare('SELECT upi_on_link FROM members WHERE id = ?').get(mKabir);
    expect(stored()).toEqual({ upi_on_link: 0 });

    // He settles what he owes Riya for the cab first: nobody leaves with a debt.
    expect((await call('POST', `${base}/settlements/manual`, { fromMemberId: mKabir, toMemberId: mRiya, amount: 1000 }, kabir.token)).status).toBe(201);
    expect((await call('POST', `${base}/leave`, undefined, kabir.token)).status).toBe(200);
    expect(stored()).toEqual({ upi_on_link: null });
  });

  it('refuses what isn’t a UPI ID, and says why for a Lightning address', async () => {
    const { call, riya } = await setup();
    const address = await call<Err>('PUT', '/me/upi', { upiId: 'riya@walletofsatoshi.com' }, riya.token);
    expect(address.status).toBe(400);
    expect(address.body).toMatchObject({ code: 'invalid_input' });
    expect(address.body.message).toMatch(/Lightning address/);
    expect((await call('PUT', '/me/upi', { upiId: 'riya' }, riya.token)).status).toBe(400);
    expect((await call<UpiProfile>('GET', '/me/upi', undefined, riya.token)).body.upiId).toBe('riya@okhdfcbank');
  });

  it('needs an account', async () => {
    const { call } = await setup();
    expect((await call('GET', '/me/upi')).status).toBe(401);
    expect((await call('PUT', '/me/upi', { upiId: 'x@ybl' })).status).toBe(401);
  });
});

describe('who can see a UPI ID', () => {
  it('tells the group who takes UPI, and never the ID', async () => {
    const { call, base, kabir, mRiya } = await setup();
    const members = (await call<Member[]>('GET', `${base}/members`, undefined, kabir.token)).body;
    expect(members.filter((m) => m.upi).map((m) => m.id)).toEqual([mRiya]);
    expect(members.find((m) => m.id !== mRiya)).not.toHaveProperty('upi');
    expect(JSON.stringify(members)).not.toContain('okhdfcbank');
  });

  it('gives it to someone who owes them', async () => {
    const { call, base, kabir, mRiya } = await setup();
    const res = await call<UpiPayee>('GET', `${base}/members/${mRiya}/upi`, undefined, kabir.token);
    expect(res).toEqual({ status: 200, body: { upiId: 'riya@okhdfcbank', name: 'Riya' } });
  });

  it('keeps it from someone in the group who owes them nothing, and from anyone outside it', async () => {
    const { call, signUp, join, group, base, riya, mRiya } = await setup();
    const dev = await signUp('Dev');
    await join(group.id, 'Dev', dev.token);
    const inGroup = await call<Err>('GET', `${base}/members/${mRiya}/upi`, undefined, dev.token);
    expect(inGroup.status).toBe(409);
    expect(JSON.stringify(inGroup.body)).not.toContain('okhdfcbank');
    expect((await call('GET', `${base}/members/${mRiya}/upi`, undefined, riya.token)).status).toBe(409);
    expect((await call('GET', `${base}/members/${mRiya}/upi`, undefined, (await signUp('Stranger')).token)).status).toBe(404);
    expect((await call('GET', `${base}/members/${mRiya}/upi`)).status).toBe(401);
  });

  it('says so when the person owed has no UPI ID, or the group isn’t in rupees', async () => {
    const { call, signUp, join, base, riya, kabir, mRiya } = await setup();
    await call('DELETE', '/me/upi', undefined, riya.token);
    expect((await call<Err>('GET', `${base}/members/${mRiya}/upi`, undefined, kabir.token)).body).toMatchObject({ code: 'member_cannot_receive' });

    await call('PUT', '/me/upi', { upiId: 'riya@okhdfcbank' }, riya.token);
    const usd = (await call<Group>('POST', '/groups', { name: 'NYC', currency: 'USD', memberNames: ['Kabir'] }, riya.token)).body;
    const k2 = await signUp('Kabir');
    await join(usd.id, 'Kabir', k2.token);
    await call(
      'POST',
      `/groups/${usd.id}/expenses`,
      { description: 'Cab', amount: 2000, paidByMemberId: usd.memberIds[0], splitMode: 'equal', parts: usd.memberIds.map((memberId) => ({ memberId })) },
      riya.token
    );
    const res = await call<Err>('GET', `/groups/${usd.id}/members/${usd.memberIds[0]}/upi`, undefined, k2.token);
    expect(res.status).toBe(400);
    const paid = await call<Err>(
      'POST',
      `/groups/${usd.id}/upi-payments`,
      { fromMemberId: usd.memberIds[1], toMemberId: usd.memberIds[0], amount: 1000, byPayer: true },
      k2.token
    );
    expect(paid.status).toBe(400);
  });
});

describe('POST /groups/:id/upi-payments', () => {
  type T = Awaited<ReturnType<typeof setup>>;
  /** Kabir's phone, passing on what his UPI app said about paying Riya the ₹10 he owes. */
  const report = (t: T, body: Record<string, unknown> = {}, as = t.kabir.token, headers?: Record<string, string>) =>
    t.call<Settlement & Err>(
      'POST',
      `${t.base}/upi-payments`,
      { fromMemberId: t.mKabir, toMemberId: t.mRiya, amount: 1000, ...body },
      as,
      headers
    );

  it('settles the debt on the spot, on the word of the payer’s UPI app, and keeps what it handed back', async () => {
    const t = await setup();
    const res = await report(t, { txnId: 'AXI8f2c9d', approvalRef: '412345678901' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      rail: 'upi',
      status: 'manually_confirmed',
      amount: 1000,
      note: 'Paid by UPI',
      // Kabir's app said so, so it is his word, not Riya's.
      recordedByMemberId: t.mKabir,
    });
    // The app sent no reference of the link's own, so none is kept as an empty one.
    expect(res.body.upi).toEqual({ txnId: 'AXI8f2c9d', approvalRef: '412345678901' });

    // It has moved, and nothing is waiting on Riya.
    expect(await t.kabirOwes()).toBe(0);
  });

  it('keeps the link’s own reference when the app sent one back, and shows all three in the history', async () => {
    const t = await setup();
    const paid = (await report(t, { txnId: 'AXI8f2c9d', approvalRef: '412345678901', txnRef: 'SATTLE42' })).body;
    expect(paid.upi).toEqual({ txnId: 'AXI8f2c9d', approvalRef: '412345678901', txnRef: 'SATTLE42' });

    const history = (await t.call<HistoryEntry[]>('GET', `${t.base}/history`, undefined, t.riya.token)).body;
    expect(history[0]).toEqual({ kind: 'settled', id: `settled-${paid.id}`, at: paid.updatedAt, byMemberId: t.mKabir, settlement: paid });
  });

  it('takes whichever ids the app gave, down to none, and refuses one sent empty or too long', async () => {
    const t = await setup();
    expect((await report(t, { amount: 400, approvalRef: '412345678901' })).body.upi).toEqual({ approvalRef: '412345678901' });
    // An app that says it went through and gives nothing to check it by. It is still its word.
    expect((await report(t, { amount: 400 })).body.upi).toEqual({});

    expect((await report(t, { amount: 100, txnId: '   ' })).status).toBe(400);
    expect((await report(t, { amount: 100, approvalRef: '9'.repeat(65) })).status).toBe(400);
    expect(await t.kabirOwes()).toBe(200);
  });

  it('keeps which app it was paid in, when the phone names one', async () => {
    const t = await setup();
    const byApp = (await report(t, { amount: 300, txnId: 'AXI8f2c9d', approvalRef: '412345678901', paidWith: 'CRED' })).body;
    expect(byApp.upi).toEqual({ txnId: 'AXI8f2c9d', approvalRef: '412345678901', paidWith: 'CRED' });
    // Paid by hand in an app that was opened plain: no ids, no reference, still the app.
    const byHand = (await report(t, { amount: 300, byPayer: true, paidWith: ' Google Pay ' })).body;
    expect(byHand.upi).toEqual({ byPayer: true, paidWith: 'Google Pay' });

    // It is metadata: a blank name is none and a long one is cut, and neither refuses the report.
    expect((await report(t, { amount: 200, paidWith: '  ' })).body.upi).toEqual({});
    expect((await report(t, { amount: 200, paidWith: 'x'.repeat(65) })).body.upi).toEqual({ paidWith: 'x'.repeat(64) });
    expect(await t.kabirOwes()).toBe(0);
  });

  it('settles the same way on the payer’s own word, with the reference they typed in', async () => {
    const t = await setup();
    // An iPhone or a browser: no app reported, so there are no ids, only what Kabir copied out of his UPI app.
    const res = await report(t, { reference: ' 4123 4567 8901 ' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ rail: 'upi', status: 'manually_confirmed', recordedByMemberId: t.mKabir });
    // A reference only comes from the payer, so sending one says it was him and not an app.
    expect(res.body.upi).toEqual({ byPayer: true, reference: '412345678901' });
    expect(await t.kabirOwes()).toBe(0);
  });

  it('settles on the payer’s word with no reference at all, and keeps it apart from what an app reported', async () => {
    const t = await setup();
    const bare = await report(t, { amount: 400, byPayer: true });
    expect(bare.status).toBe(201);
    expect(bare.body.upi).toEqual({ byPayer: true });
    // The box left empty, or with only spaces in it, is the same thing.
    expect((await report(t, { amount: 400, byPayer: true, reference: '   ' })).body.upi).toEqual({ byPayer: true });
    // An app that reported and gave nothing is not marked as the payer's own word.
    expect((await report(t, { amount: 200 })).body.upi).toEqual({});
    expect(await t.kabirOwes()).toBe(0);
  });

  it('refuses a reference that couldn’t be one, and says what one is', async () => {
    const t = await setup();
    const res = await report(t, { reference: 'yes it went through' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: 'invalid_input',
      message: 'That doesn’t look like a UPI reference. It’s the number your UPI app shows for the payment, usually 12 digits.',
    });
    expect(await t.kabirOwes()).toBe(1000);
  });

  it('is kept whatever is owed by now, from an app that says what it knew of, and what’s over is owed back', async () => {
    const t = await setup();
    const [cab] = (await t.call<{ id: string }[]>('GET', `${t.base}/expenses`, undefined, t.riya.token)).body;
    expect((await t.call('DELETE', `${t.base}/expenses/${cab!.id}`, undefined, t.riya.token)).status).toBe(200);
    // An app from before this is told as it always was.
    expect((await report(t, {})).status).toBe(409);
    expect(await report(t, { seen: [] })).toMatchObject({ status: 201, body: { rail: 'upi', amount: 1000 } });
    expect(await t.debts()).toMatchObject([{ fromMemberId: t.mRiya, toMemberId: t.mKabir, amount: 1000 }]);
  });

  it('isn’t counted twice when it was marked settled meanwhile', async () => {
    const t = await setup();
    const marked = await t.call<Settlement>(
      'POST',
      `${t.base}/settlements/manual`,
      { fromMemberId: t.mKabir, toMemberId: t.mRiya, amount: 1000 },
      t.riya.token
    );
    expect(marked.status).toBe(201);
    expect(await report(t, { seen: [] })).toMatchObject({ status: 200, body: { id: marked.body.id, rail: 'manual' } });
    expect(await t.kabirOwes()).toBe(0);

    // It was known of before this one was paid, so this is another, and is owed back: by Aman, who still owes Riya as much.
    expect(await report(t, { seen: [marked.body.id] })).toMatchObject({ status: 201, body: { rail: 'upi', amount: 1000 } });
    expect(await t.debts()).toMatchObject([{ fromMemberId: t.mAman, toMemberId: t.mKabir, amount: 1000 }]);
    // Still only the payer's to say, and only of two people in the group.
    expect((await report(t, { seen: [] }, t.riya.token)).status).toBe(400);
    expect((await report(t, { seen: [], toMemberId: 'm-nobody' })).status).toBe(404);
  });

  it('is the payer’s to report, for no more than is owed, to someone who takes UPI', async () => {
    const t = await setup();
    const { call, base, riya, kabir, mRiya, mKabir, mAman } = t;
    // Riya can't say Kabir's app paid her, and Kabir can't say Aman's did.
    expect((await report(t, {}, riya.token)).status).toBe(400);
    expect((await report(t, { fromMemberId: mAman }, kabir.token)).status).toBe(400);
    expect((await report(t, { amount: 1001 })).status).toBe(409);
    expect((await report(t, { fromMemberId: mRiya, toMemberId: mKabir, amount: 100 }, riya.token)).status).toBe(409);
    expect((await call('POST', `${base}/upi-payments`, { fromMemberId: mKabir, toMemberId: mRiya, amount: 1000 })).status).toBe(401);

    await call('DELETE', '/me/upi', undefined, riya.token);
    expect((await report(t)).body).toMatchObject({ code: 'member_cannot_receive' });
    expect(await t.kabirOwes()).toBe(1000);
  });

  it('is for a group in rupees', async () => {
    const { call, signUp, join, riya } = await setup();
    const usd = (await call<Group>('POST', '/groups', { name: 'NYC', currency: 'USD', memberNames: ['Kabir'] }, riya.token)).body;
    const k2 = await signUp('Kabir');
    await join(usd.id, 'Kabir', k2.token);
    await call(
      'POST',
      `/groups/${usd.id}/expenses`,
      { description: 'Cab', amount: 2000, paidByMemberId: usd.memberIds[0], splitMode: 'equal', parts: usd.memberIds.map((memberId) => ({ memberId })) },
      riya.token
    );
    const res = await call<Err>(
      'POST',
      `/groups/${usd.id}/upi-payments`,
      { fromMemberId: usd.memberIds[1], toMemberId: usd.memberIds[0], amount: 1000, txnId: 'AXI1' },
      k2.token
    );
    expect(res.status).toBe(400);
  });

  it('answers a retry with the same settlement, not a second one', async () => {
    const t = await setup();
    const key = { 'idempotency-key': 'paid-1' };
    const first = await report(t, { amount: 400, txnId: 'AXI8f2c9d' }, t.kabir.token, key);
    const again = await report(t, { amount: 400, txnId: 'AXI8f2c9d' }, t.kabir.token, key);
    expect(again.body.id).toBe(first.body.id);
    expect(await t.kabirOwes()).toBe(600);
  });

  it('waits for a Lightning payment that is under way for the same debt', async () => {
    const t = await setup();
    const now = new Date().toISOString();
    t.db
      .prepare(
        `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
         VALUES ('s-open', ?, ?, ?, 100, 'INR', 'invoice', 'created', ?, ?)`
      )
      .run(t.group.id, t.mKabir, t.mRiya, now, now);
    expect((await report(t, { txnId: 'AXI8f2c9d' })).status).toBe(409);
    // Unless the money has gone: refused, it would be owed still, and paid again.
    expect(await report(t, { txnId: 'AXI8f2c9d', seen: [] })).toMatchObject({ status: 201, body: { rail: 'upi', amount: 1000 } });
    expect(await t.kabirOwes()).toBe(0);
  });
});

describe('what app builds up to v0.2.9 still ask for', () => {
  it('answers a group’s UPI claims with none, for members only', async () => {
    const { call, base, riya, kabir, signUp } = await setup();
    expect(await call('GET', `${base}/upi-claims`, undefined, kabir.token)).toEqual({ status: 200, body: [] });
    expect(await call('GET', `${base}/upi-claims`, undefined, riya.token)).toEqual({ status: 200, body: [] });
    const stranger = await signUp('Zoe');
    expect((await call('GET', `${base}/upi-claims`, undefined, stranger.token)).status).toBe(404);
  });

  it('settles a debt the group page says was paid by UPI at the old path, as at the new one', async () => {
    const { call, base, riya, mAman, kabirOwes } = await setup();
    const token = (await call<{ token: string }>('POST', `${base}/link`, undefined, riya.token)).body.token;
    const debts = async () => (await call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    const ref = (await debts()).find((d) => d.from === 'Aman')!.ref;
    expect(await call('POST', `/g/${token}/debts/${ref}/upi-claims`)).toEqual({ status: 201, body: { ok: true } });
    expect((await debts()).map((d) => d.from)).toEqual(['Kabir']);
    const [made] = (await call<Settlement[]>('GET', `${base}/settlements`, undefined, riya.token)).body;
    expect(made).toMatchObject({ fromMemberId: mAman, rail: 'upi', status: 'manually_confirmed', viaLink: true });
    expect(await kabirOwes()).toBe(1000);
  });
});

describe('UPI on a group link', () => {
  /** Riya shares the group link. Answers with helpers for the page. */
  async function shared() {
    const t = await setup();
    const token = (await t.call<{ token: string }>('POST', `${t.base}/link`, undefined, t.riya.token)).body.token;
    const view = async () => (await t.call<GroupGuestView>('GET', `/g/${token}`)).body;
    const debtOf = async (from: string) => (await view()).debts.find((d) => d.from === from)!;
    const payee = async (from: string) => t.call<UpiPayee & Err>('GET', `/g/${token}/debts/${(await debtOf(from)).ref}/upi`);
    const say = async (from: string, headers?: Record<string, string>) =>
      t.call<Err>('POST', `/g/${token}/debts/${(await debtOf(from)).ref}/paid-by-upi`, undefined, undefined, headers);
    const onLinks = (on: boolean) => t.call<UpiProfile>('PUT', '/me/upi/group-links', { on }, t.riya.token);
    return { ...t, token, view, debtOf, payee, say, onLinks };
  }

  it('is offered from the start to someone who has given a UPI ID, and never to someone who hasn’t', async () => {
    const { call, base, riya, group, token, mKabir, view, debtOf, payee, count } = await shared();
    expect((await debtOf('Kabir')).upi).toBe(true);
    expect((await payee('Kabir')).body).toEqual({ upiId: 'riya@okhdfcbank', name: 'Riya' });

    // Kabir has joined and given no UPI ID. Now he is the one owed.
    await call(
      'POST',
      `${base}/expenses`,
      { description: 'Hotel', amount: 9000, paidByMemberId: mKabir, splitMode: 'equal', parts: group.memberIds.map((memberId) => ({ memberId })) },
      riya.token
    );
    const toKabir = (await view()).debts.filter((d) => d.to === 'Kabir');
    expect(toKabir.length).toBeGreaterThan(0);
    for (const d of toKabir) {
      expect(d.upi).toBeUndefined();
      expect((await call('GET', `/g/${token}/debts/${d.ref}/upi`)).status).toBe(409);
      expect((await call('POST', `/g/${token}/debts/${d.ref}/paid-by-upi`)).status).toBe(409);
    }
    expect(count('settlements')).toBe(0);
  });

  it('offers it on each debt to them, and gives the ID only for the debt someone asks to pay', async () => {
    const { view, debtOf, payee } = await shared();
    expect((await debtOf('Kabir')).upi).toBe(true);
    expect((await debtOf('Aman')).upi).toBe(true);
    expect(JSON.stringify(await view())).not.toContain('riya@okhdfcbank');

    const res = await payee('Aman');
    expect(res).toEqual({ status: 200, body: { upiId: 'riya@okhdfcbank', name: 'Riya' } });
  });

  it('stops when they turn it off, and says so apart in a group that isn’t in rupees', async () => {
    const { call, riya, debtOf, payee, onLinks } = await shared();
    await onLinks(false);
    expect((await debtOf('Kabir')).upi).toBeUndefined();
    expect((await payee('Kabir')).status).toBe(409);

    await onLinks(true);
    const usd = (await call<Group>('POST', '/groups', { name: 'NYC', currency: 'USD', memberNames: ['Kabir'] }, riya.token)).body;
    await call(
      'POST',
      `/groups/${usd.id}/expenses`,
      { description: 'Cab', amount: 3000, paidByMemberId: usd.memberIds[0], splitMode: 'equal', parts: usd.memberIds.map((memberId) => ({ memberId })) },
      riya.token
    );
    const token = (await call<{ token: string }>('POST', `/groups/${usd.id}/link`, undefined, riya.token)).body.token;
    const debt = (await call<GroupGuestView>('GET', `/g/${token}`)).body.debts[0];
    // Not `upi`: an app from before this would ask for the cents as if they were paise.
    expect(debt.upi).toBeUndefined();
    expect(debt.upiInRupees).toBe(true);
    expect((await call('GET', `/g/${token}/debts/${debt.ref}/upi`)).status).toBe(200);
    await onLinks(false);
    expect((await call<GroupGuestView>('GET', `/g/${token}`)).body.debts[0].upiInRupees).toBeUndefined();
    expect((await call('GET', `/g/${token}/debts/${debt.ref}/upi`)).status).toBe(409);
  });

  it('settles the debt at once when the page says it was paid, marked as said on the link', async () => {
    const { call, base, riya, mAman, mRiya, view, say, debts } = await shared();
    expect((await say('Aman')).status).toBe(201);
    expect((await view()).debts.map((d) => d.from)).toEqual(['Kabir']);
    expect((await debts()).find((d) => d.fromMemberId === mAman)).toBeUndefined();

    const [made] = (await call<Settlement[]>('GET', `${base}/settlements`, undefined, riya.token)).body;
    expect(made).toMatchObject({
      fromMemberId: mAman,
      toMemberId: mRiya,
      amount: 1000,
      rail: 'upi',
      status: 'manually_confirmed',
      note: 'Paid by UPI',
      viaLink: true,
    });
    // Whoever held the link isn't known, so nobody is named as having said it.
    expect(made.recordedByMemberId).toBeUndefined();
  });

  it('settles part of it when the page says how much was paid, and the rest stays owed', async () => {
    const { call, base, riya, token, mAman, view, debtOf, debts, count } = await shared();
    const { ref } = await debtOf('Aman');
    const path = `/g/${token}/debts/${ref}/paid-by-upi`;
    expect(await call('POST', path, { amount: 1001 })).toMatchObject({ status: 409, body: { code: 'conflict' } });
    expect(count('settlements')).toBe(0);

    expect((await call('POST', path, { amount: 250 })).status).toBe(201);
    const [made] = (await call<Settlement[]>('GET', `${base}/settlements`, undefined, riya.token)).body;
    expect(made).toMatchObject({ fromMemberId: mAman, amount: 250, rail: 'upi', note: 'Paid by UPI', viaLink: true });
    expect((await debts()).find((d) => d.fromMemberId === mAman)?.amount).toBe(750);
    expect((await view()).debts.find((d) => d.ref === ref)?.amount).toBe(750);
  });

  it('can be undone by the person owed, and the page can then say it again', async () => {
    const { call, base, riya, view, say } = await shared();
    await say('Aman');
    const [made] = (await call<Settlement[]>('GET', `${base}/settlements`, undefined, riya.token)).body;
    expect((await call('POST', `/settlements/${made.id}/undo`, undefined, riya.token)).status).toBe(200);
    expect((await view()).debts.map((d) => d.from).sort()).toEqual(['Aman', 'Kabir']);
    expect((await say('Aman')).status).toBe(201);
    expect((await view()).debts.map((d) => d.from)).toEqual(['Kabir']);
  });

  it('is 410 for a debt that has been settled, and 404 on a link that was turned off', async () => {
    const { call, base, riya, token, debtOf, mAman, mRiya } = await shared();
    const { ref } = await debtOf('Aman');
    await call('POST', `${base}/settlements/manual`, { fromMemberId: mAman, toMemberId: mRiya, amount: 1000 }, riya.token);
    expect((await call('GET', `/g/${token}/debts/${ref}/upi`)).status).toBe(410);
    expect((await call('POST', `/g/${token}/debts/${ref}/paid-by-upi`)).status).toBe(410);

    await call('DELETE', `${base}/link`, undefined, riya.token);
    expect((await call('GET', `/g/${token}/debts/${ref}/upi`)).status).toBe(404);
  });

  it('follows what the person owed chose for this group over what they chose for all of them', async () => {
    const { call, riya, group, debtOf, payee, say, onLinks } = await shared();
    const here = (on: boolean | null) => call('PUT', `/me/upi/group-links/${group.id}`, { on }, riya.token);
    const goa = (await call<Group>('POST', '/groups', { name: 'Goa', currency: 'INR', memberNames: ['Kabir'] }, riya.token)).body;
    await call(
      'POST',
      `/groups/${goa.id}/expenses`,
      { description: 'Cab', amount: 3000, paidByMemberId: goa.memberIds[0], splitMode: 'equal', parts: goa.memberIds.map((memberId) => ({ memberId })) },
      riya.token
    );
    const theirs = (await call<{ token: string }>('POST', `/groups/${goa.id}/link`, undefined, riya.token)).body.token;
    const inGoa = async () => (await call<GroupGuestView>('GET', `/g/${theirs}`)).body.debts[0].upi;

    // On for all her groups, off for this one: the page can neither see the ID nor say it was paid.
    await here(false);
    expect((await debtOf('Kabir')).upi).toBeUndefined();
    expect((await payee('Kabir')).status).toBe(409);
    expect((await say('Kabir')).status).toBe(409);
    expect(await inGoa()).toBe(true);

    // Off for all her groups, on for this one.
    await onLinks(false);
    await here(true);
    expect((await debtOf('Kabir')).upi).toBe(true);
    expect((await payee('Kabir')).body).toEqual({ upiId: 'riya@okhdfcbank', name: 'Riya' });
    expect(await inGoa()).toBeUndefined();

    // With no choice for this one it follows the rest again.
    await here(null);
    expect((await debtOf('Kabir')).upi).toBeUndefined();
  });
});

describe('a debt that could be paid by UPI or Lightning, settled some other way', () => {
  it('shows a pay link settled, with nothing left to pay, once it is marked settled', async () => {
    const { call, riya, base, mRiya, mKabir } = await setup();
    // The link the group's page hands out for Kabir's debt.
    const page = (await call<GroupLink>('POST', `${base}/link`, undefined, riya.token)).body.token;
    const ref = (await call<GroupGuestView>('GET', `/g/${page}`)).body.debts.find((d) => d.from === 'Kabir' && d.to === 'Riya')!.ref;
    const link = (await call<{ token: string }>('POST', `/g/${page}/debts/${ref}/pay-link`)).body;
    // Kabir paid Riya in cash, and she marks it settled from the app.
    await call('POST', `${base}/settlements/manual`, { fromMemberId: mKabir, toMemberId: mRiya, amount: 1000 }, riya.token);

    const view = (await call<GuestView>('GET', `/s/${link.token}`)).body;
    expect(view.settlement).toMatchObject({ amount: 1000, status: 'manually_confirmed' });
    expect((await call<Err>('GET', `/s/${link.token}/upi`)).body.code).toBe('link_expired');
    expect((await call<Err>('POST', `/s/${link.token}/paid-by-upi`)).body.code).toBe('link_expired');
  });
});

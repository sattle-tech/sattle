import { describe, expect, it } from 'vitest';

import type { Debt, Group, GuestView, Settlement, User } from '@sattle/core';

import { createApp } from './app';
import { migrate, openDb } from './db';
import { SimulatedPayments } from './payments';

/**
 * A database as production's is before 032: claims still in upi_claims. The
 * table is put back as 014, 015, 020 and 026 left it, and 032 is run again.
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
  const riya = (await call<{ user: User; token: string }>('POST', '/accounts', { displayName: 'Riya' })).body;
  /** A group Riya paid ₹10 a head for, so each of the others owes her ₹10. */
  const group = async (name: string, others: string[]) => {
    const g = (await call<Group>('POST', '/groups', { name, currency: 'INR', memberNames: others }, riya.token)).body;
    await call(
      'POST',
      `/groups/${g.id}/expenses`,
      { description: 'Cab', amount: 1000 * g.memberIds.length, paidByMemberId: g.memberIds[0], splitMode: 'equal', parts: g.memberIds.map((memberId) => ({ memberId })) },
      riya.token
    );
    return g;
  };
  const debts = async (g: Group) => (await call<Debt[]>('GET', `/groups/${g.id}/debts`, undefined, riya.token)).body;

  db.exec(`
    CREATE TABLE upi_claims (
      id              TEXT PRIMARY KEY,
      group_id        TEXT NOT NULL REFERENCES expense_groups(id),
      from_member_id  TEXT NOT NULL REFERENCES members(id),
      to_member_id    TEXT NOT NULL REFERENCES members(id),
      amount          INTEGER NOT NULL CHECK (amount > 0),
      reference       TEXT,
      status          TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      via_link        INTEGER NOT NULL DEFAULT 0,
      pay_link_token  TEXT,
      another_way     INTEGER NOT NULL DEFAULT 0,
      UNIQUE (group_id, from_member_id, to_member_id)
    )`);
  const claim = (c: {
    id: string;
    g: Group;
    from: string;
    amount?: number;
    status?: 'pending' | 'declined';
    reference?: string;
    viaLink?: boolean;
    anotherWay?: boolean;
    payLink?: string;
  }) =>
    db
      .prepare(
        `INSERT INTO upi_claims (id, group_id, from_member_id, to_member_id, amount, reference, status, created_at, via_link, pay_link_token, another_way)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        c.id, c.g.id, c.from, c.g.memberIds[0], c.amount ?? 1000, c.reference ?? null, c.status ?? 'pending',
        '2026-12-01T10:00:00.000Z', c.viaLink ? 1 : 0, c.payLink ?? null, c.anotherWay ? 1 : 0
      );
  /** 032 again, on the database as it now is. */
  const run032 = () => {
    db.prepare('DELETE FROM schema_migrations WHERE name = ?').run('032_no_upi_claims.sql');
    migrate(db);
  };
  const settlementsOf = (g: Group) =>
    db.prepare('SELECT * FROM settlements WHERE group_id = ? ORDER BY from_member_id').all(g.id) as Record<string, unknown>[];

  return { db, call, riya, group, debts, claim, run032, settlementsOf };
}

describe('032 carries waiting claims over before it drops them', () => {
  it('settles one said in the app on the payer’s word, with the reference they gave', async () => {
    const { group, debts, claim, run032, call, riya } = await setup();
    const g = await group('Manali', ['Kabir']);
    const [, kabir] = g.memberIds;
    claim({ id: 'uc-1', g, from: kabir, reference: '412345678901' });
    run032();

    expect(await debts(g)).toEqual([]);
    const [s] = (await call<Settlement[]>('GET', `/groups/${g.id}/settlements`, undefined, riya.token)).body;
    expect(s).toMatchObject({
      fromMemberId: kabir,
      toMemberId: g.memberIds[0],
      amount: 1000,
      rail: 'upi',
      status: 'manually_confirmed',
      note: 'Paid by UPI',
      recordedByMemberId: kabir,
      upi: { byPayer: true, reference: '412345678901' },
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    });
    expect(s.viaLink).toBeUndefined();
  });

  it('settles one said on a shared link as said there, another way outside the app, and ties it to its pay link', async () => {
    const { db, group, debts, claim, run032, call, riya } = await setup();
    const g = await group('Manali', ['Kabir', 'Dev']);
    const [, kabir, dev] = g.memberIds;
    db.prepare(
      `INSERT INTO pay_links (token, group_id, from_member_id, to_member_id, amount, created_by_user_id, created_at)
       VALUES ('pl-1', ?, ?, ?, 1000, ?, '2026-12-01T09:00:00.000Z')`
    ).run(g.id, kabir, g.memberIds[0], riya.user.id);
    claim({ id: 'uc-1', g, from: kabir, viaLink: true, payLink: 'pl-1' });
    claim({ id: 'uc-2', g, from: dev, viaLink: true, anotherWay: true });
    run032();

    expect(await debts(g)).toEqual([]);
    const all = (await call<Settlement[]>('GET', `/groups/${g.id}/settlements`, undefined, riya.token)).body;
    const byKabir = all.find((s) => s.fromMemberId === kabir)!;
    const byDev = all.find((s) => s.fromMemberId === dev)!;
    expect(byKabir).toMatchObject({ rail: 'upi', note: 'Paid by UPI', viaLink: true, status: 'manually_confirmed' });
    expect(byDev).toMatchObject({ rail: 'manual', note: 'Paid another way', viaLink: true, status: 'manually_confirmed' });
    for (const s of [byKabir, byDev]) {
      expect(s.recordedByMemberId).toBeUndefined();
      expect(s.upi).toBeUndefined();
    }
    // The pay link shows it paid.
    expect((await call<GuestView>('GET', '/s/pl-1')).body.settlement).toMatchObject({ id: byKabir.id, status: 'manually_confirmed' });
    // And the person owed can undo it like any other.
    expect((await call('POST', `/settlements/${byDev.id}/undo`, undefined, riya.token)).status).toBe(200);
  });

  it('drops one the person owed said didn’t arrive, one that no longer fits, and one with a Lightning payment under way', async () => {
    const { db, group, debts, claim, run032, settlementsOf } = await setup();
    const g = await group('Goa', ['Kabir', 'Zed', 'Yuv']);
    const [riya, kabir, zed, yuv] = g.memberIds;
    claim({ id: 'uc-1', g, from: kabir, status: 'declined' });
    claim({ id: 'uc-2', g, from: zed, amount: 2000 });
    claim({ id: 'uc-3', g, from: yuv });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
       VALUES ('s-open', ?, ?, ?, 1000, 'INR', 'invoice', 'created', ?, ?)`
    ).run(g.id, yuv, riya, now, now);
    const before = await debts(g);
    run032();

    expect(await debts(g)).toEqual(before);
    expect(settlementsOf(g).map((s) => s.id)).toEqual(['s-open']);
  });

  it('leaves the table gone, and does nothing when run again', async () => {
    const { db, group, debts, claim, run032, settlementsOf } = await setup();
    const g = await group('Manali', ['Kabir']);
    const [, kabir] = g.memberIds;
    claim({ id: 'uc-1', g, from: kabir });
    run032();
    expect(settlementsOf(g)).toHaveLength(1);
    expect(await debts(g)).toEqual([]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'upi_claims'").get()).toBeUndefined();
    // Run on a database without the table, it does nothing.
    run032();
    expect(settlementsOf(g)).toHaveLength(1);
  });
});

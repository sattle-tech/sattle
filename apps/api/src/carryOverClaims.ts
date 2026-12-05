/**
 * Run just before migration 032 drops upi_claims. A claim still waiting is
 * someone's word that they paid, and under the rules since 031 that word
 * settles a debt at once. So each one is carried over as the settlement it
 * would be now, and the person owed can still undo it:
 *
 *   said on a shared link   via_link, nobody named, tied to the pay link it
 *                           was said from; rail `manual` for "paid another
 *                           way", `upi` otherwise
 *   said in the app         the payer's word (upi.byPayer), with the
 *                           reference they gave
 *
 * Only while it still fits: the pair still owes at least the claim, worked
 * out as the group works out debts, and no Lightning payment for it is under
 * way. Oldest first, each counted before the next is checked. A claim the
 * person owed said didn't arrive, or one that no longer fits, goes with the
 * table.
 *
 * Self-contained on purpose: it reads the few columns it needs rather than
 * going through the repo, whose statements follow the newest schema.
 */

import { randomUUID } from 'node:crypto';

import { groupDebts, isInProgress, type Expense, type Settlement } from '@sattle/core';

import type { Db } from './db';

type Row = Record<string, unknown>;

export function carryOverClaims(db: Db): number {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'upi_claims'").get();
  if (!exists) return 0;
  const claims = db
    .prepare("SELECT * FROM upi_claims WHERE status = 'pending' ORDER BY created_at, rowid")
    .all() as Row[];
  if (claims.length === 0) return 0;

  const groupOf = db.prepare('SELECT id, currency, simplify_debts FROM expense_groups WHERE id = ?');
  const memberIdsOf = db.prepare('SELECT id FROM members WHERE group_id = ? ORDER BY position');
  const expensesOf = db.prepare('SELECT amount, paid_by_member_id, parts FROM expenses WHERE group_id = ?');
  const settlementsOf = db.prepare(
    'SELECT from_member_id, to_member_id, amount, status, quote FROM settlements WHERE group_id = ?'
  );
  const insert = db.prepare(
    `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, note,
                              recorded_by_member_id, via_link, upi_receipt, pay_link_token, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'manually_confirmed', ?, ?, ?, ?, ?, ?, ?)`
  );

  let carried = 0;
  for (const c of claims) {
    const g = groupOf.get(c.group_id as string) as Row | undefined;
    if (!g) continue;
    const group = {
      id: g.id as string,
      simplifyDebts: Boolean(g.simplify_debts),
      memberIds: (memberIdsOf.all(g.id as string) as Row[]).map((m) => m.id as string),
    };
    const expenses = (expensesOf.all(group.id) as Row[]).map(
      (e) => ({ amount: e.amount, paidByMemberId: e.paid_by_member_id, parts: JSON.parse(e.parts as string) }) as Expense
    );
    const settlements = (settlementsOf.all(group.id) as Row[]).map(
      (s) =>
        ({
          fromMemberId: s.from_member_id,
          toMemberId: s.to_member_id,
          amount: s.amount,
          status: s.status,
          quote: s.quote ? JSON.parse(s.quote as string) : undefined,
        }) as Settlement
    );
    const pair = (s: { fromMemberId: string; toMemberId: string }) =>
      s.fromMemberId === c.from_member_id && s.toMemberId === c.to_member_id;
    const owed = groupDebts(group, expenses, settlements).find(pair);
    if (!owed || owed.amount < (c.amount as number)) continue;
    if (settlements.some((s) => pair(s) && isInProgress(s))) continue;

    const viaLink = Boolean(c.via_link);
    const anotherWay = Boolean(c.another_way);
    const reference = (c.reference as string | null) ?? undefined;
    insert.run(
      `s-${randomUUID()}`,
      group.id,
      c.from_member_id as string,
      c.to_member_id as string,
      c.amount as number,
      g.currency as string,
      anotherWay ? 'manual' : 'upi',
      anotherWay ? 'Paid another way' : 'Paid by UPI',
      viaLink ? null : (c.from_member_id as string),
      viaLink ? 1 : 0,
      viaLink ? null : JSON.stringify({ byPayer: true, ...(reference && { reference }) }),
      (c.pay_link_token as string | null) ?? null,
      c.created_at as string,
      c.created_at as string
    );
    carried++;
  }
  return carried;
}

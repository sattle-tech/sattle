import { Hono } from 'hono';
import { z } from 'zod';

import { SattleError, canUndo, foreignPaymentProblem } from '@sattle/core';

import type { AppEnv, Ctx } from '../context';
import { transaction } from '../db';
import { undoesToo } from '../friends';
import { ForeignAmountBody, minor, parse } from '../http';
import { receivable } from '../payments';
import { idempotency } from '../middleware';
import { applyProof, ProofBody, readPreimage } from '../proof';
import { checkNoPaymentUnderWay, checkPayer, checkSettlement, inProgressFor, newSettlement, shownTo } from '../settlementRules';

const SettlementBody = z.object({
  fromMemberId: z.string(),
  toMemberId: z.string(),
  amount: minor,
  rail: z.enum(['in_app', 'lightning_address', 'invoice', 'manual']),
});

const ManualBody = SettlementBody.omit({ rail: true }).extend({
  note: z.string().trim().max(200).optional(),
  // Paid in another currency: what was paid, and the rate the app converted it at.
  original: ForeignAmountBody.optional(),
});

export function settlementRoutes({ db, repo, payments }: Ctx) {
  const r = new Hono<AppEnv>();
  const once = idempotency(db);

  r.get('/groups/:id/settlements', (c) => {
    const g = repo.groupForUser(c.req.param('id'), c.get('user').id);
    const me = repo.memberForUser(g.id, c.get('user').id)!;
    return c.json(repo.settlements(g.id).map((s) => shownTo(me, s)));
  });

  r.get('/settlements/:id', (c) => {
    const s = repo.settlement(c.req.param('id'));
    if (!s) throw new SattleError('not_found', 'That payment doesn’t exist.');
    const g = repo.groupForUser(s.groupId, c.get('user').id);
    return c.json(shownTo(repo.memberForUser(g.id, c.get('user').id)!, s));
  });

  r.post('/groups/:id/settlements', once, async (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('id'), user.id);
    const body = parse(SettlementBody, await c.req.json());
    if (body.rail === 'manual') {
      throw new SattleError('invalid_input', 'Use /settlements/manual for manual settlements.');
    }

    const settlement = transaction(db, () => {
      const payee = checkSettlement(repo, g, body);
      checkPayer(repo, body, user.id);
      if (!receivable(payments, payee)) {
        throw new SattleError('member_cannot_receive', `${payee.displayName} has nowhere to receive this yet.`);
      }
      if (inProgressFor(repo, g, body)) {
        throw new SattleError('conflict', 'A payment for this is already in progress. Wait for it to finish.');
      }
      return repo.insertSettlement(newSettlement(g, body, body.rail, 'created'));
    });

    payments.start(settlement);
    return c.json(settlement, 201);
  });

  /**
   * Anyone in the group may record it, the payer included. Whoever does is kept with it, and the history names them.
   *   a Lightning payment for it is under way → 409 conflict: it could still
   *                                             be paid, and then it's paid twice
   *   `original` isn't what `amount` comes to  → 400 invalid_input
   */
  r.post('/groups/:id/settlements/manual', once, async (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('id'), user.id);
    const body = parse(ManualBody, await c.req.json());
    const foreign = foreignPaymentProblem(body.amount, body.original, g.currency);
    if (foreign) throw new SattleError('invalid_input', foreign);
    const settlement = transaction(db, () => {
      checkSettlement(repo, g, body);
      checkNoPaymentUnderWay(repo, g, body);
      return repo.insertSettlement({
        ...newSettlement(g, body, 'manual', 'manually_confirmed'),
        note: body.note,
        original: body.original,
        recordedByMemberId: repo.memberForUser(g.id, user.id)!.id,
      });
    });
    return c.json(settlement, 201);
  });

  /**
   * Undoes a payment settled on someone's word: marked settled, or a UPI
   * payment the payer's side or a shared link said went through. It no longer
   * counts, so what it paid is owed again, and the history keeps both it and
   * its undoing. Only the payer, the person owed, or whoever recorded it may
   * (canUndo). One settled together with others (Settlement.batchId) was one
   * payment, so the others are undone with it, except any that aren't theirs
   * to undo (undoesToo). One of those undone already is no reason to leave the
   * rest: the other person may have undone only what they could. Returns the
   * Settlement, `undone`.
   *   paid over Lightning                     → 409 conflict: the money moved
   *   a Lightning payment not settled         → 409 conflict: nothing to undo
   *   not one of those three                  → 400 invalid_input
   *   undone already                          → 200, unchanged
   */
  r.post('/settlements/:id/undo', once, (c) => {
    const user = c.get('user');
    const settlement = transaction(db, () => {
      const s = repo.settlement(c.req.param('id'));
      if (!s) throw new SattleError('not_found', 'That payment doesn’t exist.');
      repo.groupForUser(s.groupId, user.id);
      const members = repo.members(s.groupId);
      const already = s.status === 'undone';
      // With more settled along with it, the two in it still take back whatever of that stands.
      if (already && !(s.batchId && canUndo({ ...s, status: 'manually_confirmed' }, members, user.id))) return s;
      if (s.status === 'confirmed') {
        throw new SattleError('conflict', 'A payment over Lightning can’t be undone. The money has already moved.');
      }
      if (!already && s.status !== 'manually_confirmed') {
        throw new SattleError('conflict', 'This payment hasn’t been settled, so there’s nothing to undo.');
      }
      if (!already && !canUndo(s, members, user.id)) {
        // Someone who marked it may have been removed since; the two in it never are.
        const marker = s.recordedByMemberId && ![s.fromMemberId, s.toMemberId].includes(s.recordedByMemberId)
          ? repo.member(s.recordedByMemberId)
          : undefined;
        const name = (id: string) => repo.member(id)!.displayName;
        throw new SattleError(
          'invalid_input',
          `Only ${name(s.fromMemberId)} or ${name(s.toMemberId)}${
            marker ? `, or ${marker.displayName} who marked it,` : ''
          } can undo this.`
        );
      }
      for (const each of s.batchId ? repo.settlementsInBatch(s.batchId) : [s]) {
        const by = undoesToo(repo, s, each, user.id);
        if (by) repo.undoSettlement(each.id, by);
      }
      return repo.settlement(s.id)!;
    });
    return c.json(shownTo(repo.memberForUser(settlement.groupId, user.id)!, settlement));
  });

  /**
   * Proof of payment for an invoice: confirms it, even one we'd called
   * expired. Anyone in the group may send it; only someone who paid has it.
   *   not 64 hex characters, or for another invoice  → 400 invalid_input
   *   already confirmed                              → 200, unchanged
   */
  r.post('/settlements/:id/proof', once, async (c) => {
    const s = repo.settlement(c.req.param('id'));
    if (!s) throw new SattleError('not_found', 'That payment doesn’t exist.');
    repo.groupForUser(s.groupId, c.get('user').id);
    const { preimage } = parse(ProofBody, await c.req.json());
    return c.json(applyProof(repo, s, readPreimage(preimage)));
  });

  return r;
}

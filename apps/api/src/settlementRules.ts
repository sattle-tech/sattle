/**
 * Rules shared by every route that creates a settlement — direct pay,
 * manual, and pay links. The client is never trusted on amounts, but for a
 * UPI payment that has already gone through (leftToRecord).
 */

import {
  SattleError,
  groupDebts,
  isHeldBy,
  isInProgress,
  leftToRecord,
  type Group,
  type Member,
  type Settlement,
} from '@sattle/core';

import { newId, nowIso, type Repo } from './repo';

export interface Pair {
  fromMemberId: string;
  toMemberId: string;
  amount: number;
}

/** What is owed in the group right now, simplified or not as the group chose. */
export function debtsOf(repo: Repo, g: Group) {
  return groupDebts(g, repo.expenses(g.id), repo.settlements(g.id));
}

/**
 * Both members are in the group, and the amount is no more than what one
 * owes the other right now (debtsOf). Returns the payee.
 */
export function checkSettlement(repo: Repo, g: Group, body: Pair) {
  if (!g.memberIds.includes(body.fromMemberId) || !g.memberIds.includes(body.toMemberId)) {
    throw new SattleError('not_found', 'That member isn’t in this group.');
  }
  if (body.fromMemberId === body.toMemberId) {
    throw new SattleError('invalid_input', 'Someone can’t settle with themselves.');
  }
  const debt = debtsOf(repo, g).find(
    (d) => d.fromMemberId === body.fromMemberId && d.toMemberId === body.toMemberId
  );
  if (!debt) throw new SattleError('conflict', 'Nothing is owed here any more.');
  if (body.amount > debt.amount) {
    throw new SattleError('conflict', 'That’s more than is owed. Refresh and try again.');
  }
  return repo.member(body.toMemberId)!;
}

/**
 * What's left to record of a debt the payer says they've already paid by UPI,
 * which can be more than is owed by now, or nothing (leftToRecord in core).
 * `already` is what it was marked settled with since, for when that's all of
 * it. Both members have to be in the group still. `payer` is whichever of
 * them paid, when that isn't the one who owes this.
 */
export function paidAlready(repo: Repo, g: Group, body: Pair, seen: readonly string[], payer = body.fromMemberId) {
  if (!g.memberIds.includes(body.fromMemberId) || !g.memberIds.includes(body.toMemberId)) {
    throw new SattleError('not_found', 'That member isn’t in this group.');
  }
  if (body.fromMemberId === body.toMemberId) {
    throw new SattleError('invalid_input', 'Someone can’t settle with themselves.');
  }
  const here = repo.settlements(g.id);
  const batches = new Set(here.flatMap((s) => (s.batchId && !seen.includes(s.id) ? [s.batchId] : [])));
  const elsewhere = [...batches].flatMap((id) => repo.settlementsInBatch(id)).filter((s) => s.groupId !== g.id);
  return leftToRecord([...here, ...elsewhere], body, seen, payer);
}

/** Only the payer starts a payment, on any of their devices. Call after checkSettlement. */
export function checkPayer(repo: Repo, body: Pair, userId: string) {
  const payer = repo.member(body.fromMemberId)!;
  if (!isHeldBy(payer, userId)) {
    throw new SattleError('invalid_input', `Only ${payer.displayName} can pay this.`);
  }
}

/** The settlement already running for this pair, if any. */
export function inProgressFor(repo: Repo, g: Group, body: Pair) {
  return repo
    .settlements(g.id)
    .find((s) => isInProgress(s) && s.fromMemberId === body.fromMemberId && s.toMemberId === body.toMemberId);
}

/** Whether a payment to or from them is under way in their group. */
export const isPaying = (repo: Repo, m: Member) =>
  repo.settlements(m.groupId).some((s) => isInProgress(s) && (s.fromMemberId === m.id || s.toMemberId === m.id));

/**
 * For settling a debt outside Lightning (Mark as settled, a UPI payment, a
 * shared link saying it was paid): not while an invoice for it is out, which
 * could still be paid, and then it's paid twice.
 */
export function checkNoPaymentUnderWay(repo: Repo, g: Group, body: Pair) {
  if (inProgressFor(repo, g, body)) {
    throw new SattleError(
      'conflict',
      'A Lightning payment for this is under way. Wait for it to finish or its invoice to expire, then try again.'
    );
  }
}

/** Non-terminal, and not an awaiting_payment whose quote has lapsed. Shared with the app, so it lives in @sattle/core. */
export { isInProgress };

/** A payment, without what says which others it was settled together with (Settlement.batchId). */
export const onItsOwn = ({ batchId, batchOf, ...s }: Settlement): Settlement => s;

/**
 * A payment as this member is shown it: on its own, unless it's theirs. From
 * the same batchId in two groups, anyone else in both could tell that one of
 * the two takes a name in each for one person, and nobody is told that
 * (FriendPrefs). They can still guess it, from two payments at one moment or
 * with one UPI reference, which a group is shown so anyone can check it.
 */
export const shownTo = (m: Member, s: Settlement): Settlement =>
  s.fromMemberId === m.id || s.toMemberId === m.id ? s : onItsOwn(s);

export function newSettlement(
  g: Group,
  body: Pair,
  rail: Settlement['rail'],
  status: Settlement['status']
): Settlement {
  const now = nowIso();
  return {
    id: newId('s'),
    groupId: g.id,
    fromMemberId: body.fromMemberId,
    toMemberId: body.toMemberId,
    amount: body.amount,
    currency: g.currency,
    rail,
    status,
    createdAt: now,
    updatedAt: now,
  };
}

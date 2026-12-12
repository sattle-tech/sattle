/**
 * Whether a payment is still under way: it hasn't finished, and it isn't an
 * invoice whose quote has lapsed, which can no longer be paid whatever its
 * status says.
 *
 * The server, the mock and the app all ask this, so they agree on when
 * something has to wait for a payment to finish.
 */

import { TERMINAL_STATUSES, type Debt, type Member, type Settlement } from './types';
import { isHeldBy } from './members';

export function isInProgress(s: Pick<Settlement, 'status' | 'quote'>): boolean {
  if (TERMINAL_STATUSES.includes(s.status)) return false;
  if (s.status === 'awaiting_payment' && s.quote && Date.parse(s.quote.expiresAt) < Date.now()) return false;
  return true;
}

/**
 * The invoice already out for this debt, if it can still be paid. The server
 * makes one at a time for a pair, so a sheet that is opened again picks this
 * up instead of asking for another and being refused. Only when it is for the
 * amount being paid now, all of the debt or the part chosen: after the debt
 * has changed, or for another part of it, it is no longer the one to pay.
 */
export function liveInvoiceFor(
  settlements: Settlement[],
  debt: Pick<Debt, 'fromMemberId' | 'toMemberId' | 'amount'>
): Settlement | undefined {
  return settlements.find(
    (s) =>
      s.rail === 'invoice' &&
      isInProgress(s) &&
      s.fromMemberId === debt.fromMemberId &&
      s.toMemberId === debt.toMemberId &&
      s.amount === debt.amount
  );
}

/**
 * Whether a payment can be undone, and by whom.
 *
 * Only one settled on someone's word (`manually_confirmed`): marked settled,
 * or a UPI payment the payer's side, or someone on a shared link, said went
 * through. Nobody is asked to confirm those, so undoing is how a wrong one is
 * put right. A Lightning payment can't be: the money did reach the person
 * owed, and the books would then say it hadn't.
 *
 * The two people it is between can, the payer to take back a mistake and the
 * person owed to say it never arrived, and so can whoever recorded it, if
 * that was someone else. `members` is everyone in the group, `userId` who is
 * asking. The server holds to the same rule.
 */
export function canUndo(
  s: Pick<Settlement, 'status' | 'fromMemberId' | 'toMemberId' | 'recordedByMemberId'>,
  members: readonly Member[],
  userId: string
): boolean {
  if (s.status !== 'manually_confirmed') return false;
  return [s.fromMemberId, s.toMemberId, s.recordedByMemberId].some((id) => {
    const m = id ? members.find((x) => x.id === id) : undefined;
    return m ? isHeldBy(m, userId) : false;
  });
}

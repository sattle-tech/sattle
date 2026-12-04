/**
 * Who may change or remove an expense.
 *
 * An expense says the payer is owed money back, so undoing or shrinking it
 * costs the payer: they may, on any of their devices. So may whoever added
 * it, who typed in what it says and is the one likely to need to fix it. A
 * ghost payer has no account to ask, so anyone in the group may change what
 * a ghost paid. The server enforces the same rule (PUT and DELETE
 * /groups/:id/expenses/:expenseId).
 */

import { isHeldBy } from './members';
import type { Member } from './types';

type Holder = Pick<Member, 'claimedByUserId' | 'alsoHeldBy'>;

/** `adder` is whoever added it (Expense.addedByMemberId); absent for one added before that was kept. */
export function canChangeExpense(payer: Holder | undefined, userId: string, adder?: Holder): boolean {
  return !payer?.claimedByUserId || isHeldBy(payer, userId) || Boolean(adder && isHeldBy(adder, userId));
}

/**
 * Who can change it, for someone who can't: the payer, and whoever added it
 * if that's someone else who still has the app in the group. `verb` is the
 * word for the screen it's said on.
 */
export function whoCanChangeExpense(
  payer: Pick<Member, 'id' | 'displayName'> | undefined,
  adder?: Pick<Member, 'id' | 'displayName' | 'claimedByUserId'>,
  verb: 'change' | 'edit' = 'change'
): string {
  const paid = payer?.displayName ?? 'whoever paid it';
  return adder?.claimedByUserId && adder.id !== payer?.id
    ? `Only ${paid}, who paid it, or ${adder.displayName}, who added it, can ${verb} this.`
    : `Only ${paid} can ${verb} this, because they paid it.`;
}

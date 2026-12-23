/**
 * Rules for taking things out: changing or removing an expense, removing a
 * member, leaving, deleting a group, deleting an account. And for changing
 * how a group works out its debts, which can move a debt from one person to
 * another.
 *
 * They follow the same idea as settlementRules: nobody can undo what someone
 * else is owed. So an expense is the payer's to change (and whoever added
 * it, who typed in what it says), a group with money
 * still owed in it can't be deleted, and a member who is part of the ledger
 * can't be removed from it. Deleting a group is for whoever made it. Everyone
 * else takes themselves out, once they are settled up, and their row stays
 * behind as a ghost with its name and history.
 */

import {
  SattleError,
  accountsOf,
  canChangeExpense,
  canDeleteGroup,
  whoCanChangeExpense,
  isSettledUp,
  type Expense,
  type Group,
  type Member,
  type User,
} from '@sattle/core';

import { keepAsOneFriend, keepAsOneFriendWithout, notTheirPairs } from './friends';
import type { Repo } from './repo';
import { debtsOf, isInProgress, isPaying } from './settlementRules';
import type { WalletStore } from './walletStore';

const conflict = (message: string) => new SattleError('conflict', message);

/** The payer if they've joined, or whoever added it; anyone in the group if the payer is a ghost. See canChangeExpense. */
export function checkExpenseOwner(repo: Repo, expense: Expense, userId: string) {
  const payer = repo.member(expense.paidByMemberId);
  const adder = expense.addedByMemberId ? repo.member(expense.addedByMemberId) : undefined;
  if (!canChangeExpense(payer, userId, adder)) {
    throw new SattleError('invalid_input', whoCanChangeExpense(payer, adder));
  }
}

/**
 * A payment on its way to this user is confirmed through their wallet and
 * lands on their member, so neither can go until it has finished.
 */
export function checkNothingIncoming(
  repo: Repo,
  userId: string,
  groupId?: string,
  message = 'A payment to you is still in progress. Wait for it to finish.'
) {
  const open = repo.unfinishedToUser(userId).some((s) => isInProgress(s) && (!groupId || s.groupId === groupId));
  if (open) throw conflict(message);
}

/** What's between two friends (Group.pair) is theirs: nobody is added to it, and neither of them is taken out. */
export function checkNotPair(g: Group) {
  if (g.pair) throw new SattleError('invalid_input', 'This is just between the two of you. Make a group to add someone.');
}

/** Only a ghost nobody has built anything on: no expense, payment or pay link names them. */
export function checkMemberCanGo(repo: Repo, g: Group, member: Member) {
  checkNotPair(g);
  if (member.claimedByUserId) {
    throw new SattleError('invalid_input', `${member.displayName} has joined. Only they can leave.`);
  }
  if (repo.memberHasHistory(g.id, member.id)) {
    throw conflict(`${member.displayName} is part of this group’s expenses or payments, so they can’t be removed.`);
  }
}

/**
 * The user's account leaves the group. Their member stays with any other
 * device they joined from; with none, it becomes a ghost again, keeping its
 * name and history, and the group's link can hand it back. The last
 * account can't leave, because nobody could reach the group afterwards.
 * Nobody leaves with a debt: not one they owe, which would be left with
 * nobody to pay it, and not one owed to them, with nobody to say it was paid.
 * One device of several going isn't the person leaving, so it isn't held to that.
 * What's between two friends (Group.pair) isn't left by either of them: it
 * would be one of them with a second friend of the same name. It's put out of
 * sight instead (PUT /groups/:id/hidden), and only an app from before that
 * offers leaving and is told so. One device of several can go from
 * it, and so can somebody else who opened its link and took one of the two
 * names, which is the only way anyone gets them out.
 */
export function leaveGroup(repo: Repo, g: Group, userId: string) {
  const me = repo.memberForUser(g.id, userId)!;
  if (g.pair && accountsOf(me).length === 1) {
    throw new SattleError('invalid_input', 'This is just between the two of you, so it can’t be left. The latest Sattle can hide it.');
  }
  if (repo.accountCount(g.id) === 1) {
    throw conflict('You’re the only one here with an account. Delete the group instead.');
  }
  checkNothingIncoming(repo, userId, g.id);
  const debts = debtsOf(repo, g);
  if (accountsOf(me).length === 1 && !isSettledUp(debts, me.id)) {
    throw conflict(
      debts.some((d) => d.fromMemberId === me.id)
        ? 'You still owe money in this group. Settle up before you leave.'
        : 'You’re still owed money in this group. Settle up before you leave.'
    );
  }
  keepAsOneFriend(repo, [me]);
  keepAsOneFriendWithout(repo, userId, g.id);
  repo.removeAccount(me.id, userId);
}

/**
 * Someone joined under the wrong name, and is taking themselves off it
 * (PUT /groups/:id/me). Unlike leaving, it doesn't wait for debts to be
 * settled: what the name owes and is owed was never theirs, and stays with
 * the name. Only a payment under way holds it back, here or in a pair they'd
 * come off with it (notTheirPairs), since it would land on whoever they are
 * when it finishes. Nor is it for whoever made the group, who put themselves
 * in it and picked nothing: they'd only lose the right to delete it, for good.
 */
export function checkCanBeSomeoneElse(repo: Repo, g: Group, was: Member, userId: string) {
  if (g.createdByMemberId === was.id && was.claimedByUserId === userId) {
    throw new SattleError('invalid_input', `You made this, as ${was.displayName}, so that’s who you are in it.`);
  }
  for (const m of [was, ...notTheirPairs(repo, userId, was)]) {
    if (isPaying(repo, m)) {
      throw conflict(`A payment ${m.displayName} is part of is still in progress. Wait for it to finish.`);
    }
  }
}

/**
 * Deleting takes the group from everyone, so it is for whoever made it
 * (canDeleteGroup), and only once nothing is owed in it, so deleting it can't
 * erase a debt.
 */
export function checkGroupCanGo(repo: Repo, g: Group, userId: string) {
  if (!canDeleteGroup(g, repo.members(g.id), userId)) {
    const creator = g.createdByMemberId ? repo.member(g.createdByMemberId) : undefined;
    throw new SattleError(
      'invalid_input',
      creator
        ? `Only ${creator.displayName} can delete this group, because they made it.`
        : 'Whoever made this group has left it, so it can be deleted only by the last person in it.'
    );
  }
  if (repo.settlements(g.id).some(isInProgress)) {
    throw conflict('A payment in this group is still in progress. Wait for it to finish.');
  }
  if (debtsOf(repo, g).length > 0) {
    throw conflict('There’s still money owed in this group. Settle up first.');
  }
}

/**
 * Turning simplifying debts on or off changes who owes whom. A payment under
 * way is for a debt that might not be there afterwards, so the change waits for it.
 */
export function checkDebtsCanChange(repo: Repo, g: Group) {
  if (repo.settlements(g.id).some(isInProgress)) {
    throw conflict('A payment in this group is still in progress. Wait for it to finish.');
  }
}

/**
 * Removes the account. In each group it leaves, as leaveGroup does, unless it
 * is the only account there: nobody else could ever open that group, so the
 * group goes with it, debts and all. Then the wallet connection, its links,
 * and the account itself.
 */
export function deleteAccount(repo: Repo, wallets: WalletStore, user: User) {
  checkNothingIncoming(repo, user.id);
  for (const g of repo.groupsForUser(user.id)) {
    if (repo.accountCount(g.id) > 1) continue;
    if (repo.settlements(g.id).some(isInProgress)) {
      throw conflict('A payment in one of your groups is still in progress. Wait for it to finish.');
    }
    repo.deleteGroup(g.id);
  }
  keepAsOneFriend(repo, repo.groupsForUser(user.id).map((g) => repo.memberForUser(g.id, user.id)!));
  repo.unclaimAllOf(user.id);
  wallets.remove(user.id);
  repo.deleteUser(user.id);
}

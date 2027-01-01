/**
 * Friends: the people in someone's groups, each one person however many of
 * those groups they share (matchFriends in core).
 *
 * Who is who mostly needs nothing from here, since the app can tell from the
 * accounts it already has. What the user says about it is kept here, for them
 * alone (/me/friends).
 *
 * What two people share outside every group is a group too, with only them
 * in it (Group.pair, POST /pairs). Everything about it goes through the
 * group's own routes: its expenses, its history, its link, settling and
 * undoing. So nothing about money is written twice, and an app from before
 * this still shows it, as a group named after the two of them.
 *
 * And what two people owe each other in several groups can be settled as one
 * payment (POST /settlements/together).
 */

import { Hono } from 'hono';
import { z } from 'zod';

import {
  SattleError,
  UPI_CURRENCY,
  accountOn,
  friendName,
  isHeldBy,
  pairFor,
  pairName,
  sameName,
  type Member,
  type OpenedPair,
  type User,
} from '@sattle/core';

import type { AppEnv, Ctx } from '../context';
import { transaction } from '../db';
import { friendsOf, letIn, madeFrom } from '../friends';
import { minor, parse } from '../http';
import { idempotency } from '../middleware';
import { newId, nowIso } from '../repo';
import { checkNoPaymentUnderWay, checkSettlement, newSettlement, paidAlready } from '../settlementRules';
import { CreateGroupBody } from './groups';
import { snapshotFor } from './sync';
import { ReceiptBody, Seen, readReceipt, takesUpi } from './upi';

const Id = z.string().min(1);

const PeopleBody = z.object({ people: z.array(z.array(Id).min(1).max(500)).min(1).max(100) });

const HiddenBody = z.object({ hidden: z.boolean() });

const Currency = CreateGroupBody.shape.currency;

const PairBody = z.union([
  z.object({ currency: Currency, memberId: Id }),
  z.object({ currency: Currency, name: z.string().trim().min(1).max(40), someoneElse: z.boolean().optional() }),
]);

const TogetherBody = z.object({
  debts: z.array(z.object({ groupId: Id, fromMemberId: Id, toMemberId: Id, amount: minor })).min(1).max(200),
  upi: ReceiptBody.optional(),
  seen: Seen,
});

const notAFriend = () => new SattleError('not_found', 'That person isn’t in any of your groups.');

export function friendRoutes(ctx: Ctx) {
  const { db, repo, wallets } = ctx;
  const r = new Hono<AppEnv>();
  const once = idempotency(db);

  /** Authed. FriendPrefs: what the user has said about their friends. Part of GET /sync too. */
  r.get('/me/friends', (c) => c.json(repo.friendPrefs(c.get('user').id)));

  /**
   * Authed. Each list is one person, as the members they are in the user's
   * groups: one list with everyone in it says they're the same person, and
   * two lists say they aren't. Whatever was said about any of them before is
   * replaced. Returns FriendPrefs. Nobody else is told.
   *   someone not in the user's groups, or the user   → 404 not_found
   *   two in one group as one person                  → 409 conflict
   *   someone in two of the lists                     → 400 invalid_input
   */
  r.put('/me/friends', once, async (c) => {
    const user = c.get('user');
    const { people } = parse(PeopleBody, await c.req.json());
    transaction(db, () => {
      const listed = new Set<string>();
      for (const ids of people) {
        const groups = new Set<string>();
        for (const id of ids) {
          const member = repo.member(id);
          const me = member && repo.memberForUser(member.groupId, user.id);
          if (!member || !me || me.id === member.id) throw notAFriend();
          if (listed.has(id)) throw new SattleError('invalid_input', `${member.displayName} is listed twice.`);
          if (groups.has(member.groupId)) {
            throw new SattleError('conflict', 'Two people in one group can’t be the same person.');
          }
          listed.add(id);
          groups.add(member.groupId);
        }
        repo.putFriend(user.id, ids);
      }
    });
    return c.json(repo.friendPrefs(user.id));
  });

  /**
   * A new group of two. `mine` and `from` are who each of them is in a group
   * they're both in, when there is one: what each is called comes from there,
   * and so does `account`, the friend's. It's also how either comes off this
   * one again if they'd joined that group as the wrong person
   * (moveOutOfPairs). The name they go by there is the only one the friend
   * has seen: `friend`, everyone they are to the user, can have others.
   */
  const makePair = (
    user: User,
    currency: string,
    who: string | { mine: Member; from: Member; account: string | undefined; friend: readonly Member[] }
  ) => {
    const known = typeof who === 'string' ? undefined : who;
    const groupId = newId('g');
    const [me, other] = [newId('m'), newId('m')];
    const mine = known?.mine.displayName ?? user.displayName;
    const theirs = typeof who === 'string' ? who : who.from.displayName;
    const account = known?.account;
    repo.insertGroup({
      id: groupId,
      name: pairName(mine, theirs),
      currency,
      createdAt: nowIso(),
      // Between two people it comes to the same either way.
      simplifyDebts: false,
      createdByMemberId: me,
      pair: true,
    });
    repo.appendMember({ id: me, groupId, displayName: mine, status: wallets.statusFor(user.id), claimedByUserId: user.id });
    repo.appendMember({ id: other, groupId, displayName: theirs, status: account ? wallets.statusFor(account) : 'ghost', claimedByUserId: account });
    if (known) {
      const [was, theyWere] = [madeFrom(repo, known.mine), madeFrom(repo, known.from)];
      if (was) repo.setMadeFrom(me, was);
      repo.setMadeFrom(other, theyWere ?? known.from.id);
      // Somewhere to pay a friend with no account, if someone has given one.
      if (!account && known.from.lightningAddress) repo.setMemberAddress(other, known.from.lightningAddress);
      // It was made for this friend, so it's them. With an account, that says so. Without one it's kept
      // (FriendPrefs.kept). So it is where something is down about this friend already: apart from that it would be
      // someone else.
      const { people, kept } = repo.friendPrefs(user.id);
      const theirs = (ids: string[]) => known.friend.some((m) => ids.includes(m.id));
      const said = people.find(theirs);
      const all = [...(said ?? []), ...kept.filter(theirs).flat()];
      if (all.length || !account) repo.putFriend(user.id, [...(all.length ? all : [known.from.id]), other], !said);
    }
    return groupId;
  };

  /**
   * Authed. What the user and one friend share outside every group, in one
   * currency: OpenedPair, made now (201) if there isn't one (200). It's asked
   * for as the first spend in it is saved, so there's never an empty one on
   * show, and it comes whole, as GET /sync has it, so that spend can show in
   * it at once. The friend is anyone in the user's groups, as any one of the
   * members they are there, or somebody in none of them, by name. With
   * `someoneElse`, that isn't the friend the user already has by that name,
   * and it's kept that they're two people.
   *
   * A friend who has joined a group both are in is in this one from the
   * start, with the one account that's taken to be them there (accountOn
   * says which), and sees it as soon as they next look. One who joins
   * later is let in here, the next time the user adds something: into
   * everything the two of them share, so that each sees the same owed, except
   * what the user has hidden.
   *   nobody in the user's groups   → 404 not_found
   */
  r.post('/pairs', once, async (c) => {
    const user = c.get('user');
    const body = parse(PairBody, await c.req.json());

    const { id, made } = transaction(db, () => {
      const { groups, friends } = friendsOf(repo, user.id);
      if ('name' in body) {
        const id = makePair(user, body.currency, body.name);
        const alike = body.someoneElse ? friends.filter((members) => sameName(friendName(members), body.name)) : [];
        // With two of that name already, whether those are one person is still for the user to say.
        if (alike.length === 1) repo.putFriend(user.id, alike[0].map((m) => m.id));
        if (alike.length > 0) repo.putFriend(user.id, repo.members(id).filter((m) => !isHeldBy(m, user.id)).map((m) => m.id));
        return { id, made: true };
      }

      const friend = friends.find((members) => members.some((m) => m.id === body.memberId));
      if (!friend) throw notAFriend();
      const groupOf = new Map(groups.map(({ group }) => [group.id, group]));
      const { displayName: name } = friend.find((m) => m.id === body.memberId)!;
      const accountOf = accountOn(groups, user.id);
      const { there, from } = pairFor(friend, name, body.currency, (id) => groupOf.get(id), accountOf);
      letIn(ctx, user.id, friend, from, there, (id) => groupOf.get(id)!, accountOf);
      if (there) {
        // Adding to it is wanting to see it.
        repo.setPairHidden(user.id, there.groupId, false);
        return { id: there.groupId, made: false };
      }

      const mine = repo.memberForUser(from.groupId, user.id)!;
      return { id: makePair(user, body.currency, { mine, from, account: accountOf(from), friend }), made: true };
    });
    const opened: OpenedPair = {
      pair: snapshotFor(ctx, repo.groupForUser(id, user.id), user.id),
      friends: repo.friendPrefs(user.id),
    };
    return c.json(opened, made ? 201 : 200);
  });

  /**
   * Authed. Puts what the user shares with one friend out of their sight, or
   * back in it, and returns FriendPrefs. The friend isn't told, and keeps it
   * as it is: this is for something they put in that the user doesn't want
   * counted, since only whoever paid can take an expense out.
   *   not between two friends   → 400 invalid_input: a group is left instead
   */
  r.put('/groups/:id/hidden', once, async (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('id'), user.id);
    if (!g.pair) throw new SattleError('invalid_input', 'Only what’s between you and one friend can be hidden.');
    const { hidden } = parse(HiddenBody, await c.req.json());
    repo.setPairHidden(user.id, g.id, hidden);
    return c.json(repo.friendPrefs(user.id));
  });

  /**
   * Authed. Settles what the user and one friend owe each other in several
   * groups, in one currency, as one payment of the difference
   * (SettleTogetherInput). Each debt is settled in its own group, whichever
   * way it goes, on the user's word, and they carry the same `batchId`:
   * undoing one undoes them all. Either every one of them is settled or none
   * is. Returns the Settlements, in the order given (201).
   *
   * With `upi`, the user paid the difference by UPI, and the debts they owed
   * say so. The ones going the other way were taken off it, and are marked
   * settled.
   *
   * With `seen` as well, what they owe each other can have changed while they
   * paid, and it's recorded all the same (leftToRecord in core), so nobody
   * pays twice for having been told to try again. In each group it's all of
   * the debt, what's over being owed back, less what was marked settled there
   * meanwhile. Nor does it matter who the friend is by now, whether they still
   * have a UPI ID, or that a Lightning invoice for one is out: if that's paid
   * too, it's owed back. A debt that left nothing to record is answered with the
   * Settlement that has it already, and one whose group is gone, or one of
   * the two from it, isn't in the answer: nobody leaves owing anything.
   *
   *   a debt that's gone, or for less than this, or one of
   *   several in a group the user isn't in any more        → 409 conflict
   *   without `seen`, a Lightning payment for one is
   *   under way                                            → 409 conflict
   *   not all between the user and one other person
   *   (without `seen`, or with someone who isn't the user),
   *   or in one currency, or two in one group              → 400 invalid_input
   *   `upi` when the user has nothing to pay, or the group
   *   isn't in rupees                                      → 400 invalid_input
   *   `upi` without `seen` when the friend has no UPI ID   → 409 member_cannot_receive
   */
  r.post('/settlements/together', once, async (c) => {
    const user = c.get('user');
    const { debts, upi, seen } = parse(TogetherBody, await c.req.json());
    const receipt = upi && readReceipt(upi);
    // Set when the money has gone: what's owed by now is no reason to refuse it.
    const paid = receipt && seen;

    const settled = transaction(db, () => {
      const oneFriend = () => new SattleError('invalid_input', 'These have to be between you and one other person.');
      const batchId = newId('b');
      // The words for one debt on its own, "Nothing is owed here" or "That group doesn't exist", would read as being about all of them.
      const changed = () => new SattleError('conflict', 'What you owe each other has changed. Close this and try again.');
      const there = ({ groupId, fromMemberId, toMemberId }: (typeof debts)[number]) =>
        Boolean(repo.memberForUser(groupId, user.id)) &&
        [fromMemberId, toMemberId].every((id) => repo.group(groupId)!.memberIds.includes(id));
      const still = paid ? debts.filter(there) : debts;
      if (still.length === 0) throw new SattleError('conflict', 'You’re not in a group with them any more, so there’s nowhere to keep this.');
      const all = still.map((debt) => {
        if (debts.length > 1 && !repo.memberForUser(debt.groupId, user.id)) throw changed();
        const g = repo.groupForUser(debt.groupId, user.id);
        const me = repo.memberForUser(g.id, user.id)!;
        const paying = debt.fromMemberId === me.id;
        if (!paying && debt.toMemberId !== me.id) throw oneFriend();
        return { debt, g, me, paying, other: paying ? debt.toMemberId : debt.fromMemberId };
      });
      if (new Set(all.map((x) => x.g.id)).size < all.length) {
        throw new SattleError('invalid_input', 'Two people owe each other one amount in a group, not two.');
      }
      if (new Set(all.map((x) => x.g.currency)).size > 1) {
        throw new SattleError('invalid_input', 'Settle one currency at a time.');
      }
      // They were one as the user set out to pay. A friend who has said since that a name wasn't theirs was paid all the same.
      if (!paid && !friendsOf(repo, user.id).friends.some((members) => all.every((x) => members.some((m) => m.id === x.other)))) {
        throw oneFriend();
      }

      for (const { debt, g } of paid ? [] : all) {
        try {
          checkSettlement(repo, g, debt);
        } catch (e) {
          throw all.length > 1 && e instanceof SattleError && e.code === 'conflict' ? changed() : e;
        }
        checkNoPaymentUnderWay(repo, g, debt);
      }
      if (receipt) {
        if (all[0].g.currency !== UPI_CURRENCY) throw new SattleError('invalid_input', 'UPI only works for a group in rupees.');
        // Of all that was paid for: without a group that has gone, the rest can come to nothing.
        if (all.length === debts.length && all.reduce((sum, x) => sum + (x.paying ? x.debt.amount : -x.debt.amount), 0) <= 0) {
          throw new SattleError('invalid_input', 'You don’t owe them anything overall, so there’s nothing to pay.');
        }
        const payees = all.filter((x) => x.paying).map((x) => repo.member(x.other)!);
        if (!paid && !payees.some((m) => takesUpi(wallets, m))) {
          throw new SattleError('member_cannot_receive', `${payees[0].displayName} hasn’t added a UPI ID.`);
        }
      }

      const parts = all.map((x) => ({ ...x, ...(paid ? paidAlready(repo, x.g, x.debt, paid, x.me.id) : { amount: x.debt.amount, already: [] }) }));
      const made = parts.filter((x) => x.amount > 0).length;
      return parts.map(({ debt, g, me, paying, amount, already }) => {
        if (amount === 0) return already.at(-1)!;
        const byUpi = Boolean(receipt) && paying;
        return repo.insertSettlement({
          ...newSettlement(g, { ...debt, amount }, byUpi ? 'upi' : 'manual', 'manually_confirmed'),
          note: byUpi ? 'Paid by UPI' : 'Settled outside the app',
          recordedByMemberId: me.id,
          ...(byUpi ? { upi: receipt } : {}),
          // On its own it was one payment for one debt, like any other.
          ...(made > 1 ? { batchId, batchOf: made } : {}),
        });
      });
    });
    return c.json(settled, 201);
  });

  return r;
}

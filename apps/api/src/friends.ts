/**
 * Keeping friends right on the server as people come and go. Who is who is
 * worked out in core (friends.ts there), and what someone has said about it
 * is in the repo (friendPrefs). This is what has to change in either when an
 * account comes off a name: because someone left, or deleted their account,
 * or was never that person.
 */

import {
  accountsOf,
  canUndo,
  isHeldBy,
  matchFriends,
  pairName,
  sameName,
  SattleError,
  type Group,
  type Member,
  type Settlement,
} from '@sattle/core';

import type { Ctx } from './context';
import type { Repo } from './repo';
import { isPaying } from './settlementRules';

/** The user's groups, and everyone in them put together into people, as the app does it. */
export function friendsOf(repo: Repo, userId: string): { groups: { group: Group; members: Member[] }[]; friends: Member[][] } {
  const groups = repo.groupsForUser(userId).map((group) => ({ group, members: repo.members(group.id) }));
  const { people, kept } = repo.friendPrefs(userId);
  return { groups, friends: matchFriends(groups, userId, people, kept) };
}

/**
 * Before an account comes off `leaving`, who it is in some of its groups:
 * for everyone who sees one friend there only because it's one account, that
 * they're one is written down, as if they had said so. So a friend who leaves
 * a group, or deletes their account, doesn't become two people to someone
 * who shares more with them. Only under one name: someone who leaves because
 * they'd joined as somebody else is called something else everywhere else,
 * and in what has been said about them.
 */
export function keepAsOneFriend(repo: Repo, leaving: readonly Member[]) {
  const others = new Set(
    leaving.flatMap((m) => repo.members(m.groupId).filter((x) => x.id !== m.id).flatMap(accountsOf))
  );
  for (const other of others) {
    const { friends } = friendsOf(repo, other);
    for (const m of leaving) {
      const friend = friends.find((members) => members.some((x) => x.id === m.id));
      const one = friend ? sureToBe(repo, other, friend, m) : [];
      if (one.length > 1) sayTheyAreOne(repo, other, one);
    }
  }
}

/**
 * The same before the user loses sight of a whole group, by leaving it or
 * with its deletion. Someone who had joined it from two devices, and from
 * only one of the two anywhere else, is one friend because of that group,
 * and would be two without it.
 */
export function keepAsOneFriendWithout(repo: Repo, userId: string, groupId: string) {
  const { groups, friends } = friendsOf(repo, userId);
  const { people, kept } = repo.friendPrefs(userId);
  const after = matchFriends(groups.filter(({ group }) => group.id !== groupId), userId, people, kept);
  for (const friend of friends) {
    const m = friend.find((x) => x.groupId === groupId);
    if (!m) continue;
    const one = sureToBe(repo, userId, friend, m);
    const elsewhere = one.filter((x) => x !== m);
    if (elsewhere.length > 1 && !after.some((members) => elsewhere.every((x) => members.includes(x)))) sayTheyAreOne(repo, userId, one);
  }
}

/** Who of a friend goes by `m`'s name, and whoever the user has said is one person with any of those. */
function sureToBe(repo: Repo, userId: string, friend: readonly Member[], m: Member): Member[] {
  const said = lists(repo, userId).filter((ids) => friend.some((x) => ids.includes(x.id))).flat();
  const named = friend.filter((x) => sameName(x.displayName, m.displayName));
  // They've said who this is, and it's nobody of that name.
  if (said.length > 0 && !named.some((x) => said.includes(x.id))) return [];
  return friend.filter((x) => said.includes(x.id) || named.includes(x));
}

/** Kept as one person (FriendPrefs.kept), unless that's down already. Along with what the user has said, where they've said something. */
function sayTheyAreOne(repo: Repo, userId: string, one: readonly Member[]) {
  const kept = !repo.friendPrefs(userId).people.some((ids) => one.some((m) => ids.includes(m.id)));
  if (!lists(repo, userId).some((ids) => one.every((m) => ids.includes(m.id)))) repo.putFriend(userId, one.map((m) => m.id), kept);
}

/** Everything that's down about who the user's friends are: what they've said, and what the server kept by itself. */
const lists = (repo: Repo, userId: string): string[][] => {
  const { people, kept } = repo.friendPrefs(userId);
  return [...people, ...kept];
};

/** What someone in a pair is called, and with it the pair, which an app from before pairs shows by its name. */
export function renameInPair(repo: Repo, m: Member, displayName: string) {
  if (m.displayName === displayName) return;
  repo.renameMember(m.id, displayName);
  const [maker, other] = repo.members(m.groupId);
  repo.renameGroup(m.groupId, pairName(maker.displayName, other.displayName));
}

/**
 * Who a member of a new pair is made from (Repo.setMadeFrom), when it's made
 * from this one. For one in another pair, that's who they were made from in
 * turn: only a group can turn out to have had the wrong person on a name.
 * Undefined when that was made by name, from nobody.
 */
export const madeFrom = (repo: Repo, m: Member) => (repo.group(m.groupId)!.pair ? repo.madeFrom(m.id) : m.id);

/**
 * Lets a friend who has joined since into every pair the user shares with
 * them, as the user adds something: but not into one the user has hidden,
 * unless it's `there`, the one they're adding to. Each as whoever joined as
 * the member it was made from, even when that's somebody who tapped the wrong
 * name there: it stays tied to that name, so they come off it when they put
 * that right (moveOutOfPairs). With nobody on it, as `from`. From then on they
 * see it, so it calls them what they're called where they joined.
 */
export function letIn(
  { repo, wallets }: Pick<Ctx, 'repo' | 'wallets'>,
  userId: string,
  friend: readonly Member[],
  from: Member,
  there: Member | undefined,
  groupOf: (id: string) => Group,
  accountOf: (m: Member) => string | undefined
) {
  const { hidden } = repo.friendPrefs(userId);
  for (const m of friend) {
    if (!groupOf(m.groupId).pair || (m !== there && hidden.includes(m.groupId))) continue;
    const was = friend.find((x) => x.id === repo.madeFrom(m.id) && x.claimedByUserId);
    const theirs = accountOf(from);
    const who = was ?? from;
    // Where both are on that name, the one it's for is the one a new pair would be for.
    const account = theirs && isHeldBy(who, theirs) ? theirs : accountOf(who);
    if (m.claimedByUserId || !account || repo.memberForUser(m.groupId, account)) continue;
    repo.claimMember(m.id, account, wallets.statusFor(account));
    repo.setMadeFrom(m.id, madeFrom(repo, who) ?? who.id);
    renameInPair(repo, m, who.displayName);
  }
}

/** Whether the user made this pair, being `m` in it. Another device on the maker's name, which can be anyone's, didn't. */
const madeByThem = (repo: Repo, userId: string, m: Member) =>
  m.claimedByUserId === userId && repo.group(m.groupId)!.createdByMemberId === m.id;

/** Who the user is in the pairs (Group.pair) somebody else made to share with `was`, whose name they'd taken by mistake. */
export function notTheirPairs(repo: Repo, userId: string, was: Member): Member[] {
  return repo.membersMadeFrom(was.id).filter((m) => {
    if (!isHeldBy(m, userId) || madeByThem(repo, userId, m)) return false;
    // Whoever made it has gone, and with nobody on it nobody could ever open it: they keep it, and can hide it.
    return repo.accountCount(m.groupId) > 1;
  });
}

/**
 * Someone who had joined as `was` has said they are `now` (PUT
 * /groups/:id/me). What they share with a friend, having made it themselves,
 * stays theirs under the right name. What somebody made to share with the
 * person whose name they'd taken was never for them, so they come off it.
 * What's in it can be between the wrong two people, so the next one to join
 * as that person isn't let in either (POST /pairs), until whoever made it
 * says who it's with. In either, what anyone had said about who they are
 * there was about the person they were taken for, so it goes.
 */
export function moveOutOfPairs(repo: Repo, userId: string, was: Member, now: Member) {
  for (const m of notTheirPairs(repo, userId, was)) {
    repo.removeAccount(m.id, userId);
    repo.forgetTheirs(m.id);
    // Not for another device than the first: whoever is still on the name is who it was said about.
    if (m.claimedByUserId === userId) repo.forgetFriendMember(m.id);
  }
  const theirs = repo.membersMadeFrom(was.id).filter((m) => madeByThem(repo, userId, m));
  for (const m of theirs) repo.setMadeFrom(m.id, now.id);
  // Made with someone who's in none of their groups, under the name their account had from this one.
  const alone = repo.membersMadeAlone(userId).filter((m) => sameName(m.displayName, was.displayName));
  for (const m of [...theirs, ...alone]) {
    renameInPair(repo, m, now.displayName);
    repo.forgetFriendMember(m.id);
  }
}

/**
 * An account that was on `was` isn't them after all. While it was, anyone who
 * said something about who they are, or had it kept, can have two people down
 * as one: `was`, and what the account goes by elsewhere. Left at that, what
 * the one owes would be settled with the other. So the account's own come out
 * into a list of theirs, with whoever else in it goes by one of those names.
 * `by`: only for an account that goes by such a name.
 */
export function notThemAfterAll(repo: Repo, userId: string, was: Member, by: (m: Member) => boolean = () => true) {
  for (const { userId: whose, ids } of repo.saidWith(was.id)) {
    const all = ids.map((id) => repo.member(id)!);
    const own = all.filter((m) => isHeldBy(m, userId) && !sameName(m.displayName, was.displayName));
    if (!own.some(by)) continue;
    const kept = !repo.friendPrefs(whose).people.some((x) => x.some((id) => ids.includes(id)));
    repo.putFriend(whose, all.filter((m) => own.some((x) => sameName(x.displayName, m.displayName))).map((m) => m.id), kept);
  }
}

/**
 * Someone has joined a group as `now`. If they're in anything two people
 * share that was made from another of its members, they had been that one by
 * mistake, left, and come back as themselves. That says as much as saying so
 * does (PUT /groups/:id/me), so it does the same, and waits for the same: a
 * payment under way in something they'd come out of would land on whoever they
 * are when it finishes. Joined without that, they'd stay in it. `wait` is what
 * to say then, to whoever is joining, or is letting them in.
 */
export function comeBackAs(
  repo: Repo,
  userId: string,
  now: Member,
  wait = (was: Member) => `A payment ${was.displayName} is part of is still in progress. Wait for it to finish.`
) {
  for (const was of repo.members(now.groupId)) {
    if (was.id === now.id) continue;
    // Only under a name they have elsewhere. By another, it can be that they were `was` all along.
    notThemAfterAll(repo, userId, was, (m) => sameName(m.displayName, now.displayName));
    if (!repo.membersMadeFrom(was.id).some((m) => isHeldBy(m, userId))) continue;
    if (notTheirPairs(repo, userId, was).some((m) => isPaying(repo, m))) throw new SattleError('conflict', wait(was));
    moveOutOfPairs(repo, userId, was, now);
  }
}

/**
 * Whether someone was on this member's name at the time, and has left it
 * since: the first thing the group's log has after it, of anyone coming to
 * the name or going from it, is them going.
 */
function leftSince(repo: Repo, m: Member, time: string): boolean {
  const next = repo.groupLog(m.groupId).find(
    ({ at, byMemberId, change }) =>
      at > time &&
      (((change.kind === 'joined' || change.kind === 'left') && byMemberId === m.id) ||
        (change.kind === 'let_in' && change.name === m.displayName))
  );
  return next?.change.kind === 'left';
}

/**
 * Who undoes `each`, which was settled as one payment with `s`
 * (Settlement.batchId), when the user undoes `s`. Undefined where it stays.
 *
 * Their own member, where they may undo it themselves (canUndo). Or who they
 * are in it on another of their devices: one that has joined some group as
 * the same person as this one. In a group where the friend who's undoing is
 * only a name, with no account, it is that name: one payment covered both,
 * and with only half of it undone the two of them would owe each other the
 * wrong amount. It stays where the name is someone else's now, since that
 * would be reversing a payment of theirs, and where the person undoing has
 * left since, as that group's money isn't theirs to change any more. Someone
 * who was on the name before it, by mistake, is neither.
 */
export function undoesToo(repo: Repo, s: Settlement, each: Settlement, userId: string): string | undefined {
  const members = repo.members(each.groupId);
  const me = members.find((m) => isHeldBy(m, userId));
  if (me) return canUndo(each, members, userId) ? me.id : undefined;
  const inIt = members.filter((m) => m.id === each.fromMemberId || m.id === each.toMemberId);
  const everywhere = repo.groupsForUser(userId).map((g) => repo.memberForUser(g.id, userId)!);
  const device = inIt.find((m) => accountsOf(m).some((account) => everywhere.some((x) => isHeldBy(x, account))));
  if (device) return device.id;
  // Whoever settled them was in every one of the groups, so they've left this one.
  const marker = s.recordedByMemberId && repo.member(s.recordedByMemberId);
  if (!marker || isHeldBy(marker, userId)) return undefined;
  const friend = inIt.find((m) => m.id !== each.recordedByMemberId);
  if (!friend || friend.claimedByUserId) return undefined;
  return leftSince(repo, friend, each.createdAt) ? undefined : friend.id;
}


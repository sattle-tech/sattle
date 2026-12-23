/**
 * Friends: which members of the user's groups are one person.
 *
 * Nobody signs up as a friend, or gives a phone number or an email to be
 * found by. A friend is someone in the user's groups, and one person in four
 * groups is four members (Member). What says they're one person is, in this
 * order:
 *
 *  1. What the user has said (FriendPrefs.people): these are the same person,
 *     or these are not. It wins over anything below.
 *  2. An account they share. An account is a device (members.ts), so someone
 *     who joined two groups from one phone is one person in both. So are a
 *     phone and a laptop, two accounts, once both have joined some group as
 *     the same name. That's also what somebody who tapped the wrong name when
 *     they joined looks like, so an account that goes by another name
 *     elsewhere doesn't count where someone else has the better claim to the
 *     name (matchFriends).
 *
 * A name alone never does it, since two groups can each have their own Aman:
 * the app asks, and the answer is the first kind. And two people in one group
 * are never one friend, whatever matches. Someone who picked the wrong name
 * when they joined can make it look so, and the group itself says otherwise.
 *
 * What two friends share outside every group is kept in a group of its own,
 * with only them in it (Group.pair). The ledger, undo, history and paying all
 * work in it as in any group.
 */

import { accountsOf, isHeldBy } from './members';
import type { Group, Member } from './types';

/** A name as it's compared: "aman " and "Aman" read the same. */
export const foldName = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** Whether two names read the same. */
export const sameName = (a: string, b: string): boolean => foldName(a) === foldName(b);

/** The user's groups, with who is in each. */
type Groups = readonly { group?: Pick<Group, 'pair'>; members: readonly Member[] }[];

/** Someone while they're being put together: the members they are, and the groups those are in. */
interface Person {
  members: Member[];
  groups: Set<string>;
  /** The user has said who this is (FriendPrefs.people). */
  said: boolean;
}

/**
 * How much of a claim an account has to a name, among these members: in how
 * many groups it's on it, and then in how many places in all. Who is in a
 * pair was taken from a group, so on its own that says less.
 */
function claimTo(name: string, account: string, among: readonly Member[], inPair: (m: Member) => boolean): number[] {
  const places = among.filter((m) => isHeldBy(m, account) && sameName(m.displayName, name));
  return [places.filter((m) => !inPair(m)).length, places.length];
}

/** Which of two lists of numbers is the greater, at the first place they differ: more than 0, `a` is. */
const compare = (a: readonly number[], b: readonly number[]): number => a.map((n, i) => n - b[i]!).find((d) => d !== 0) ?? 0;

/** Everyone in these groups except the user. */
const othersIn = (groups: Groups, userId: string): Member[] => groups.flatMap((g) => g.members.filter((m) => !isHeldBy(m, userId)));

/** Each account on these members, with every one of them it is. */
function byAccount(members: readonly Member[]): Map<string, Member[]> {
  const held = new Map<string, Member[]>();
  for (const m of members) {
    for (const account of accountsOf(m)) {
      const list = held.get(account);
      if (list) list.push(m);
      else held.set(account, [m]);
    }
  }
  return held;
}

/**
 * Tells whether an account on a member can be somebody else, who tapped the
 * wrong name: it goes by another one elsewhere, somewhere that another
 * account on this name isn't. And that one has the better claim to the name,
 * or as good a one and had it first. `held` is everyone's (byAccount).
 */
function wrongNames(groups: Groups, held: ReadonlyMap<string, readonly Member[]>): (account: string, m: Member) => boolean {
  const pairs = new Set(groups.filter((g) => g.group?.pair).flatMap((g) => g.members.map((m) => m.id)));
  return (account, m) => {
    const accounts = accountsOf(m);
    const claim = (x: string) => claimTo(m.displayName, x, held.get(x)!, (y) => pairs.has(y.id));
    return accounts.some(
      (other) =>
        other !== account &&
        held.get(account)!.some((x) => !sameName(x.displayName, m.displayName) && !isHeldBy(x, other)) &&
        (compare(claim(other), claim(account)) || accounts.indexOf(account) - accounts.indexOf(other)) > 0
    );
  };
}

/**
 * Whose account someone in these groups is taken to be: the first that
 * joined as them, but for one that can be somebody else (wrongNames). A
 * group's link lets whoever has it join as anyone there, and nobody is told.
 * So of the accounts on a name, the first is as likely as any to be the
 * friend, and another can be a second device of theirs or a stranger.
 */
export function accountOn(groups: Groups, userId: string): (m: Member) => string | undefined {
  const wrong = wrongNames(groups, byAccount(othersIn(groups, userId)));
  return (m) => accountsOf(m).find((account) => !wrong(account, m));
}

/**
 * Everyone in the user's groups except the user, each as the members they
 * are, in the groups' order. `people` is what the user has said
 * (FriendPrefs.people). A member in it that isn't in these groups any more is
 * passed over.
 */
export function matchFriends(
  groups: Groups,
  userId: string,
  people: readonly (readonly string[])[] = [],
  kept: readonly (readonly string[])[] = []
): Member[][] {
  const others = othersIn(groups, userId);
  const byId = new Map(others.map((m) => [m.id, m]));
  const personOf = new Map<string, Person>();
  const add = (p: Person, m: Member) => {
    p.members.push(m);
    p.groups.add(m.groupId);
    personOf.set(m.id, p);
  };

  for (const [lists, said] of [[people, true], [kept, false]] as const) {
    for (const ids of lists) {
      const p: Person = { members: [], groups: new Set(), said };
      for (const id of ids) {
        const m = byId.get(id);
        if (m && !personOf.has(id) && !p.groups.has(m.groupId)) add(p, m);
      }
    }
  }
  for (const m of others) {
    if (!personOf.has(m.id)) add({ members: [], groups: new Set(), said: false }, m);
  }

  const held = byAccount(others);
  const wrong = wrongNames(groups, held);

  const join = (a: Member, b: Member) => {
    const into = personOf.get(a.id)!;
    const from = personOf.get(b.id)!;
    // Two people the user has told apart stay apart, and so do two in one group.
    if (into === from || (into.said && from.said)) return;
    for (const g of from.groups) if (into.groups.has(g)) return;
    for (const m of from.members) add(into, m);
    into.said ||= from.said;
  };
  // Those with the same name first. If an account is two people in one group's eyes, because someone
  // once picked the wrong name, a third group then goes to the one it's named like.
  const sure = [...held].map(([account, members]) => members.filter((m) => !wrong(account, m)));
  for (const alike of [true, false]) {
    for (const members of sure) {
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          if (sameName(members[i].displayName, members[j].displayName) === alike) join(members[i], members[j]);
        }
      }
    }
  }

  // In the groups' order, whichever order they were put together in.
  const place = new Map(others.map((m, i) => [m.id, i]));
  const seen = new Set<Person>();
  const friends: Member[][] = [];
  for (const m of others) {
    const p = personOf.get(m.id)!;
    if (seen.has(p)) continue;
    seen.add(p);
    friends.push([...p.members].sort((a, b) => place.get(a.id)! - place.get(b.id)!));
  }
  return friends;
}

/**
 * What a friend is called: the name most of the groups have them under, or
 * the first of those that tie. `members` in the groups' order, newest first.
 */
export function friendName(members: readonly Pick<Member, 'displayName'>[]): string {
  const count = new Map<string, number>();
  for (const { displayName } of members) count.set(foldName(displayName), (count.get(foldName(displayName)) ?? 0) + 1);
  const most = Math.max(0, ...count.values());
  return members.find((m) => count.get(foldName(m.displayName)) === most)?.displayName ?? '';
}

/**
 * What's between the user and one friend, in one currency, outside every
 * group (Group.pair): `there`, who the friend is in the one there is, and
 * `from`, who a new one would be made from. `name` is what the user knows the
 * friend by, and `friend` is everyone they are (matchFriends).
 *
 * One account of theirs is let into it: `from`'s, by `accountOf` (accountOn).
 * Any other on the name gets in with the link, as into any group.
 */
export function pairFor(
  friend: readonly Member[],
  name: string,
  currency: string,
  groupOf: (groupId: string) => Pick<Group, 'pair' | 'currency'> | undefined,
  accountOf: (m: Member) => string | undefined
): { there?: Member; from: Member } {
  const inPair = (m: Member) => Boolean(groupOf(m.groupId)?.pair);
  const rank = (m: Member): number[] => [
    // Someone who has joined, before a name nobody has.
    Number(m.claimedByUserId !== undefined),
    Number(sameName(m.displayName, name)),
    ...claimTo(name, accountOf(m) ?? '', friend, inPair),
    Number(!inPair(m)),
  ];
  /** The one that ranks highest, and the first of those that tie. */
  const best = (of: readonly Member[]) => [...of].sort((a, b) => compare(rank(b), rank(a)))[0];
  const there = best(friend.filter((m) => inPair(m) && groupOf(m.groupId)!.currency === currency));
  return { ...(there ? { there } : {}), from: best(friend)! };
}

/** A group's name can be this long, and two members' names can be longer together. */
const PAIR_NAME_LENGTH = 80;

/** What a pair is called where only a group's name shows: an app from before pairs, and the group's shared page. */
export const pairName = (mine: string, theirs: string): string => `${mine} & ${theirs}`.slice(0, PAIR_NAME_LENGTH).trim();

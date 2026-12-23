/**
 * Putting friends the user already has into a group: which of them to offer
 * (FriendChips), and what says they're the same people in it. Pure, so it can
 * be tested.
 *
 * A name alone never makes two people one (matchFriends), so a name that's
 * typed is somebody new, even when it's exactly a friend's. Whoever is tapped
 * isn't: the app knows who was meant, and says so once the server has made
 * the member they are there.
 */

import { foldName, type SyncView } from '@sattle/core';
import { friendsOf, friendWith, keepsFriends, type Friend } from '../data/friends';

/** Someone in a group, or about to be: what they're called there, and one of the members they are, when that's known. */
export interface InGroup {
  displayName: string;
  id?: string;
}

/** As many as are offered at a time. The rest are found by typing. */
const AT_ONCE = 6;

/**
 * The friends to offer for a group with `already` in it, in the order of
 * `friends`. With something `typed`, only those whose name starts with it.
 *
 * Whoever is in the group is left out, and so is anyone with the same name as
 * somebody who is: the group would have no way to tell the two apart. So is a
 * friend who's only in what the user has hidden, as on the Friends tab.
 *
 * Someone who has never joined is a friend for each group they're in, until
 * the user says they're one person. So each name comes once before any comes
 * twice, or one of them could take everybody's place.
 */
export function friendsToOffer(friends: readonly Friend[], already: readonly InGroup[], typed = ''): Friend[] {
  const ids = new Set(already.map((p) => p.id));
  const names = new Set(already.map((p) => foldName(p.displayName)));
  const start = foldName(typed);
  const offered = new Set<string>();
  const [once, again]: [Friend[], Friend[]] = [[], []];
  for (const f of friends) {
    const name = foldName(f.name);
    if (f.shared.length === 0 || !name.startsWith(start) || names.has(name) || f.members.some((m) => ids.has(m.id))) continue;
    (offered.has(name) ? again : once).push(f);
    offered.add(name);
  }
  return [...once, ...again].slice(0, AT_ONCE);
}

/**
 * What to say once people have been put in a group, for setPeople
 * (useFriendActions): each friend among them is who they were and the new
 * member, one list a friend. `id` is any member they were before. Someone
 * without one was only typed, and nothing is said of them. Empty when there's
 * nothing to say, or the server doesn't keep it (keepsFriends).
 */
export function samePeople(view: SyncView | null, put: readonly { id?: string; memberId: string }[]): string[][] {
  if (!view || !keepsFriends(view)) return [];
  const friends = friendsOf(view);
  return put.flatMap(({ id, memberId }) => {
    const friend = id && friendWith(friends, id);
    return friend ? [[...friend.members.map((m) => m.id), memberId]] : [];
  });
}

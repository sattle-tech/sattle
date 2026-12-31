/**
 * Joining: the group's shared link (/g/<token>, see groupLinks.ts) also lets
 * whoever holds it join. They pick which of the group's people they are, or,
 * if the group hasn't listed them, give their own name, and they are in: a
 * member like any other, who can read and write everything in the group.
 *
 * Anyone on the list can be picked, including someone who has joined. That
 * is how one person is in the group from more than one phone or browser:
 * each device is an account of its own, and each is that member (members.ts
 * in core). It is also how someone who lost the device they joined with gets
 * back in. It means whoever holds the link can be anyone in the group.
 *
 * A group can ask to look first (Group.approveJoins, off until someone in the
 * group turns it on under Manage). Then picking a name makes a request, not a
 * member, and someone already in the group has to let them in. The request
 * carries a four-digit code both sides see, to tell two people asking for one
 * name apart.
 *
 * The link doesn't run out by itself: anyone in the group can replace it or
 * turn it off, and the requests waiting on it can be turned down.
 *
 * It is the same token throughout: /g/<token> is the page that shows the
 * group, and /join/<token> is where someone says who they are. /join/
 * responses carry names only, never member or group ids, and so does what
 * the person asking is shown of their request.
 */

import { createHash, randomInt } from 'node:crypto';

import { Hono } from 'hono';
import { z } from 'zod';

import {
  SattleError,
  accountsOf,
  currencyWord,
  isHeldBy,
  minorDigits,
  sameName,
  type Group,
  type GroupLink,
  type JoinView,
  type JoinRequest,
  type Member,
  type PendingJoin,
} from '@sattle/core';

import type { AppEnv, Ctx } from '../context';
import { transaction } from '../db';
import { comeBackAs, moveOutOfPairs, notThemAfterAll } from '../friends';
import { checkCanBeSomeoneElse, checkNotPair } from '../groupRules';
import { parse } from '../http';
import { idempotency } from '../middleware';
import { newId, nowIso, type Repo, type StoredJoinRequest } from '../repo';

const Name = z.string().trim().min(1).max(40);

/** The token, and who they are: a `ref` from the join page, or their own name if they weren't on it. */
const JoinBody = z.union([
  z.object({ token: z.string().min(1), appVersion: z.string().optional(), ref: z.string().min(1) }),
  z.object({ token: z.string().min(1), appVersion: z.string().optional(), displayName: Name }),
]);

/** Who someone already in the group really is: one of its members, or their own name if they aren't among them. */
const WhoIAmBody = z.union([z.object({ memberId: z.string().min(1) }), z.object({ displayName: Name })]);

/**
 * An app from before rials takes every currency to have two decimals: it would
 * show OMR 0.330 as OMR 3.30, and save what's typed as a tenth of it. Those
 * don't say their version when joining, and the ones since do.
 */
function checkCanCount(group: Group, appVersion: string | undefined) {
  if (minorDigits(group.currency) > 2 && !appVersion) {
    throw new SattleError('conflict', `${group.name} is kept in ${currencyWord(group.currency)}. Update Sattle to join it.`);
  }
}

/**
 * What the page sends back to say who someone is. A hash of the link and the
 * member, so it says nothing about who the members are and is no use with
 * another link.
 */
const memberRef = (token: string, memberId: string) =>
  createHash('sha256').update(`${token}:${memberId}`).digest('base64url').slice(0, 16);

/**
 * How many people can be waiting on one group. Making accounts is free, so
 * without a cap a leaked link could bury the real request under fake ones.
 */
export const MAX_PENDING_JOINS = 20;

/** Four digits, for telling apart two people asking to be the same person. Not a secret. */
const newJoinCode = () => String(randomInt(0, 10_000)).padStart(4, '0');

/**
 * Who someone joins as. `memberId` is the member they picked, if they picked
 * one; without it, they're added under `displayName`.
 */
interface Who {
  memberId?: string;
  displayName: string;
}

/** What the person asking is shown: names, no ids. */
function seenByAsker(repo: Repo, req: StoredJoinRequest): JoinRequest {
  return {
    id: req.id,
    groupName: repo.group(req.groupId)!.name,
    name: req.memberId ? repo.member(req.memberId)!.displayName : req.displayName,
    code: req.code,
    status: req.status,
    createdAt: req.createdAt,
  };
}

/** The user's own requests to join, waiting or turned down: GET /me/join-requests, and part of GET /sync. */
export function joinRequestsOfUser(repo: Repo, userId: string): JoinRequest[] {
  return repo.joinRequestsOf(userId).map((req) => seenByAsker(repo, req));
}

/**
 * Who is waiting to be let into a group, oldest first, as `viewerId` sees it:
 * GET /groups/:id/join-requests, and part of GET /sync. A request for
 * someone who has joined says so, and whether that is the person looking:
 * letting it in makes the asker them too.
 */
export function pendingJoinsOf(repo: Repo, groupId: string, viewerId: string): PendingJoin[] {
  return repo.pendingJoins(groupId).map((req) => {
    const member = req.memberId ? repo.member(req.memberId) : undefined;
    return {
      id: req.id,
      name: member ? member.displayName : req.displayName,
      existing: Boolean(member),
      ...(member?.claimedByUserId ? { joined: isHeldBy(member, viewerId) ? ('you' as const) : ('someone' as const) } : {}),
      code: req.code,
      createdAt: req.createdAt,
    };
  });
}

export function joinRoutes({ db, repo, wallets }: Ctx) {
  const r = new Hono<AppEnv>();
  const once = idempotency(db);

  /** The group's link, if it is still the one that works. 404 not_found once it was replaced or turned off. */
  const live = (token: string) => {
    const link = repo.groupLink(token);
    if (!link) throw new SattleError('not_found', 'This link is no longer valid.');
    return link;
  };

  /**
   * Who the body says they are, among `members` of the link's group.
   *   nobody in the group has that ref      → 404 not_found
   *   that name is a ghost waiting to join  → 409 conflict: they should pick it,
   *                                           not start a second row beside it
   *   a new name, in what's between two     → 409 conflict: it's theirs alone
   *   people (Group.pair)
   */
  const whoIs = (link: GroupLink, who: { ref: string } | { displayName: string }, members: Member[]): Who => {
    if ('displayName' in who) {
      if (repo.group(link.groupId)!.pair) {
        throw new SattleError('conflict', `This is just between ${members.map((m) => m.displayName).join(' and ')}. Pick which of them you are.`);
      }
      const waiting = members.find((m) => !m.claimedByUserId && sameName(m.displayName, who.displayName));
      if (waiting) {
        throw new SattleError('conflict', `${waiting.displayName} is already in this group. Pick that name to join as them.`);
      }
      return { displayName: who.displayName };
    }
    const member = members.find((m) => memberRef(link.token, m.id) === who.ref);
    if (!member) throw new SattleError('not_found', 'That person is no longer in this group.');
    return { memberId: member.id, displayName: member.displayName };
  };

  /** A new member under a name someone has joined as could be them again, or somebody else, and nobody could tell which. */
  const checkNameIsFree = (members: Member[], displayName: string) => {
    const taken = members.find((m) => m.claimedByUserId && sameName(m.displayName, displayName));
    if (taken) {
      throw new SattleError(
        'conflict',
        `${taken.displayName} has already joined. If that’s you, pick ${taken.displayName} on the list. Otherwise give a name that tells you apart.`
      );
    }
  };

  /**
   * Makes them the member they picked, or a new one under the name they
   * gave, after everyone else. A member someone has joined as already, even
   * a moment ago, gets them as another device: both are that member.
   */
  const admit = (groupId: string, userId: string, who: Who): Member => {
    const status = wallets.statusFor(userId);
    if (!who.memberId) {
      return repo.appendMember({ id: newId('m'), groupId, displayName: who.displayName, status, claimedByUserId: userId });
    }
    if (!repo.claimMember(who.memberId, userId, status)) repo.addAccount(who.memberId, userId, status);
    return repo.member(who.memberId)!;
  };

  /** Public, read-only: what the join page shows, and who it offers to join as: everyone in the group. */
  r.get('/join/:token', (c) => {
    const link = live(c.req.param('token'));
    const group = repo.group(link.groupId)!;
    const view: JoinView = {
      groupName: group.name,
      currency: group.currency,
      approveJoins: group.approveJoins,
      members: repo.members(link.groupId).map((m) => ({
        ref: memberRef(link.token, m.id),
        name: m.displayName,
        ...(m.claimedByUserId ? { joined: true as const } : {}),
      })),
      ...(group.pair ? { pair: true as const } : {}),
    };
    return c.json(view);
  });

  /**
   * Authed. The link's group, when the caller is already in it; null when
   * they aren't. The link is the one in the group's chat, so the people in
   * the group open it too, and the join page has nothing to ask them: the
   * app opens the group instead. The Group is only for someone in it. It
   * isn't under /join/ or /g/, which answer without an account.
   *   link not usable   → as `live` above
   */
  r.get('/links/:token/group', (c) => {
    const link = live(c.req.param('token'));
    const user = c.get('user');
    const mine = repo.memberForUser(link.groupId, user.id);
    return c.json(mine ? repo.groupForUser(link.groupId, user.id) : null);
  });

  /**
   * Authed. The signed-in user joins the link's group, and gets their Member
   * back (201). With a `ref`, they become the person they picked on the join
   * page, with the balance already on that name: a ghost, or someone who has
   * joined, as another device of theirs. With a `displayName`, they weren't
   * on the page and are added as a new member. A request they had waiting on
   * this group is gone: they're in.
   *   link not usable                       → as `live` above
   *   already in this group                 → 409 conflict (one account, one member)
   *   the group has to let people in        → 409 conflict: ask (/join-requests)
   *   a new name someone has joined as      → 409 conflict: pick them on the
   *                                           list, or give a name that tells
   *                                           the two apart
   *   as `whoIs` above
   */
  r.post('/join', once, async (c) => {
    const user = c.get('user');
    const { token, appVersion, ...who } = parse(JoinBody, await c.req.json());

    const member = transaction(db, () => {
      const link = live(token);
      const group = repo.group(link.groupId)!;
      if (repo.memberForUser(group.id, user.id)) {
        throw new SattleError('conflict', group.pair ? 'You’ve already joined.' : 'You’re already in this group.');
      }
      checkCanCount(group, appVersion);
      if (group.approveJoins) {
        throw new SattleError('conflict', `Someone in ${group.name} has to let you in. Ask to join instead.`);
      }
      const members = repo.members(link.groupId);
      const picked = whoIs(link, who, members);
      if (!picked.memberId) checkNameIsFree(members, picked.displayName);
      const asked = repo.joinRequestsOf(user.id).find((x) => x.groupId === link.groupId);
      if (asked) repo.deleteJoinRequest(asked.id);
      // Someone already in, on another device, isn't someone joining: only a new name or a ghost is.
      const arriving = !picked.memberId || !repo.member(picked.memberId)?.claimedByUserId;
      const joined = admit(link.groupId, user.id, picked);
      comeBackAs(repo, user.id, joined);
      if (arriving) repo.noteGroupChange(link.groupId, joined.id, { kind: 'joined', name: joined.displayName });
      return joined;
    });
    return c.json(member, 201);
  });

  /**
   * Authed, anyone in the group. For someone who picked the wrong name when
   * they joined: from here on they are the member they say, another of the
   * group's or a new one under their own name, and the Member is returned.
   * It is leaving and joining again in one, so they're never out of the
   * group, and it asks for no yes in one that approves joins: they were let
   * in already. The name they had goes back to how it was before them, with
   * its history and balance, for whoever it belongs to or any other device
   * already on it; what they put in under it stays under it. What they set as
   * that person goes with them (forgetTheirs), what someone shares with that
   * person alone goes from them (moveOutOfPairs). The account's own name is
   * its own (PUT /me), and stays.
   *
   * Like the link, it can make them someone who has joined, since that can be
   * them on another device. The link's way of doing that leaves no trace;
   * this always does, in the group's log.
   *   not in the group, or no such member   → 404 not_found
   *   a payment that name is part of        → 409 conflict
   *   a name the group already has          → 409 conflict: pick them instead
   *   they made the group                   → 400 invalid_input
   *   in what's between two people, a new
   *   name, or the other one's once joined,
   *   with nobody else on the user's own    → 400 invalid_input
   */
  r.put('/groups/:id/me', once, async (c) => {
    const user = c.get('user');
    const who = parse(WhoIAmBody, await c.req.json());
    const member = transaction(db, () => {
      const g = repo.groupForUser(c.req.param('id'), user.id);
      const was = repo.memberForUser(g.id, user.id)!;
      const members = repo.members(g.id);
      let to: Who;
      if ('memberId' in who) {
        const picked = members.find((m) => m.id === who.memberId);
        if (!picked) throw new SattleError('not_found', 'That person is no longer in this group.');
        if (picked.id === was.id) return was;
        // Between two people, somebody has to go on being each of them.
        if (picked.claimedByUserId && accountsOf(was).length === 1) checkNotPair(g);
        to = { memberId: picked.id, displayName: picked.displayName };
      } else {
        checkNotPair(g);
        // Somebody else of the same name, whose place they took: "pick it on the list" is no help, since it's theirs now.
        if (sameName(was.displayName, who.displayName)) {
          throw new SattleError('conflict', `You’re ${was.displayName} now. Give a name that tells the two of you apart.`);
        }
        const listed = members.find((m) => !m.claimedByUserId && sameName(m.displayName, who.displayName));
        if (listed) throw new SattleError('conflict', `${listed.displayName} is already in this group. Pick that name instead.`);
        checkNameIsFree(members, who.displayName);
        to = { displayName: who.displayName };
      }
      checkCanBeSomeoneElse(repo, g, was, user.id);

      repo.removeAccount(was.id, user.id);
      const now = admit(g.id, user.id, to);
      moveOutOfPairs(repo, user.id, was, now);
      notThemAfterAll(repo, user.id, was);
      // As leaving is: another device still on the name means nobody left it.
      if (repo.member(was.id)!.claimedByUserId) repo.forgetTheirs(was.id);
      else repo.noteGroupChange(g.id, was.id, { kind: 'left', name: was.displayName });
      repo.noteGroupChange(g.id, now.id, { kind: 'joined', name: now.displayName });
      return now;
    });
    return c.json(member);
  });

  const asSeenByAsker = (req: StoredJoinRequest): JoinRequest => seenByAsker(repo, req);

  /** A request, for someone in its group. Anyone else gets not_found, as for the group itself. */
  const requestFor = (id: string, userId: string) => {
    const req = repo.joinRequest(id);
    if (!req) throw new SattleError('not_found', 'Nobody is waiting to join with that request.');
    repo.groupForUser(req.groupId, userId);
    return req;
  };

  /** The person who asked, for their own request. */
  const ownRequest = (id: string, userId: string) => {
    const req = repo.joinRequest(id);
    if (!req || req.userId !== userId) throw new SattleError('not_found', 'That request isn’t there any more.');
    return req;
  };

  /**
   * Authed. The signed-in user asks to join the link's group, and gets
   * their JoinRequest back (201), `pending`. Nothing is theirs until someone
   * in the group lets them in. This is the way in to a group that approves
   * joins; a group that doesn't can still be asked, and the answer is the
   * same yes.
   *
   * With a `ref`, they ask to be the person they picked on the join page,
   * with the balance already on that name: a ghost, or someone who has
   * joined, as another device of theirs. With a `displayName`, they weren't
   * on the page and ask to be added as a new member. Asking again replaces
   * their last request, so picking the wrong name is fixed by picking the
   * right one.
   *   link not usable                       → as `live` above
   *   already in this group                 → 409 conflict (one account, one member)
   *   as `whoIs` above
   *   MAX_PENDING_JOINS already waiting     → 409 conflict
   * More than one person can ask to be the same person, and each can be let in.
   */
  r.post('/join-requests', once, async (c) => {
    const user = c.get('user');
    const { token, appVersion, ...who } = parse(JoinBody, await c.req.json());

    const req = transaction(db, () => {
      const link = live(token);
      if (repo.memberForUser(link.groupId, user.id)) {
        throw new SattleError('conflict', 'You’re already in this group.');
      }
      checkCanCount(repo.group(link.groupId)!, appVersion);
      const picked = whoIs(link, who, repo.members(link.groupId));
      const mine = repo.joinRequestsOf(user.id).find((x) => x.groupId === link.groupId && x.status === 'pending');
      if (!mine && repo.pendingJoinCount(link.groupId) >= MAX_PENDING_JOINS) {
        throw new SattleError('conflict', 'Too many people are waiting to join this group. Ask someone in it to look at who’s waiting.');
      }
      return repo.putJoinRequest({
        id: newId('jr'),
        groupId: link.groupId,
        userId: user.id,
        memberId: picked.memberId,
        displayName: picked.displayName,
        code: newJoinCode(),
        createdAt: nowIso(),
      });
    });
    return c.json(asSeenByAsker(req), 201);
  });

  /** Authed. The user's own requests, waiting or turned down. Names only. */
  r.get('/me/join-requests', (c) => c.json(joinRequestsOfUser(repo, c.get('user').id)));

  /** Authed. The asker takes back a request, or clears one that was turned down. */
  r.delete('/join-requests/:id', once, (c) => {
    repo.deleteJoinRequest(ownRequest(c.req.param('id'), c.get('user').id).id);
    return c.json({ ok: true });
  });

  /**
   * Authed, members only. Who is waiting to be let in, oldest first. A
   * request for someone who has joined says so, and whether that is the
   * person looking: letting it in makes the asker them too.
   */
  r.get('/groups/:id/join-requests', (c) => {
    const me = c.get('user').id;
    const g = repo.groupForUser(c.req.param('id'), me);
    return c.json(pendingJoinsOf(repo, g.id, me));
  });

  /**
   * Authed, anyone in the group. Lets the person in: they become the person
   * they asked to be, alongside anyone who has joined as them already, or a
   * new member under the name they gave, and the request is gone. Returns
   * the Member.
   *   not in the group, or no such request   → 404 not_found
   *   it was already turned down             → 409 conflict
   *   they're in the group already           → 409 conflict
   * The member is `joined`, or `nwc_linked` if an account that is them has a
   * wallet connected.
   */
  r.post('/join-requests/:id/approve', once, (c) => {
    const user = c.get('user');
    const member = transaction(db, () => {
      const req = requestFor(c.req.param('id'), user.id);
      if (req.status !== 'pending') throw new SattleError('conflict', `${req.displayName} was already turned down.`);
      if (repo.memberForUser(req.groupId, req.userId)) {
        throw new SattleError('conflict', `${req.displayName} is already in this group.`);
      }
      repo.deleteJoinRequest(req.id);
      const admitted = admit(req.groupId, req.userId, { memberId: req.memberId, displayName: req.displayName });
      // A payment that's holding them back is between them and one other person, who may not be who's letting them in.
      comeBackAs(repo, req.userId, admitted, () => `${req.displayName} can’t be let in just yet. Try again in a few minutes.`);
      repo.noteGroupChange(req.groupId, repo.memberForUser(req.groupId, user.id)?.id, { kind: 'let_in', name: admitted.displayName });
      return admitted;
    });
    return c.json(member);
  });

  /** Authed, anyone in the group. Turns the request down; the person asking is shown that. */
  r.post('/join-requests/:id/decline', once, (c) => {
    const req = requestFor(c.req.param('id'), c.get('user').id);
    repo.declineJoinRequest(req.id);
    return c.json({ ok: true });
  });

  return r;
}

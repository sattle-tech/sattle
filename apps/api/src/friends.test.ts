/**
 * Friends: who is who, what two people share outside every group, settling
 * with one friend everywhere at once, and putting right a name picked by
 * mistake. Through the routes, on a server as production's is.
 */

import { describe, expect, it } from 'vitest';

import {
  matchFriends,
  type Debt,
  type Expense,
  type FriendPrefs,
  type Group,
  type GroupGuestView,
  type GroupLink,
  type GroupLogEntry,
  type GroupSnapshot,
  type GuestView,
  type JoinRequest,
  type JoinView,
  type Member,
  type OpenedPair,
  type PayLink,
  type Settlement,
  type SyncAnswer,
  type SyncView,
  type User,
} from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import { SimulatedPayments } from './payments';
import { createRepo } from './repo';

type Failure = { code: string; message: string };
type Someone = { user: User; token: string };

/** Long enough for what comes next to have a later time. */
const moment = () => new Promise((done) => setTimeout(done, 3));

/**
 * Om has made three groups: Goa and Flat with Aman in each, and Office with
 * Priya, in rupees unless said. Nobody else has joined.
 */
async function setup() {
  const db = openDb(':memory:');
  const app = createApp({
    db,
    payments: (repo) =>
      new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  async function call<T = Failure>(method: string, path: string, as?: Someone, body?: unknown, key?: string) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (as) headers.authorization = `Bearer ${as.token}`;
    if (key) headers['idempotency-key'] = key;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  }
  const signUp = async (displayName: string) => (await call<Someone>('POST', '/accounts', undefined, { displayName })).body;
  const om = await signUp('Om');

  /** A group of Om's, with these others in it, and each of its members by name. */
  const group = async (name: string, others: string[], currency = 'INR', by = om) => {
    const g = (await call<Group>('POST', '/groups', by, { name, currency, memberNames: others, simplifyDebts: false })).body;
    const members = (await call<Member[]>('GET', `/groups/${g.id}/members`, by)).body;
    return { id: g.id, of: Object.fromEntries(members.map((m) => [m.displayName, m.id])) as Record<string, string> };
  };
  /** Joins with the group's link, as the name given, as they'd tap it on the page. */
  const join = async (groupId: string, name: string, who: Someone, by = om) => {
    const { token } = (await call<GroupLink>('POST', `/groups/${groupId}/link`, by)).body;
    const page = (await call<JoinView>('GET', `/join/${token}`)).body;
    return call<Member>('POST', '/join', who, { token, ref: page.members.find((m) => m.name === name)!.ref });
  };
  const spend = (groupId: string, paidByMemberId: string, among: string[], amount: number, by = om, description = 'Dinner') =>
    call<Expense>('POST', `/groups/${groupId}/expenses`, by, {
      description, amount, paidByMemberId, splitMode: 'equal', parts: among.map((memberId) => ({ memberId })),
    });
  const sync = async (as: Someone) => (await call<Extract<SyncAnswer, SyncView>>('GET', '/sync', as)).body;
  const debts = async (groupId: string, as = om) => (await call<Debt[]>('GET', `/groups/${groupId}/debts`, as)).body;
  /** What Om, or whoever, shares with that friend alone, as POST /pairs answers it. */
  const openPair = async (memberId: string, as = om, currency = 'INR') => {
    const { status, body } = await call<OpenedPair>('POST', '/pairs', as, { memberId, currency });
    return { status, body: status < 300 ? { ...body.pair, friends: body.friends } : (body as unknown as GroupSnapshot & { friends: FriendPrefs }) };
  };
  /** The same with someone who's in no group of theirs, by name. */
  const pairWith = async (name: string, as = om, more = {}) => (await call<OpenedPair>('POST', '/pairs', as, { name, currency: 'INR', ...more })).body.pair;
  /** What each thing they share with one friend is called, oldest first. */
  const pairsOf = async (who: Someone) => (await sync(who)).groups.filter((g) => g.group.pair).map((g) => g.group.name).reverse();
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  const goa = await group('Goa', ['Aman', 'Bob']);
  const flat = await group('Flat', ['Aman']);
  const office = await group('Office', ['Priya']);
  return { db, app, call, signUp, group, join, spend, sync, debts, openPair, pairWith, pairsOf, count, om, goa, flat, office };
}

describe('PUT /me/friends', () => {
  it('keeps what someone says about who is who, for them alone', async () => {
    const t = await setup();
    expect((await t.call<FriendPrefs>('GET', '/me/friends', t.om)).body).toEqual({ people: [], kept: [], hidden: [] });

    const same = [t.goa.of.Aman, t.flat.of.Aman];
    const said = await t.call<FriendPrefs>('PUT', '/me/friends', t.om, { people: [same] });
    expect(said).toMatchObject({ status: 200, body: { people: [same], kept: [], hidden: [] } });
    expect((await t.sync(t.om)).friends).toEqual(said.body);

    // Someone else in one of those groups sees nothing of it.
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Bob', bob);
    expect((await t.sync(bob)).friends).toEqual({ people: [], kept: [], hidden: [] });

    // Then that they aren't, after all: a list each.
    expect((await t.call<FriendPrefs>('PUT', '/me/friends', t.om, { people: same.map((id) => [id]) })).body.people).toEqual([[same[0]], [same[1]]]);
  });

  it('takes someone out of who they were said to be before', async () => {
    const t = await setup();
    const paris = await t.group('Paris', ['Aman']);
    const all = [t.goa.of.Aman, t.flat.of.Aman, paris.of.Aman];
    await t.call('PUT', '/me/friends', t.om, { people: [all] });
    const { people } = (await t.call<FriendPrefs>('PUT', '/me/friends', t.om, { people: [[all[1]]] })).body;
    expect(people).toEqual([[all[0], all[2]], [all[1]]]);
  });

  it('refuses the user, a stranger, two in one group, and one person twice', async () => {
    const t = await setup();
    const say = (people: string[][], as = t.om) => t.call('PUT', '/me/friends', as, { people });
    expect(await say([[t.goa.of.Om]])).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await say([['m-nobody']])).toMatchObject({ status: 404 });
    // Not theirs to say anything about, and told no more than if there were no such person.
    const eve = await t.signUp('Eve');
    expect((await say([[t.goa.of.Aman]], eve)).body).toEqual((await say([['m-nobody']], eve)).body);
    expect(await say([[t.goa.of.Aman, t.goa.of.Bob]])).toMatchObject({ status: 409, body: { code: 'conflict' } });
    expect(await say([[t.goa.of.Aman], [t.flat.of.Aman, t.goa.of.Aman]])).toMatchObject({ status: 400 });
    // One of several being wrong leaves everything as it was.
    expect((await t.sync(t.om)).friends).toEqual({ people: [], kept: [], hidden: [] });
  });

  it('goes with the person, the group or the account it is about', async () => {
    const t = await setup();
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman], [t.goa.of.Bob]] });
    expect((await t.call('DELETE', `/groups/${t.goa.id}/members/${t.goa.of.Bob}`, t.om)).status).toBe(200);
    expect((await t.sync(t.om)).friends!.people).toEqual([[t.goa.of.Aman, t.flat.of.Aman]]);
    expect((await t.call('DELETE', `/groups/${t.goa.id}`, t.om)).status).toBe(200);
    expect((await t.sync(t.om)).friends!.people).toEqual([[t.flat.of.Aman]]);
    expect((await t.call('DELETE', '/me', t.om)).status).toBe(200);
    expect(t.count('friend_members')).toBe(0);
  });

  it('goes with them by itself, for a server from before it that’s put back', async () => {
    const t = await setup();
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Bob]] });
    // All that one knows to do for someone with no history.
    t.db.prepare('DELETE FROM members WHERE id = ?').run(t.goa.of.Bob);
    expect(t.count('friend_members')).toBe(0);
  });

  it('says nothing of a group the user has left, and has it again if they come back', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    const { token } = (await t.call<GroupLink>('POST', `/groups/${t.goa.id}/link`, t.om)).body;
    const ref = async (name: string) => (await t.call<JoinView>('GET', `/join/${token}`)).body.members.find((m) => m.name === name)!.ref;
    await t.call('POST', '/join', bob, { token, ref: await ref('Bob') });
    await t.call('PUT', '/me/friends', bob, { people: [[t.goa.of.Aman]] });
    await t.call('POST', `/groups/${t.goa.id}/leave`, bob);
    expect((await t.sync(bob)).friends!.people).toEqual([]);
    await t.call('POST', '/join', bob, { token, ref: await ref('Bob') });
    expect((await t.sync(bob)).friends!.people).toEqual([[t.goa.of.Aman]]);
  });
});

/** Each friend Om, or whoever, has by that name anywhere, as the groups they're in. */
async function friendsNamed(t: Awaited<ReturnType<typeof setup>>, name: string, as = t.om) {
  const view = await t.sync(as);
  const nameOf = new Map(view.groups.map((g) => [g.group.id, g.group.name]));
  return matchFriends(view.groups, as.user.id, view.friends!.people, view.friends!.kept)
    .filter((members) => members.some((m) => m.displayName === name))
    .map((members) => members.map((m) => nameOf.get(m.groupId)).sort());
}

describe('who is who, as people come and go', () => {
  const amans = (t: Awaited<ReturnType<typeof setup>>, as = t.om) => friendsNamed(t, 'Aman', as);

  it('keeps a friend one person when they leave one of the groups', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    expect(await amans(t)).toEqual([['Flat', 'Goa']]);
    expect((await t.call('POST', `/groups/${t.flat.id}/leave`, aman)).status).toBe(200);
    expect(await amans(t)).toEqual([['Flat', 'Goa']]);
  });

  it('keeps them one person when their account goes, with what the two of you share', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    // Opened by Aman, so nothing has been said by Om about who it's with.
    const { group } = (await t.openPair(t.goa.of.Om, aman)).body;
    await t.spend(group.id, group.memberIds[0], group.memberIds, 5000, aman);
    expect(await amans(t)).toEqual([['Aman & Om', 'Flat', 'Goa']]);
    expect((await t.call('DELETE', '/me', aman)).status).toBe(200);
    expect(await amans(t)).toEqual([['Aman & Om', 'Flat', 'Goa']]);
  });

  it('adds to what was already said about them, and says nothing for someone they were one person to anyway', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    const work = await t.group('Work', ['A. Khanna']);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, work.of['A. Khanna']]] });
    await t.call('POST', `/groups/${t.flat.id}/leave`, aman);
    expect((await t.sync(t.om)).friends!.people.map((ids) => [...ids].sort())).toEqual([[t.goa.of.Aman, t.flat.of.Aman, work.of['A. Khanna']].sort()]);
    // Bob sees Aman in Goa alone, so there's nothing to keep together.
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Bob', bob);
    await t.call('POST', `/groups/${t.goa.id}/leave`, aman);
    expect((await t.sync(bob)).friends!.people).toEqual([]);
  });

  it('keeps a friend one person when the group that said two devices are theirs is left, or deleted', async () => {
    for (const goes of ['left', 'deleted'] as const) {
      const t = await setup();
      const [phone, laptop, priya] = [await t.signUp('Aman'), await t.signUp('Aman'), await t.signUp('Priya')];
      const [trek, lunch, dinner] = [
        await t.group('Trek', ['Aman', 'Priya']),
        await t.group('Lunch', ['Aman', 'Priya']),
        await t.group('Dinner', ['Aman', 'Priya']),
      ];
      await t.join(trek.id, 'Aman', phone);
      await t.join(trek.id, 'Aman', laptop);
      await t.join(lunch.id, 'Aman', phone);
      await t.join(dinner.id, 'Aman', laptop);
      for (const g of [trek, lunch, dinner]) await t.join(g.id, 'Priya', priya);
      expect(await amans(t)).toEqual([['Dinner', 'Lunch', 'Trek'], ['Flat'], ['Goa']]);

      const gone = goes === 'left' ? await t.call('POST', `/groups/${trek.id}/leave`, t.om) : await t.call('DELETE', `/groups/${trek.id}`, t.om);
      expect(gone.status).toBe(200);
      expect(await amans(t)).toEqual([['Dinner', 'Lunch'], ['Flat'], ['Goa']]);
      // Only that's written down: Priya is one account everywhere, which goes on saying who she is.
      const { people, kept } = (await t.sync(t.om)).friends!;
      expect(kept.map((ids) => [...ids].sort())).toEqual([[lunch.of.Aman, dinner.of.Aman].sort()]);
      // And not as if Om had said it.
      expect(people).toEqual([]);
      // Deleted, it's gone for everyone, and he's one person to Priya still.
      expect(await amans(t, priya)).toEqual([goes === 'left' ? ['Dinner', 'Lunch', 'Trek'] : ['Dinner', 'Lunch']]);
    }
  });

  it('and one who joined after something was first kept with them', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.openPair(t.goa.of.Aman);
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    expect(await amans(t)).toEqual([['Flat', 'Goa', 'Om & Aman']]);
    expect((await t.call('DELETE', `/groups/${t.goa.id}`, t.om)).status).toBe(200);
    expect(await amans(t)).toEqual([['Flat', 'Om & Aman']]);
  });

  it('but not one with whoever had only been on their name in it', async () => {
    const t = await setup();
    const [bob, aman] = [await t.signUp('Bob'), await t.signUp('Aman')];
    const trek = await t.group('Trek', ['Bob']);
    // First on the name, with nothing else to say who Aman is: they're taken for one.
    await t.join(t.goa.id, 'Aman', bob);
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(trek.id, 'Bob', bob);
    expect(await amans(t)).toEqual([['Goa', 'Trek'], ['Flat']]);
    await t.call('POST', `/groups/${t.goa.id}/leave`, t.om);
    expect((await t.sync(t.om)).friends).toMatchObject({ people: [], kept: [] });
  });

  it('doesn’t make one person of two when someone leaves the name they had picked by mistake', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    const trek = await t.group('Trek', ['Bob']);
    await t.join(t.goa.id, 'Aman', bob);
    await t.join(trek.id, 'Bob', bob);
    expect(await amans(t)).toEqual([['Goa', 'Trek'], ['Flat']]);
    await t.call('POST', `/groups/${t.goa.id}/leave`, bob);
    expect(await amans(t)).toEqual([['Flat'], ['Goa']]);
  });

  it('nor when there’s already something said about who they really are', async () => {
    const t = await setup();
    const [bob, aman] = [await t.signUp('Bob'), await t.signUp('Aman')];
    const trek = await t.group('Trek', ['Bob']);
    // Something with Bob alone, from before he had joined anything, which says who he is.
    expect((await t.openPair(trek.of.Bob)).status).toBe(201);
    expect((await t.sync(t.om)).friends!.kept).toHaveLength(1);
    await t.join(trek.id, 'Bob', bob);
    await t.join(t.goa.id, 'Aman', bob);
    await t.call('POST', `/groups/${t.goa.id}/leave`, bob);
    await t.join(t.goa.id, 'Aman', aman);
    expect(await amans(t)).toEqual([['Flat'], ['Goa']]);
    expect(await friendsNamed(t, 'Bob')).toEqual([['Om & Bob', 'Trek'], ['Goa']]);
  });

  it('makes one friend of two names something was kept with, once one phone has joined as both', async () => {
    const t = await setup();
    // An Aman in each group, whom nobody has said are two people.
    await t.openPair(t.goa.of.Aman);
    await t.openPair(t.flat.of.Aman);
    expect(await amans(t)).toEqual([['Flat', 'Om & Aman'], ['Goa', 'Om & Aman']]);
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    expect(await amans(t)).toEqual([['Flat', 'Goa', 'Om & Aman', 'Om & Aman']]);
  });

  it('and of two devices that have each left a group, once both are on one name', async () => {
    const t = await setup();
    const [work, gym] = [await t.group('Work', ['Aman']), await t.group('Gym', ['Aman'])];
    const [laptop, phone] = [await t.signUp('Aman'), await t.signUp('Aman')];
    for (const [g, who] of [[t.goa, laptop], [t.flat, laptop], [work, phone], [gym, phone]] as const) await t.join(g.id, 'Aman', who);
    await t.call('POST', `/groups/${t.flat.id}/leave`, laptop);
    await t.call('POST', `/groups/${gym.id}/leave`, phone);
    expect(await amans(t)).toEqual([['Gym', 'Work'], ['Flat', 'Goa']]);
    const trek = await t.group('Trek', ['Aman']);
    await t.join(trek.id, 'Aman', laptop);
    await t.join(trek.id, 'Aman', phone);
    expect(await amans(t)).toEqual([['Flat', 'Goa', 'Gym', 'Trek', 'Work']]);
  });

  it('but never of two the user has said are two people', async () => {
    const t = await setup();
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman], [t.flat.of.Aman]] });
    await t.openPair(t.goa.of.Aman);
    await t.openPair(t.flat.of.Aman);
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    expect(await amans(t)).toEqual([['Flat', 'Om & Aman'], ['Goa', 'Om & Aman']]);
  });

  it('is still one person after the user leaves a group, says something, and comes back', async () => {
    const t = await setup();
    const [aman, bob] = [await t.signUp('Aman'), await t.signUp('Bob')];
    const trek = await t.group('Trek', ['Aman', 'Bob']);
    for (const g of [t.goa, trek]) {
      await t.join(g.id, 'Aman', aman);
      await t.join(g.id, 'Bob', bob);
    }
    await t.call('PUT', '/me/friends', bob, { people: [[t.goa.of.Aman, trek.of.Aman]] });
    await t.call('POST', `/groups/${t.goa.id}/leave`, bob);
    // A pair with him says who he is again, out of only the groups Bob can see.
    expect((await t.openPair(trek.of.Aman, bob)).status).toBe(201);
    await t.join(t.goa.id, 'Bob', bob);
    expect(await amans(t, bob)).toEqual([['Bob & Aman', 'Goa', 'Trek']]);
  });
});

describe('POST /pairs', () => {
  it('makes a group of two for a friend with no account, whole, and gives the same one back after', async () => {
    const t = await setup();
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman]] });
    const { status, body: { friends, ...body } } = await t.openPair(t.goa.of.Aman);
    expect(status).toBe(201);
    expect(body.group).toMatchObject({ name: 'Om & Aman', currency: 'INR', pair: true, simplifyDebts: false, approveJoins: false });
    expect(body.members.map((m) => [m.displayName, m.status])).toEqual([['Om', 'joined'], ['Aman', 'ghost']]);
    // It's what a sync has of it, byte for byte.
    const synced = (await t.sync(t.om)).groups.find((g) => g.group.id === body.group.id);
    expect(JSON.stringify(synced)).toBe(JSON.stringify(body));

    // The same friend, as who they are in either group, or in the pair.
    for (const id of [t.goa.of.Aman, t.flat.of.Aman, body.members[1].id]) {
      expect(await t.openPair(id)).toMatchObject({ status: 200, body: { group: { id: body.group.id } } });
    }
    // And it's them that the user has it with, which the answer says too, so it can be shown under them at once.
    expect(friends).toEqual({ people: [[t.goa.of.Aman, t.flat.of.Aman, body.members[1].id]], kept: [], hidden: [] });
    expect((await t.sync(t.om)).friends).toEqual(friends);
  });

  it('has the payout address somebody gave for a friend with no account', async () => {
    const t = await setup();
    await t.call('PUT', `/members/${t.goa.of.Aman}/payout-address`, t.om, { address: 'aman@example.com' });
    expect((await t.openPair(t.goa.of.Aman)).body.members[1]).toMatchObject({ displayName: 'Aman', status: 'ghost', lightningAddress: 'aman@example.com' });
  });

  it('but not one that somebody who has joined gave as theirs, which is for them to give', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.call('PUT', `/members/${t.goa.of.Aman}/payout-address`, aman, { address: 'aman@example.com' });
    const [, his] = (await t.openPair(t.goa.of.Aman)).body.members;
    expect(his).toMatchObject({ displayName: 'Aman', status: 'joined' });
    expect(his).not.toHaveProperty('lightningAddress');
  });

  it('keeps one for each currency', async () => {
    const t = await setup();
    const inr = (await t.openPair(t.goa.of.Aman)).body.group.id;
    const usd = await t.openPair(t.goa.of.Aman, t.om, 'USD');
    expect(usd).toMatchObject({ status: 201, body: { group: { currency: 'USD' } } });
    expect(usd.body.group.id).not.toBe(inr);
    expect((await t.openPair(t.goa.of.Aman)).body.group.id).toBe(inr);
    // One person, though Om hasn't said a word about who he is.
    expect((await t.sync(t.om)).friends).toMatchObject({ people: [], kept: [[t.goa.of.Aman, expect.any(String), expect.any(String)]] });
  });

  it('is there for a friend who has joined, at once, and is theirs to open too', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman K');
    await t.join(t.goa.id, 'Aman', aman);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    expect((await t.spend(group.id, group.memberIds[0], group.memberIds, 30000)).status).toBe(201);

    const seen = (await t.sync(aman)).groups.find((g) => g.group.id === group.id)!;
    expect(seen.expenses.map((e) => e.description)).toEqual(['Dinner']);
    expect(await t.debts(group.id, aman)).toMatchObject([{ fromMemberId: group.memberIds[1], amount: 15000 }]);
    // Aman opening one with Om finds it, rather than starting a second.
    expect(await t.openPair(t.goa.of.Om, aman)).toMatchObject({ status: 200, body: { group: { id: group.id } } });
  });

  it('lets in a friend who joins later when something is next added, and not before', async () => {
    const t = await setup();
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    // Someone who says they're Aman with the group's link isn't handed what Om had kept with Aman.
    expect((await t.sync(aman)).groups.map((g) => g.group.id)).toEqual([t.goa.id]);
    expect(await t.openPair(t.goa.of.Aman)).toMatchObject({ status: 200, body: { group: { id: group.id }, members: [{}, { status: 'joined', claimedByUserId: aman.user.id }] } });
    expect((await t.sync(aman)).groups.map((g) => g.group.id)).toContain(group.id);
  });

  it('goes on for the user when the friend is in it already, having tapped the user’s name on its link', async () => {
    const t = await setup();
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(group.id, 'Om', aman);
    // One account is one of the two, so he can't be let in as himself while he's on the other's name.
    const again = await t.openPair(t.goa.of.Aman);
    expect(again).toMatchObject({ status: 200, body: { group: { id: group.id } } });
    expect(again.body.members.map((m) => m.status)).toEqual(['joined', 'ghost']);
    // He puts that right himself, as anywhere.
    expect((await t.call('PUT', `/groups/${group.id}/me`, aman, { memberId: group.memberIds[1] })).status).toBe(200);
    expect((await t.openPair(t.goa.of.Aman)).body.members.map((m) => m.claimedByUserId)).toEqual([t.om.user.id, aman.user.id]);
  });

  it('lets them into everything the two share, so both see the same owed, but not what’s hidden', async () => {
    const t = await setup();
    const kept = (await t.openPair(t.goa.of.Aman)).body.group;
    const usd = (await t.openPair(t.goa.of.Aman, t.om, 'USD')).body.group;
    const btc = (await t.openPair(t.goa.of.Aman, t.om, 'BTC')).body.group;
    await t.call('PUT', `/groups/${btc.id}/hidden`, t.om, { hidden: true });
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    // He adds something first. He can't see what Om kept, so it starts another.
    const his = await t.openPair(t.goa.of.Om, aman);
    expect(his.status).toBe(201);

    // The next thing Om adds goes where they both see it, and lets him into the rest.
    expect(await t.openPair(t.goa.of.Aman)).toMatchObject({ status: 200, body: { group: { id: his.body.group.id } } });
    const his4 = [t.goa.id, his.body.group.id, kept.id, usd.id];
    expect((await t.sync(aman)).groups.map((g) => g.group.id).sort()).toEqual(his4.sort());
    expect((await t.sync(t.om)).friends!.hidden).toEqual([btc.id]);
  });

  it('is with the whole of a friend, whatever says that’s who they are', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    // Om has said he's in Flat too. His account says so of Trek, which he made.
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman]] });
    const trek = await t.group('Trek', ['Om'], 'INR', aman);
    await t.join(trek.id, 'Om', t.om, aman);
    const inr = await t.openPair(trek.of.Aman);
    const usd = await t.openPair(trek.of.Aman, t.om, 'USD');
    expect([inr.status, usd.status]).toEqual([201, 201]);
    const view = await t.sync(t.om);
    const friends = matchFriends(view.groups, t.om.user.id, view.friends!.people, view.friends!.kept);
    expect(friends.filter((members) => members.some((m) => m.displayName === 'Aman')).map((members) => members.length)).toEqual([5]);
  });

  it('is for the one who was tapped, not somebody else who joined a group as them too', async () => {
    const t = await setup();
    const [aman, eve] = [await t.signUp('Aman'), await t.signUp('Eve')];
    // Kept with Aman before he had the app.
    const his = (await t.openPair(t.goa.of.Aman)).body.group;
    await t.join(t.goa.id, 'Aman', aman);
    const trek = await t.group('Trek', ['Eve']);
    await t.join(trek.id, 'Eve', eve);
    // With Goa's link Eve is Aman there as well, as another device of his would be.
    await t.join(t.goa.id, 'Aman', eve);

    const hers = await t.openPair(trek.of.Eve);
    expect(hers).toMatchObject({ status: 201, body: { group: { name: 'Om & Eve' }, members: [{}, { claimedByUserId: eve.user.id }] } });
    expect(await t.pairsOf(aman)).toEqual([]);
    // His is still his, and hers doesn't stand in for it.
    expect(await t.openPair(t.goa.of.Aman)).toMatchObject({
      status: 200,
      body: { group: { id: his.id }, members: [{}, { displayName: 'Aman', claimedByUserId: aman.user.id }] },
    });
    expect((await t.openPair(t.goa.of.Aman, t.om, 'USD')).body.members[1]).toMatchObject({ displayName: 'Aman', claimedByUserId: aman.user.id });
    expect(await t.pairsOf(aman)).toEqual(['Om & Aman', 'Om & Aman']);
    expect(await t.pairsOf(eve)).toEqual(['Om & Eve']);
  });

  it('keeps the two of them apart, while she’s on his name and once that’s put right', async () => {
    for (const said of [false, true]) {
      const t = await setup();
      const [aman, eve] = [await t.signUp('Aman'), await t.signUp('Eve')];
      await t.join(t.goa.id, 'Aman', aman);
      const [trek, lunch] = [await t.group('Trek', ['Eve']), await t.group('Lunch', ['Eve'])];
      await t.join(trek.id, 'Eve', eve);
      // Whether or not Om has ever said who Eve is.
      if (said) await t.call('PUT', '/me/friends', t.om, { people: [[trek.of.Eve, lunch.of.Eve]] });
      await t.openPair(trek.of.Eve);
      /** Everyone each of them is to Om, by the first account on each. */
      const theyAre = async () => {
        const view = await t.sync(t.om);
        const friends = matchFriends(view.groups, t.om.user.id, view.friends!.people, view.friends!.kept);
        return [aman, eve].map((who) =>
          friends.filter((members) => members.some((m) => m.claimedByUserId === who.user.id)).map((members) => members.map((m) => m.displayName))
        );
      };
      await t.join(t.goa.id, 'Aman', eve);
      const his = (await t.openPair(t.goa.of.Aman)).body;
      expect(his.members[1].claimedByUserId).toBe(aman.user.id);
      expect(his.friends.people.flat()).not.toContain(his.members[1].id);
      expect(his.friends.kept.flat()).not.toContain(his.members[1].id);
      if (!said) expect(his.friends).toMatchObject({ people: [], kept: [] });
      // Meanwhile too: she's Aman in Goa, and to Om she's still herself.
      expect(await theyAre()).toEqual([[['Aman', 'Aman']], [Array(said ? 3 : 2).fill('Eve')]]);

      expect((await t.call('PUT', `/groups/${t.goa.id}/me`, eve, { displayName: 'Eve' })).status).toBe(200);
      expect(await theyAre()).toEqual([[['Aman', 'Aman']], [Array(said ? 4 : 3).fill('Eve')]]);
    }
  });

  it('lets in the one who’s that name in more of the groups, when somebody was on it first by mistake', async () => {
    const t = await setup();
    const [aman, eve] = [await t.signUp('Aman'), await t.signUp('Eve')];
    const kept = (await t.openPair(t.goa.of.Aman)).body.group;
    await t.join(t.goa.id, 'Aman', eve);
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    expect((await t.openPair(t.goa.of.Aman)).body).toMatchObject({ group: { id: kept.id }, members: [{}, { claimedByUserId: aman.user.id }] });
    expect((await t.openPair(t.goa.of.Aman, t.om, 'USD')).body.members[1].claimedByUserId).toBe(aman.user.id);
    expect(await t.pairsOf(eve)).toEqual([]);
  });

  it('never lets in whoever it takes for somebody else on that name, though they were on it first', async () => {
    const t = await setup();
    const [aman, browser, app] = [await t.signUp('Aman'), await t.signUp('Bob'), await t.signUp('Bob')];
    const [trek, paris] = [await t.group('Trek', ['Aman', 'Bob']), await t.group('Paris', ['Aman', 'Bob'])];
    // From before anyone had joined.
    const kept = (await t.openPair(paris.of.Bob)).body.group;
    await t.join(trek.id, 'Bob', browser);
    await t.join(trek.id, 'Bob', app);
    await t.join(trek.id, 'Aman', aman);
    // Aman taps Bob, and then Bob joins.
    await t.join(paris.id, 'Bob', aman);
    await t.join(paris.id, 'Bob', app);
    expect((await t.openPair(paris.of.Bob)).body).toMatchObject({ group: { id: kept.id }, members: [{}, { claimedByUserId: app.user.id }] });
    const usd = await t.openPair(paris.of.Bob, t.om, 'USD');
    expect(usd).toMatchObject({ status: 201, body: { members: [{}, { claimedByUserId: app.user.id }] } });
    expect(await t.openPair(paris.of.Bob, t.om, 'USD')).toMatchObject({ status: 200, body: { group: { id: usd.body.group.id } } });
    expect(await friendsNamed(t, 'Bob')).toEqual([['Om & Bob', 'Om & Bob', 'Paris', 'Trek'], ['Goa']]);
    expect(await t.pairsOf(aman)).toEqual([]);
  });

  it('lets in whoever joined as the one it was made from, before anyone else they’re said to be', async () => {
    const t = await setup();
    const [phone, laptop] = [await t.signUp('Aman'), await t.signUp('Aman')];
    const kept = (await t.openPair(t.goa.of.Aman)).body;
    const trek = await t.group('Trek', ['Aman']);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, kept.members[1].id, t.flat.of.Aman, trek.of.Aman]] });
    await t.join(t.goa.id, 'Aman', phone);
    // In more of the groups, which is what a new one goes by.
    await t.join(t.flat.id, 'Aman', laptop);
    await t.join(trek.id, 'Aman', laptop);
    expect((await t.openPair(t.goa.of.Aman, t.om, 'USD')).body.members[1].claimedByUserId).toBe(laptop.user.id);
    expect((await t.openPair(t.goa.of.Aman)).body).toMatchObject({ group: { id: kept.group.id }, members: [{}, { claimedByUserId: phone.user.id }] });
  });

  it('is with the one of the two that was tapped, when the user has told apart what one phone joined as', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman], [t.flat.of.Aman]] });
    const [first, second] = [(await t.openPair(t.goa.of.Aman)).body, await t.openPair(t.flat.of.Aman)];
    expect(second.status).toBe(201);
    expect((await t.sync(t.om)).friends!.people).toEqual([
      [t.goa.of.Aman, first.members[1].id],
      [t.flat.of.Aman, second.body.members[1].id],
    ]);
  });

  it('knows a friend who joined only that, by its link, for what’s next in another currency', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    await t.join(group.id, 'Aman', aman);
    const usd = await t.openPair(t.goa.of.Aman, t.om, 'USD');
    expect(usd).toMatchObject({ status: 201, body: { members: [{}, { claimedByUserId: aman.user.id }] } });
    // Tapped as any of who he is, it's the same two.
    expect((await t.openPair(usd.body.members[1].id)).body.group.id).toBe(group.id);
    expect(await t.pairsOf(aman)).toEqual(['Om & Aman', 'Om & Aman']);
  });

  it('never tells a friend what they’re called in a group they aren’t in', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    const nick = 'Aman who never pays';
    const [work, gym] = [await t.group('Work', [nick]), await t.group('Gym', [nick])];
    const kept = (await t.openPair(work.of[nick])).body;
    expect(kept.group.name).toBe(`Om & ${nick}`);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, work.of[nick], gym.of[nick], kept.members[1].id]] });
    await t.join(t.goa.id, 'Aman', aman);
    await t.openPair(work.of[nick]);
    await t.openPair(work.of[nick], t.om, 'USD');
    const pairs = (await t.sync(aman)).groups.filter((g) => g.group.pair);
    expect(pairs.map((g) => [g.group.name, g.members[1].displayName])).toEqual([['Om & Aman', 'Aman'], ['Om & Aman', 'Aman']]);
  });

  it('is only for the first to join as them: another device needs the link, as anywhere', async () => {
    const t = await setup();
    const [phone, other] = [await t.signUp('Aman'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', phone);
    // Anyone with Goa's link can do this, and nobody is told.
    await t.join(t.goa.id, 'Aman', other);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    expect((await t.sync(other)).groups.map((g) => g.group.id)).toEqual([t.goa.id]);
    await t.openPair(t.goa.of.Aman);
    expect((await t.sync(other)).groups.map((g) => g.group.id)).toEqual([t.goa.id]);

    expect((await t.join(group.id, 'Aman', other)).status).toBe(201);
    expect((await t.sync(other)).groups.map((g) => g.group.id)).toContain(group.id);
  });

  it('can be with someone who is in no group', async () => {
    const t = await setup();
    const made = await t.pairWith(' Ravi ');
    expect(made.group).toMatchObject({ name: 'Om & Ravi', pair: true });
    const ravi = made.members[1].id;
    // Dollars with the same Ravi, who is only in the first of these.
    const usd = await t.openPair(ravi, t.om, 'USD');
    expect(usd).toMatchObject({ status: 201, body: { group: { name: 'Om & Ravi' } } });
    expect((await t.sync(t.om)).friends).toMatchObject({ people: [], kept: [[ravi, usd.body.members[1].id]] });
    // He joins with its link.
    const him = await t.signUp('Ravi');
    expect((await t.join(made.group.id, 'Ravi', him)).status).toBe(201);
    expect((await t.openPair(ravi)).body.members[1].claimedByUserId).toBe(him.user.id);
  });

  it('keeps that it’s somebody else than the friend of that name, when that’s what the user said', async () => {
    const t = await setup();
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman]] });
    const other = (await t.pairWith('aman ', t.om, { someoneElse: true })).members[1].id;
    const bob = (await t.pairWith('Bob', t.om, { someoneElse: true })).members[1].id;
    // Each is kept as one person, so the app has nothing to ask, and what's next with either is with that one.
    expect((await t.sync(t.om)).friends!.people).toEqual([[t.goa.of.Aman, t.flat.of.Aman], [other], [t.goa.of.Bob], [bob]]);
    expect((await t.openPair(other)).status).toBe(200);
    expect((await t.openPair(t.goa.of.Aman)).status).toBe(201);
    // The name alone says nothing. It can be a second try, after an answer that was lost.
    const said = (await t.sync(t.om)).friends;
    await t.pairWith('Priya');
    await t.pairWith('Ravi', t.om, { someoneElse: true });
    expect((await t.sync(t.om)).friends).toEqual(said);
  });

  it('says nothing by that of whether two others by the name are one person', async () => {
    const t = await setup();
    const other = (await t.pairWith('Aman', t.om, { someoneElse: true })).members[1].id;
    expect((await t.sync(t.om)).friends!.people).toEqual([[other]]);
    // So he's still put together by his phone once he joins both.
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    const view = await t.sync(t.om);
    const friends = matchFriends(view.groups, t.om.user.id, view.friends!.people, view.friends!.kept).map((members) => members.map((m) => m.id));
    expect(friends).toContainEqual(expect.arrayContaining([t.goa.of.Aman, t.flat.of.Aman]));
    expect(friends).toContainEqual([other]);
  });

  it('is a retry’s to repeat, not to do twice', async () => {
    const t = await setup();
    const body = { name: 'Ravi', currency: 'INR' };
    const [a, b] = [await t.call('POST', '/pairs', t.om, body, 'k-1'), await t.call('POST', '/pairs', t.om, body, 'k-1')];
    expect(b).toEqual(a);
    expect((await t.sync(t.om)).groups.filter((g) => g.group.pair)).toHaveLength(1);
  });

  it('is not for the user, or someone they share no group with', async () => {
    const t = await setup();
    expect(await t.openPair(t.goa.of.Om)).toMatchObject({ status: 404 });
    const eve = await t.signUp('Eve');
    expect(await t.openPair(t.goa.of.Aman, eve)).toMatchObject({ status: 404 });
    expect(await t.call('POST', '/pairs', t.om, { currency: 'INR' })).toMatchObject({ status: 400 });
  });

  it('stays two people’s: nobody is added, taken out, or joins as someone new', async () => {
    const t = await setup();
    const { group, members } = (await t.openPair(t.goa.of.Aman)).body;
    expect((await t.call('POST', `/groups/${group.id}/members`, t.om, { displayName: 'Eve' })).status).toBe(400);
    expect((await t.call('DELETE', `/groups/${group.id}/members/${members[1].id}`, t.om)).status).toBe(400);
    expect((await t.call('PUT', `/groups/${group.id}`, t.om, { approveJoins: true })).status).toBe(400);
    expect((await t.call('PUT', '/me/default-group', t.om, { groupId: group.id })).status).toBe(400);

    const { token } = (await t.call<GroupLink>('POST', `/groups/${group.id}/link`, t.om)).body;
    expect((await t.call<JoinView>('GET', `/join/${token}`)).body).toMatchObject({ pair: true });
    expect((await t.call<GroupGuestView>('GET', `/g/${token}`)).body).toMatchObject({ pair: true, groupName: 'Om & Aman' });
    const eve = await t.signUp('Eve');
    expect(await t.call('POST', '/join', eve, { token, displayName: 'Eve' })).toMatchObject({ status: 409 });
    expect(await t.call('POST', '/join-requests', eve, { token, displayName: 'Eve' })).toMatchObject({ status: 409 });
    expect((await t.sync(t.om)).groups.find((g) => g.group.id === group.id)!.members).toHaveLength(2);
  });

  it('can’t be left, only hidden: the other would have two friends of one name', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    for (const who of [t.om, aman]) {
      const left = await t.call('POST', `/groups/${group.id}/leave`, who);
      expect(left).toMatchObject({ status: 400, body: { message: 'This is just between the two of you, so it can’t be left. The latest Sattle can hide it.' } });
    }
    expect((await t.sync(aman)).groups.some((g) => g.group.id === group.id)).toBe(true);
  });

  it('can be left by one of several devices, so whoever took a name there with its link can get out', async () => {
    const t = await setup();
    const eve = await t.signUp('Eve');
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    await t.spend(group.id, group.memberIds[0], group.memberIds, 20000);
    // Om sent her the wrong link, or she tapped the wrong name.
    await t.join(group.id, 'Om', eve);
    expect((await t.call('POST', `/groups/${group.id}/leave`, eve)).status).toBe(200);
    expect(await t.pairsOf(eve)).toEqual([]);
    expect((await t.sync(t.om)).groups.find((g) => g.group.id === group.id)!.members[0]).toEqual(
      expect.objectContaining({ displayName: 'Om', claimedByUserId: t.om.user.id })
    );
    // Then Om is the only one on it again.
    expect((await t.call('POST', `/groups/${group.id}/leave`, t.om)).status).toBe(400);
    expect((await t.debts(group.id)).map((d) => d.amount)).toEqual([10000]);
  });

  it('says nothing about being a pair where a group is one', async () => {
    const t = await setup();
    expect((await t.sync(t.om)).groups.every((g) => !('pair' in g.group))).toBe(true);
    const { token } = (await t.call<GroupLink>('POST', `/groups/${t.goa.id}/link`, t.om)).body;
    expect((await t.call<JoinView>('GET', `/join/${token}`)).body).not.toHaveProperty('pair');
  });

  it('names only the two of them on a pay link', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    await t.spend(group.id, group.memberIds[1], group.memberIds, 20000, aman);
    const { token } = (await t.call<GroupLink>('POST', `/groups/${group.id}/link`, t.om)).body;
    const [debt] = (await t.call<GroupGuestView>('GET', `/g/${token}`)).body.debts;
    const link = await t.call<PayLink>('POST', `/g/${token}/debts/${debt.ref}/pay-link`);
    expect(link.status).toBe(201);
    expect((await t.call<GuestView>('GET', `/s/${link.body.token}`)).body).toMatchObject({ payerName: 'Om', payeeName: 'Aman', reason: '' });
  });

  it('is an ordinary group again when a server from before it, put back for a while, let somebody else in', async () => {
    const t = await setup();
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const eve = await t.signUp('Eve');
    createRepo(t.db).appendMember({ id: 'm-eve', groupId: group.id, displayName: 'Eve', status: 'joined', claimedByUserId: eve.user.id });
    expect((await t.sync(eve)).groups[0]!.group).not.toHaveProperty('pair');
    // What's next between Om and Aman alone isn't for Eve to see.
    const next = await t.openPair(t.goa.of.Aman);
    expect(next.status).toBe(201);
    expect(next.body.group.id).not.toBe(group.id);
    expect((await t.call('POST', `/groups/${group.id}/leave`, eve)).status).toBe(200);
  });

  it('goes with an account that nobody else is in it with, and otherwise stays the other’s', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    const shared = (await t.openPair(t.goa.of.Aman)).body.group;
    const alone = (await t.pairWith('Ravi')).group;
    await t.call('PUT', `/groups/${alone.id}/hidden`, t.om, { hidden: true });
    expect((await t.call('DELETE', '/me', t.om)).status).toBe(200);
    const left = (await t.sync(aman)).groups.find((g) => g.group.id === shared.id)!;
    expect(left.members.map((m) => m.status)).toEqual(['ghost', 'joined']);
    expect(t.db.prepare('SELECT id FROM expense_groups WHERE id = ?').get(alone.id)).toBeUndefined();
    expect(t.count('hidden_pairs')).toBe(0);
  });
});

describe('PUT /groups/:id/hidden', () => {
  it('puts a pair out of one person’s sight, until they show it or add to it', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const hide = (hidden: boolean, id = group.id) => t.call<FriendPrefs>('PUT', `/groups/${id}/hidden`, t.om, { hidden });

    expect((await hide(true)).body.hidden).toEqual([group.id]);
    expect((await hide(true)).body.hidden).toEqual([group.id]);
    expect((await t.sync(aman)).friends!.hidden).toEqual([]);
    // It is still sent, so an app that has it open, or something on its way to it, isn't left with nothing.
    expect((await t.sync(t.om)).groups.some((g) => g.group.id === group.id)).toBe(true);
    expect((await hide(false)).body.hidden).toEqual([]);

    await hide(true);
    await t.openPair(t.goa.of.Aman);
    expect((await t.sync(t.om)).friends!.hidden).toEqual([]);
  });

  it('is only for what’s between two', async () => {
    const t = await setup();
    expect((await t.call('PUT', `/groups/${t.goa.id}/hidden`, t.om, { hidden: true })).status).toBe(400);
    const eve = await t.signUp('Eve');
    expect((await t.call('PUT', `/groups/${(await t.openPair(t.goa.of.Aman)).body.group.id}/hidden`, eve, { hidden: true })).status).toBe(404);
  });
});

describe('POST /settlements/together', () => {
  /** Aman has joined Goa and Flat. In Goa he owes Om ₹200, in Flat Om owes him ₹50, and in the pair he owes ₹30. */
  async function owing() {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', aman);
    const { group: pair } = (await t.openPair(t.goa.of.Aman)).body;
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Aman], 20000);
    await t.spend(t.flat.id, t.flat.of.Aman, [t.flat.of.Om], 5000, aman);
    await t.spend(pair.id, pair.memberIds[0], [pair.memberIds[1]], 3000);
    const all = async () => (await Promise.all([t.goa.id, t.flat.id, pair.id].map((id) => t.debts(id)))).flat();
    const body = (ds: Debt[]) => ({ debts: ds.map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount })) });
    const settle = (json: unknown, as = t.om) => t.call<Settlement[] & Failure>('POST', '/settlements/together', as, json);
    return { ...t, aman, pair, all, body, settle };
  }

  it('settles every debt between two people, whichever way each goes, and one undo takes it all back', async () => {
    const t = await owing();
    const before = await t.all();
    expect(before.map((d) => d.amount)).toEqual([20000, 5000, 3000]);
    const done = await t.settle(t.body(before));
    expect(done.status).toBe(201);
    expect(await t.all()).toEqual([]);
    expect(done.body.map((s) => [s.groupId, s.amount, s.rail, s.status])).toEqual([
      [t.goa.id, 20000, 'manual', 'manually_confirmed'],
      [t.flat.id, 5000, 'manual', 'manually_confirmed'],
      [t.pair.id, 3000, 'manual', 'manually_confirmed'],
    ]);
    const batch = new Set(done.body.map((s) => s.batchId));
    expect(batch.size).toBe(1);
    expect([...batch][0]).toBeTruthy();
    expect(done.body.map((s) => s.batchOf)).toEqual([3, 3, 3]);

    // Aman says it never arrived. Undoing the one he was looking at undoes them all, under his own name in each.
    const undone = await t.call<Settlement>('POST', `/settlements/${done.body[1].id}/undo`, t.aman);
    expect(undone).toMatchObject({ status: 200, body: { id: done.body[1].id, status: 'undone' } });
    expect(await t.all()).toEqual(before);
    const flat = (await t.sync(t.om)).groups.find((g) => g.group.id === t.flat.id)!;
    expect(flat.settlements[0].undone?.byMemberId).toBe(t.flat.of.Aman);
    // Again is the same undoing, not another.
    expect((await t.call('POST', `/settlements/${done.body[0].id}/undo`, t.om)).status).toBe(200);
    expect(await t.all()).toEqual(before);
  });

  it('keeps how it was paid by UPI on what the payer owed, and marks the rest', async () => {
    const t = await owing();
    await t.call('PUT', '/me/upi', t.om, { upiId: 'om@okaxis' });
    // Aman pays the ₹180 that comes to.
    const done = await t.settle({ ...t.body(await t.all()), upi: { byPayer: true, reference: '412345678901', paidWith: 'CRED' } }, t.aman);
    expect(done.status).toBe(201);
    expect(done.body.map((s) => [s.rail, s.upi?.reference, s.recordedByMemberId])).toEqual([
      ['upi', '412345678901', t.goa.of.Aman],
      ['manual', undefined, t.flat.of.Aman],
      ['upi', '412345678901', t.pair.memberIds[1]],
    ]);
  });

  it('says why a UPI payment can’t be what happened', async () => {
    const t = await owing();
    const debts = t.body(await t.all());
    // Om is owed overall, so he can't have paid.
    expect(await t.settle({ ...debts, upi: { byPayer: true } })).toMatchObject({ status: 400 });
    // Om has given no UPI ID for Aman to have paid.
    expect(await t.settle({ ...debts, upi: { byPayer: true } }, t.aman)).toMatchObject({ status: 409, body: { code: 'member_cannot_receive' } });
    expect(await t.settle({ ...debts, upi: { byPayer: true, reference: 'nope' } }, t.aman)).toMatchObject({ status: 400 });
    expect(await t.all()).toHaveLength(3);
  });

  it('can’t have been UPI that paid dollars', async () => {
    const t = await owing();
    await t.call('PUT', '/me/upi', t.aman, { upiId: 'aman@okaxis' });
    const cities = [await t.group('NYC', ['Aman'], 'USD'), await t.group('LA', ['Aman'], 'USD')];
    for (const city of cities) {
      await t.join(city.id, 'Aman', t.aman);
      await t.spend(city.id, city.of.Aman, [city.of.Om], 5000, t.aman);
    }
    const owed = async () => (await Promise.all(cities.map((city) => t.debts(city.id)))).flat();
    expect(await t.settle({ ...t.body(await owed()), upi: { byPayer: true } })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await owed()).toHaveLength(2);
    // Marked, they're settled as rupees are.
    expect((await t.settle(t.body(await owed()))).status).toBe(201);
    expect(await owed()).toEqual([]);
  });

  describe('a UPI payment that went through while what’s owed changed', () => {
    /** Aman, who owes ₹180 in all, has opened the sheet and gone to pay it. `pay` is him coming back. */
    async function paying() {
      const t = await owing();
      await t.call('PUT', '/me/upi', t.om, { upiId: 'om@okaxis' });
      const before = await t.all();
      const pay = () => t.settle({ ...t.body(before), upi: { byPayer: true, reference: '412345678901' }, seen: [] }, t.aman);
      const [goa, flat, pair] = before;
      return { ...t, before, pay, goaDebt: goa!, flatDebt: flat!, pairDebt: pair! };
    }

    it('is kept whole when an expense has gone, and what’s over is owed back', async () => {
      const t = await paying();
      const [villa] = (await t.sync(t.om)).groups.find((g) => g.group.id === t.goa.id)!.expenses;
      expect((await t.call('DELETE', `/groups/${t.goa.id}/expenses/${villa!.id}`, t.om)).status).toBe(200);
      const done = await t.pay();
      expect(done.status).toBe(201);
      expect(done.body.map((s) => [s.rail, s.amount, s.batchOf])).toEqual([['upi', 20000, 3], ['manual', 5000, 3], ['upi', 3000, 3]]);
      // ₹200 for a villa nobody owes for any more.
      expect(await t.all()).toMatchObject([{ groupId: t.goa.id, fromMemberId: t.goa.of.Om, toMemberId: t.goa.of.Aman, amount: 20000 }]);
    });

    it('isn’t counted twice when whoever was paid has marked it settled', async () => {
      const t = await paying();
      const marked = await t.settle(t.body(t.before));
      expect(marked.status).toBe(201);
      const done = await t.pay();
      expect(done.status).toBe(201);
      expect(done.body.map((s) => s.id)).toEqual(marked.body.map((s) => s.id));
      expect(await t.all()).toEqual([]);
    });

    it('settles the rest when only one of them was marked, or part of it', async () => {
      const t = await paying();
      const mark = async (d: Debt, amount: number) =>
        expect((await t.call('POST', `/groups/${d.groupId}/settlements/manual`, t.om, { ...t.body([d]).debts[0], amount })).status).toBe(201);
      await mark(t.goaDebt, t.goaDebt.amount);
      await mark(t.pairDebt, 1000);
      const done = await t.pay();
      expect(done.body.map((s) => [s.rail, s.amount, s.batchOf])).toEqual([['manual', 20000, undefined], ['manual', 5000, 2], ['upi', 2000, 2]]);
      expect(await t.all()).toEqual([]);
    });

    it('said twice, from two devices, is one payment', async () => {
      const t = await paying();
      const first = await t.pay();
      const again = await t.pay();
      expect(again.body.map((s) => s.id)).toEqual(first.body.map((s) => s.id));
      expect(await t.all()).toEqual([]);
    });

    it('is kept though a Lightning invoice for one of them is out, which is a payment of its own if it’s paid', async () => {
      const t = await paying();
      const now = new Date().toISOString();
      t.db
        .prepare(
          `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
           VALUES ('s-open', ?, ?, ?, 20000, 'INR', 'invoice', 'created', ?, ?)`
        )
        .run(t.goa.id, t.goaDebt.fromMemberId, t.goaDebt.toMemberId, now, now);
      const done = await t.pay();
      expect(done.status).toBe(201);
      expect(done.body.map((s) => [s.rail, s.amount, s.batchOf])).toEqual([['upi', 20000, 3], ['manual', 5000, 3], ['upi', 3000, 3]]);
      expect(await t.all()).toEqual([]);
      t.db.prepare(`UPDATE settlements SET status = 'confirmed' WHERE id = 's-open'`).run();
      expect(await t.all()).toMatchObject([{ groupId: t.goa.id, fromMemberId: t.goa.of.Om, toMemberId: t.goa.of.Aman, amount: 20000 }]);
    });

    it('doesn’t take what the friend paid by UPI meanwhile for part of it', async () => {
      const t = await paying();
      await t.call('PUT', '/me/upi', t.aman, { upiId: 'aman@okaxis' });
      // Om pays the ₹50 he owes in Flat, which Aman had taken off what he was paying.
      const { groupId, ...debt } = t.body([t.flatDebt]).debts[0]!;
      const oms = await t.call<Settlement>('POST', `/groups/${groupId}/upi-payments`, t.om, { ...debt, byPayer: true, seen: [] });
      expect(oms).toMatchObject({ status: 201, body: { rail: 'upi', amount: 5000 } });
      const done = await t.pay();
      expect(done.status).toBe(201);
      expect(done.body.map((s) => [s.rail, s.amount, s.batchOf])).toEqual([['upi', 20000, 3], ['manual', 5000, 3], ['upi', 3000, 3]]);
      expect(done.body.map((s) => s.id)).not.toContain(oms.body.id);
      // So he has had ₹50 off that Om went on to pay him.
      expect(await t.all()).toMatchObject([{ groupId: t.flat.id, fromMemberId: t.flat.of.Aman, toMemberId: t.flat.of.Om, amount: 5000 }]);
    });

    /** Aman is paying, and with something new in Flat it's Om who owes, ₹220 in all. He pays that by UPI, for everything there is. */
    async function bothPaying() {
      const t = await paying();
      await t.call('PUT', '/me/upi', t.aman, { upiId: 'aman@okaxis' });
      await t.spend(t.flat.id, t.flat.of.Aman, [t.flat.of.Om], 40000, t.aman);
      const oms = await t.settle({ ...t.body(await t.all()), upi: { byPayer: true }, seen: [] });
      expect(oms.body.map((s) => [s.rail, s.amount])).toEqual([['manual', 20000], ['upi', 45000], ['manual', 3000]]);
      expect(await t.all()).toEqual([]);
      return t;
    }

    it('nor what was taken off a payment of theirs for everything', async () => {
      const t = await bothPaying();
      const done = await t.pay();
      expect(done.status).toBe(201);
      expect(done.body.map((s) => [s.rail, s.amount])).toEqual([['upi', 20000], ['manual', 5000], ['upi', 3000]]);
      // They were square, and Aman’s ₹180 came on top: Om owes him that.
      expect((await t.all()).map((d) => [d.groupId, d.fromMemberId, d.amount])).toEqual([
        [t.goa.id, t.goa.of.Om, 20000],
        [t.flat.id, t.flat.of.Aman, 5000],
        [t.pair.id, t.pair.memberIds[0], 3000],
      ]);
      // Said again from another device, it's still the one payment.
      expect((await t.pay()).body.map((s) => s.id)).toEqual(done.body.map((s) => s.id));
    });

    it('nor when it paid one debt alone', async () => {
      const t = await bothPaying();
      const { groupId, ...debt } = t.body([t.goaDebt]).debts[0]!;
      const pay = () => t.call<Settlement>('POST', `/groups/${groupId}/upi-payments`, t.aman, { ...debt, byPayer: true, seen: [] });
      const done = await pay();
      expect(done).toMatchObject({ status: 201, body: { rail: 'upi', amount: 20000 } });
      expect(await t.all()).toMatchObject([{ groupId: t.goa.id, fromMemberId: t.goa.of.Om, toMemberId: t.goa.of.Aman, amount: 20000 }]);
      expect(await pay()).toMatchObject({ status: 200, body: { id: done.body.id } });
    });

    /** Om owes Aman in Goa and in Flat, and has gone to pay him both. `pay` is him coming back, `payOne` the same for Goa alone. */
    async function payingAman() {
      const t = await setup();
      const aman = await t.signUp('Aman');
      await t.call('PUT', '/me/upi', aman, { upiId: 'aman@okaxis' });
      for (const g of [t.goa, t.flat]) {
        await t.join(g.id, 'Aman', aman);
        await t.spend(g.id, g.of.Aman, [g.of.Om], 10000, aman);
      }
      const owed = async () => [...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))];
      const debts = (await owed()).map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount }));
      const pay = (more: object = { seen: [] }) =>
        t.call<Settlement[] & Failure>('POST', '/settlements/together', t.om, { debts, upi: { byPayer: true }, ...more });
      const { groupId, ...goaDebt } = debts[0]!;
      const payOne = (more: object = { seen: [] }) =>
        t.call<Settlement & Failure>('POST', `/groups/${groupId}/upi-payments`, t.om, { ...goaDebt, byPayer: true, ...more });
      const beSomeoneElse = async (group: string, who: object) =>
        expect((await t.call('PUT', `/groups/${group}/me`, aman, who)).status).toBe(200);
      return { ...t, aman, owed, pay, payOne, beSomeoneElse };
    }

    it('is kept though the friend has said one of the names was never theirs', async () => {
      const t = await payingAman();
      await t.beSomeoneElse(t.goa.id, { memberId: t.goa.of.Bob });
      // Before anything is paid, those are two people to settle with.
      expect(await t.pay({})).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
      const done = await t.pay();
      expect(done.status).toBe(201);
      expect(done.body.map((s) => [s.groupId, s.rail, s.amount])).toEqual([[t.goa.id, 'upi', 10000], [t.flat.id, 'upi', 10000]]);
      expect(await t.owed()).toEqual([]);
    });

    it('and though neither was, which leaves nobody there with a UPI ID', async () => {
      const t = await payingAman();
      await t.beSomeoneElse(t.goa.id, { memberId: t.goa.of.Bob });
      await t.beSomeoneElse(t.flat.id, { displayName: 'Ravi' });
      const done = await t.pay();
      expect(done.status).toBe(201);
      expect(done.body.map((s) => s.rail)).toEqual(['upi', 'upi']);
      expect(await t.owed()).toEqual([]);
    });

    it('and though the payer has told the two names apart on another device', async () => {
      const t = await payingAman();
      // Two people on those names, for the payer to have thought were one.
      await t.beSomeoneElse(t.flat.id, { displayName: 'Ravi' });
      expect((await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman], [t.flat.of.Aman]] })).status).toBe(200);
      expect((await t.pay({})).status).toBe(400);
      expect((await t.pay()).status).toBe(201);
      expect(await t.owed()).toEqual([]);
    });

    it('and one debt’s is too, with the name left or the UPI ID gone', async () => {
      const left = await payingAman();
      await left.beSomeoneElse(left.goa.id, { memberId: left.goa.of.Bob });
      expect(await left.payOne({})).toMatchObject({ status: 409, body: { code: 'member_cannot_receive' } });
      expect(await left.payOne()).toMatchObject({ status: 201, body: { rail: 'upi', amount: 10000 } });
      expect(await left.debts(left.goa.id)).toEqual([]);

      const gone = await payingAman();
      expect((await gone.call('DELETE', '/me/upi', gone.aman)).status).toBe(200);
      expect(await gone.payOne({})).toMatchObject({ status: 409, body: { code: 'member_cannot_receive' } });
      expect(await gone.pay({})).toMatchObject({ status: 409, body: { code: 'member_cannot_receive' } });
      expect((await gone.pay()).status).toBe(201);
      expect(await gone.owed()).toEqual([]);
    });

    it('is kept where it can be when one of the groups has gone', async () => {
      const t = await setup();
      const aman = await t.signUp('Aman');
      await t.call('PUT', '/me/upi', aman, { upiId: 'aman@okaxis' });
      const work = await t.group('Work', ['Om'], 'INR', aman);
      await t.join(t.goa.id, 'Aman', aman);
      await t.join(work.id, 'Om', t.om, aman);
      await t.spend(t.goa.id, t.goa.of.Aman, [t.goa.of.Aman, t.goa.of.Om], 90_000, aman);
      await t.spend(work.id, work.of.Aman, [work.of.Aman, work.of.Om], 60_000, aman);
      const inGoa = { groupId: t.goa.id, fromMemberId: t.goa.of.Om, toMemberId: t.goa.of.Aman, amount: 45_000 };
      const inWork = { groupId: work.id, fromMemberId: work.of.Om, toMemberId: work.of.Aman, amount: 30_000 };
      const { groupId, ...debt } = inWork;
      expect((await t.call('POST', `/groups/${groupId}/settlements/manual`, aman, debt)).status).toBe(201);
      expect((await t.call('DELETE', `/groups/${work.id}`, aman)).status).toBe(200);
      const upi = { byPayer: true };
      const done = await t.call<Settlement[]>('POST', '/settlements/together', t.om, { debts: [inGoa, inWork], upi, seen: [] });
      expect(done).toMatchObject({ status: 201, body: [{ groupId: t.goa.id, rail: 'upi', amount: 45_000 }] });
      expect(done.body[0]).not.toHaveProperty('batchId');
      expect(await t.debts(t.goa.id)).toEqual([]);
      expect(await t.call('POST', '/settlements/together', t.om, { debts: [inWork], upi, seen: [] })).toMatchObject({ status: 409 });
    });

    it('is still nobody else’s to say, and marking has no such pass', async () => {
      const t = await paying();
      const eve = await t.signUp('Eve');
      const all = { ...t.body(t.before), seen: [] };
      expect((await t.settle({ ...all, upi: { byPayer: true } }, eve)).status).toBe(409);
      // Om is owed, so he paid nothing.
      expect((await t.settle({ ...all, upi: { byPayer: true } })).status).toBe(400);
      const more = t.body([{ ...t.goaDebt, amount: t.goaDebt.amount + 1 }, t.flatDebt]);
      expect((await t.settle({ ...more, seen: [] })).status).toBe(409);
      expect(await t.all()).toEqual(t.before);
    });
  });

  it('settles all of them or none', async () => {
    const t = await owing();
    const [goa, flat, pair] = await t.all();
    expect(await t.settle(t.body([goa, { ...flat, amount: flat.amount + 1 }, pair]))).toMatchObject({ status: 409, body: { code: 'conflict' } });
    // Someone settled one of them a moment ago.
    await t.call('POST', `/groups/${t.flat.id}/settlements/manual`, t.om, t.body([flat]).debts[0]);
    // Of one debt it's said that nothing is owed any more. Here the rest still is.
    const changed = { status: 409, body: { message: 'What you owe each other has changed. Close this and try again.' } };
    expect(await t.settle(t.body([goa, flat, pair]))).toMatchObject(changed);
    expect((await t.all()).map((d) => d.amount)).toEqual([20000, 3000]);
    expect(await t.settle(t.body([flat]))).toMatchObject({ status: 409, body: { message: 'Nothing is owed here any more.' } });
  });

  it('says that what’s owed has changed when one of the groups has gone, not that “that group” has', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    const work = await t.group('Work', ['Om'], 'INR', aman);
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(work.id, 'Om', t.om, aman);
    await t.spend(t.goa.id, t.goa.of.Aman, [t.goa.of.Aman, t.goa.of.Om], 90_000, aman);
    await t.spend(work.id, work.of.Aman, [work.of.Aman, work.of.Om], 60_000, aman);
    const owed = [
      { groupId: t.goa.id, fromMemberId: t.goa.of.Om, toMemberId: t.goa.of.Aman, amount: 45_000 },
      { groupId: work.id, fromMemberId: work.of.Om, toMemberId: work.of.Aman, amount: 30_000 },
    ];
    const { groupId, ...debt } = owed[1]!;
    expect((await t.call('POST', `/groups/${groupId}/settlements/manual`, aman, debt)).status).toBe(201);
    expect((await t.call('DELETE', `/groups/${work.id}`, aman)).status).toBe(200);
    expect(await t.call('POST', '/settlements/together', t.om, { debts: owed })).toMatchObject({
      status: 409,
      body: { message: 'What you owe each other has changed. Close this and try again.' },
    });
    // On its own, it's that group that has gone.
    expect(await t.call('POST', '/settlements/together', t.om, { debts: [owed[1]] })).toMatchObject({ status: 404 });
  });

  it('is for one friend, in one currency, once in each group', async () => {
    const t = await owing();
    const [goa, flat] = await t.all();
    expect(await t.settle(t.body([goa, goa]))).toMatchObject({ status: 400 });

    await t.spend(t.office.id, t.office.of.Om, [t.office.of.Priya], 1000);
    expect(await t.settle(t.body([goa, ...(await t.debts(t.office.id))]))).toMatchObject({ status: 400 });

    const nyc = await t.group('NYC', ['Aman'], 'USD');
    await t.join(nyc.id, 'Aman', t.aman);
    await t.spend(nyc.id, nyc.of.Om, [nyc.of.Aman], 1000);
    expect(await t.settle(t.body([goa, ...(await t.debts(nyc.id))]))).toMatchObject({ status: 400 });

    // Between two other people, in a group the caller is in.
    await t.spend(t.goa.id, t.goa.of.Aman, [t.goa.of.Bob], 700, t.aman);
    const others = (await t.debts(t.goa.id)).find((d) => d.fromMemberId === t.goa.of.Bob)!;
    expect(await t.settle(t.body([others, flat]))).toMatchObject({ status: 400 });
    // And in one they aren't.
    expect(await t.settle(t.body([goa]), await t.signUp('Eve'))).toMatchObject({ status: 404 });
  });

  it('waits for a Lightning payment that is under way', async () => {
    const t = await owing();
    const [goa, flat] = await t.all();
    const now = new Date().toISOString();
    t.db
      .prepare(
        `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
         VALUES ('s-open', ?, ?, ?, 100, 'INR', 'invoice', 'created', ?, ?)`
      )
      .run(t.goa.id, goa.fromMemberId, goa.toMemberId, now, now);
    expect(await t.settle(t.body([goa, flat]))).toMatchObject({ status: 409 });
    expect((await t.debts(t.flat.id)).length).toBe(1);
  });

  it('is an ordinary settlement when there was only one', async () => {
    const t = await owing();
    const done = await t.settle(t.body([(await t.all())[0]]));
    expect(done.body).toHaveLength(1);
    expect(done.body[0]).not.toHaveProperty('batchId');
  });

  it('takes it all back for a friend who is only a name in one of the groups', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman]] });
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Aman], 50000);
    await t.spend(t.flat.id, t.flat.of.Aman, [t.flat.of.Om], 30000);
    const owed = [...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))];
    const debts = owed.map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount }));
    const done = await t.call<Settlement[]>('POST', '/settlements/together', t.om, { debts });

    // Aman says it never came. It was one payment of ₹200, so half of it can't stand.
    expect((await t.call('POST', `/settlements/${done.body[0].id}/undo`, aman)).status).toBe(200);
    expect([...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))]).toEqual(owed);
    const flat = (await t.sync(t.om)).groups.find((g) => g.group.id === t.flat.id)!;
    expect(flat.settlements[0].undone?.byMemberId).toBe(t.flat.of.Aman);
  });

  it('takes it all back though somebody else had been on that name before', async () => {
    const t = await setup();
    const [wasim, aman] = [await t.signUp('Wasim'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.flat.id, 'Aman', wasim);
    expect((await t.call('PUT', `/groups/${t.flat.id}/me`, wasim, { displayName: 'Wasim' })).status).toBe(200);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman]] });
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Aman], 50000);
    await t.spend(t.flat.id, t.flat.of.Aman, [t.flat.of.Om], 30000);
    const owed = [...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))];
    const debts = owed.map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount }));
    const done = await t.call<Settlement[]>('POST', '/settlements/together', t.om, { debts });
    await moment();
    // And since, by somebody who was let in, and left.
    await t.call('PUT', `/groups/${t.flat.id}`, t.om, { approveJoins: true });
    const eve = await t.signUp('Eve');
    const { token } = (await t.call<GroupLink>('POST', `/groups/${t.flat.id}/link`, t.om)).body;
    const { ref } = (await t.call<JoinView>('GET', `/join/${token}`)).body.members.find((m) => m.name === 'Aman')!;
    const asked = await t.call<JoinRequest>('POST', '/join-requests', eve, { token, ref });
    expect((await t.call('POST', `/join-requests/${asked.body.id}/approve`, t.om)).status).toBe(200);
    expect((await t.call('POST', `/groups/${t.flat.id}/leave`, eve)).status).toBe(200);

    expect((await t.call('POST', `/settlements/${done.body[0].id}/undo`, aman)).status).toBe(200);
    expect([...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))]).toEqual(owed);
  });

  it('takes it all back from either one’s other device, though that’s in fewer of the groups', async () => {
    const t = await owing();
    const [omsLaptop, amansLaptop] = [await t.signUp('Om'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Om', omsLaptop);
    await t.join(t.flat.id, 'Aman', amansLaptop);
    const before = await t.all();
    for (const [device, part, name] of [[omsLaptop, 0, 'Om'], [amansLaptop, 1, 'Aman']] as const) {
      const done = await t.settle(t.body(before));
      expect(await t.all()).toEqual([]);
      expect((await t.call('POST', `/settlements/${done.body[part].id}/undo`, device)).status).toBe(200);
      expect(await t.all()).toEqual(before);
      const pair = (await t.sync(t.om)).groups.find((g) => g.group.id === t.pair.id)!;
      const byWhom = pair.members.find((m) => m.id === pair.settlements.find((s) => s.id === done.body[2].id)!.undone!.byMemberId)!;
      expect(byWhom.displayName).toBe(name);
    }
  });

  it('and when only a group that wasn’t settled says the two devices are one person’s', async () => {
    const t = await setup();
    const [phone, laptop] = [await t.signUp('Aman'), await t.signUp('Aman')];
    const trek = await t.group('Trek', ['Aman']);
    await t.join(trek.id, 'Aman', phone);
    await t.join(trek.id, 'Aman', laptop);
    await t.join(t.goa.id, 'Aman', phone);
    await t.join(t.flat.id, 'Aman', laptop);
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Aman], 50000);
    await t.spend(t.flat.id, t.flat.of.Aman, [t.flat.of.Om], 30000);
    const owed = [...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))];
    const debts = owed.map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount }));
    const done = await t.call<Settlement[]>('POST', '/settlements/together', t.om, { debts });
    expect((await t.call('POST', `/settlements/${done.body[0].id}/undo`, phone)).status).toBe(200);
    expect([...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))]).toEqual(owed);
  });

  it('is only for the two of them to know it was one: anyone else could tell who’s counted as one person', async () => {
    const t = await owing();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Bob', bob);
    const [paid] = (await t.settle(t.body(await t.all()))).body;
    /** Where it says so, of everywhere a payment is shown to someone in the group. */
    const told = async (who: Someone) => {
      const answers = {
        sync: (await t.sync(who)).groups.find((g) => g.group.id === t.goa.id)!.settlements,
        list: (await t.call('GET', `/groups/${t.goa.id}/settlements`, who)).body,
        one: (await t.call('GET', `/settlements/${paid.id}`, who)).body,
        history: (await t.call('GET', `/groups/${t.goa.id}/history`, who)).body,
        events: await (await t.app.request(`/settlements/${paid.id}/events`, { headers: { authorization: `Bearer ${who.token}` } })).text(),
      };
      for (const answer of Object.values(answers)) expect(JSON.stringify(answer)).toContain(paid.id);
      return Object.entries(answers).filter(([, answer]) => JSON.stringify(answer).includes('batch')).map(([where]) => where);
    };
    expect(await told(bob)).toEqual([]);
    expect(await told(t.aman)).toEqual(['sync', 'list', 'one', 'history', 'events']);
    expect((await t.call('POST', `/settlements/${paid.id}/undo`, t.om)).body).toHaveProperty('batchId');
    // Undone already, which anyone there can ask for again.
    const again = await t.call('POST', `/settlements/${paid.id}/undo`, bob);
    expect(again).toMatchObject({ status: 200, body: { id: paid.id, status: 'undone' } });
    expect(again.body).not.toHaveProperty('batchId');
    expect(again.body).not.toHaveProperty('batchOf');
  });

  it('leaves alone what somebody else settled along with it, who had been on the name by mistake', async () => {
    const t = await setup();
    const [wasim, aman] = [await t.signUp('Wasim'), await t.signUp('Aman')];
    const trek = await t.group('Trek', ['Wasim', 'Aman']);
    // Wasim is Aman in Goa by mistake, so to him these are both his to settle with Om.
    await t.join(t.goa.id, 'Aman', wasim);
    await t.join(trek.id, 'Wasim', wasim);
    await t.join(trek.id, 'Aman', aman);
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Aman], 50000);
    await t.spend(trek.id, trek.of.Om, [trek.of.Wasim], 30000);
    const debts = [...(await t.debts(t.goa.id)), ...(await t.debts(trek.id))].map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount }));
    const done = await t.call<Settlement[]>('POST', '/settlements/together', wasim, { debts });
    expect(done.status).toBe(201);
    await t.call('PUT', `/groups/${t.goa.id}/me`, wasim, { displayName: 'Wasim' });
    await t.join(t.goa.id, 'Aman', aman);

    // Aman never paid that, and says so. What Wasim paid Om in Trek isn't his to undo, though he's in Trek too.
    expect((await t.call('POST', `/settlements/${done.body[0].id}/undo`, aman)).status).toBe(200);
    expect((await t.debts(t.goa.id)).map((d) => d.amount)).toEqual([50000]);
    expect(await t.debts(trek.id)).toEqual([]);
    // Nor for someone who isn't in Trek at all.
    expect((await t.sync(t.om)).groups.find((g) => g.group.id === trek.id)!.settlements[0].status).toBe('manually_confirmed');
  });

  it('undoes what it can when someone has left one of the groups since', async () => {
    const t = await owing();
    const done = await t.settle(t.body(await t.all()));
    await moment();
    expect((await t.call('POST', `/groups/${t.flat.id}/leave`, t.aman)).status).toBe(200);
    expect((await t.call('POST', `/settlements/${done.body[0].id}/undo`, t.aman)).status).toBe(200);
    // Not in Flat, where he can neither owe nor be owed now.
    expect((await t.all()).map((d) => d.amount)).toEqual([20000, 3000]);

    // Someone else in the group asking for it again takes nothing more back.
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Bob', bob);
    expect(await t.call('POST', `/settlements/${done.body[0].id}/undo`, bob)).toMatchObject({ status: 200, body: { status: 'undone' } });
    expect((await t.all()).map((d) => d.amount)).toEqual([20000, 3000]);
    // Om does it on a screen that didn't know: all of it goes, as that screen said it would.
    expect(await t.call('POST', `/settlements/${done.body[0].id}/undo`, t.om)).toMatchObject({ status: 200, body: { status: 'undone' } });
    expect((await t.all()).map((d) => d.amount)).toEqual([20000, 5000, 3000]);
  });

  it('takes nothing back in a group that whoever undoes it has left, though they settled it all', async () => {
    const t = await owing();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Bob', bob);
    const done = await t.settle(t.body(await t.all()));
    await moment();
    expect((await t.call('POST', `/groups/${t.goa.id}/leave`, t.om)).status).toBe(200);
    expect((await t.call('POST', `/settlements/${done.body[1].id}/undo`, t.om)).status).toBe(200);
    expect(await t.debts(t.goa.id, bob)).toEqual([]);
    expect((await t.debts(t.flat.id)).map((d) => d.amount)).toEqual([5000]);
    expect((await t.debts(t.pair.id)).map((d) => d.amount)).toEqual([3000]);
  });

  it('nor there when the friend is only a name in it', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Bob', bob);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman]] });
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Aman], 50000);
    await t.spend(t.flat.id, t.flat.of.Om, [t.flat.of.Aman], 30000);
    const debts = [...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))].map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount }));
    const done = await t.call<Settlement[]>('POST', '/settlements/together', t.om, { debts });
    expect(done.status).toBe(201);
    await moment();
    expect((await t.call('POST', `/groups/${t.goa.id}/leave`, t.om)).status).toBe(200);
    expect((await t.call('POST', `/settlements/${done.body[1].id}/undo`, t.om)).status).toBe(200);
    expect((await t.debts(t.flat.id)).map((d) => d.amount)).toEqual([30000]);
    expect(await t.debts(t.goa.id, bob)).toEqual([]);
  });

  it('nor where the friend’s name is somebody else’s by now, for the friend', async () => {
    const t = await setup();
    const [aman, eve] = [await t.signUp('Aman'), await t.signUp('Eve')];
    await t.join(t.goa.id, 'Aman', aman);
    // In Flat he's only a name, and Om has said that's him too.
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, t.flat.of.Aman]] });
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Aman], 50000);
    await t.spend(t.flat.id, t.flat.of.Aman, [t.flat.of.Om], 30000);
    const debts = [...(await t.debts(t.goa.id)), ...(await t.debts(t.flat.id))].map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount }));
    const done = await t.call<Settlement[]>('POST', '/settlements/together', t.om, { debts });
    expect(done.status).toBe(201);
    await moment();
    await t.join(t.flat.id, 'Aman', eve);
    expect((await t.call('POST', `/settlements/${done.body[0].id}/undo`, aman)).status).toBe(200);
    expect((await t.debts(t.goa.id)).map((d) => d.amount)).toEqual([50000]);
    // That one is Eve's to say now, or Om's.
    expect(await t.debts(t.flat.id)).toEqual([]);
  });
});

describe('PUT /groups/:id/me', () => {
  const me = (t: Awaited<ReturnType<typeof setup>>, groupId: string, who: Someone, body: unknown) =>
    t.call<Member & Failure>('PUT', `/groups/${groupId}/me`, who, body);

  it('moves someone who picked the wrong name to their own, whatever the wrong one owes', async () => {
    const t = await setup();
    const bob = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', bob);
    await t.spend(t.goa.id, t.goa.of.Om, [t.goa.of.Om, t.goa.of.Aman], 10000);
    // Today's only way off the name.
    expect((await t.call('POST', `/groups/${t.goa.id}/leave`, bob)).status).toBe(409);

    expect(await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob })).toMatchObject({ status: 200, body: { id: t.goa.of.Bob, displayName: 'Bob', status: 'joined' } });
    const members = (await t.sync(t.om)).groups.find((g) => g.group.id === t.goa.id)!.members;
    expect(members.map((m) => [m.displayName, m.status])).toEqual([['Om', 'joined'], ['Aman', 'ghost'], ['Bob', 'joined']]);
    // What Aman owes is still Aman's.
    expect(await t.debts(t.goa.id, bob)).toMatchObject([{ fromMemberId: t.goa.of.Aman, amount: 5000 }]);
    // What he's called himself is his own, and no group's to change.
    expect((await t.call<User>('GET', '/me', bob)).body.displayName).toBe('Aman');
    // And the group can see what happened, in words any version of the app has.
    const log = (await t.call<GroupLogEntry[]>('GET', `/groups/${t.goa.id}/log`, t.om)).body;
    expect(log.slice(-2).map((l) => l.change)).toEqual([{ kind: 'left', name: 'Aman' }, { kind: 'joined', name: 'Bob' }]);

    // The real Aman can now join as himself.
    const aman = await t.signUp('Aman');
    expect((await t.join(t.goa.id, 'Aman', aman)).status).toBe(201);
  });

  it('leaves someone else who is on that name where they are', async () => {
    const t = await setup();
    const [aman, bob] = [await t.signUp('Aman'), await t.signUp('Robert')];
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.goa.id, 'Aman', bob);
    await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob });
    const members = (await t.sync(aman)).groups.find((g) => g.group.id === t.goa.id)!.members;
    expect(members.find((m) => m.displayName === 'Aman')).toMatchObject({ status: 'joined', claimedByUserId: aman.user.id });
    expect(members.find((m) => m.displayName === 'Aman')).not.toHaveProperty('alsoHeldBy');
    expect((await t.call<GroupLogEntry[]>('GET', `/groups/${t.goa.id}/log`, t.om)).body.map((l) => l.change)).not.toContainEqual({ kind: 'left', name: 'Aman' });
    // What they're called themselves is no group's to change.
    expect((await t.call<User>('GET', '/me', bob)).body.displayName).toBe('Robert');
  });

  it('can be someone the group hadn’t listed, but not a name it has', async () => {
    const t = await setup();
    const dev = await t.signUp('Dev');
    await t.join(t.goa.id, 'Aman', dev);
    expect(await me(t, t.goa.id, dev, { displayName: 'bob' })).toMatchObject({ status: 409 });
    // Another Aman, who took this one's place: the name is theirs for now, so there's nothing to pick instead.
    expect((await me(t, t.goa.id, dev, { displayName: 'aman ' })).body.message).toBe('You’re Aman now. Give a name that tells the two of you apart.');
    expect(await me(t, t.goa.id, dev, { displayName: 'Om' })).toMatchObject({ status: 409 });
    expect(await me(t, t.goa.id, dev, { displayName: 'Dev' })).toMatchObject({ status: 200, body: { displayName: 'Dev', status: 'joined' } });
  });

  it('asks for no yes in a group that approves joins: they’re already in', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Aman', bob);
    await t.call('PUT', `/groups/${t.goa.id}`, t.om, { approveJoins: true });
    expect((await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob })).status).toBe(200);
  });

  it('changes nothing for someone who says who they already are, or anyone outside', async () => {
    const t = await setup();
    expect(await me(t, t.goa.id, t.om, { memberId: t.goa.of.Om })).toMatchObject({ status: 200, body: { id: t.goa.of.Om } });
    expect((await t.call<GroupLogEntry[]>('GET', `/groups/${t.goa.id}/log`, t.om)).body).toEqual([]);
    expect((await me(t, t.goa.id, t.om, { memberId: t.flat.of.Aman })).status).toBe(404);
    expect((await me(t, t.goa.id, await t.signUp('Eve'), { memberId: t.goa.of.Aman })).status).toBe(404);
  });

  it('waits for a payment that name is part of', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Aman', bob);
    const now = new Date().toISOString();
    t.db
      .prepare(
        `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
         VALUES ('s-open', ?, ?, ?, 100, 'INR', 'invoice', 'created', ?, ?)`
      )
      .run(t.goa.id, t.goa.of.Aman, t.goa.of.Om, now, now);
    expect(await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob })).toMatchObject({ status: 409 });
  });

  it('takes them out of what somebody shares with the person whose name it was', async () => {
    const t = await setup();
    const bob = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', bob);
    await t.join(t.flat.id, 'Aman', bob);
    // Om adds something with Aman, and Bob, who isn't Aman, is let into it.
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    await t.spend(group.id, group.memberIds[0], group.memberIds, 4000);
    const made = t.db.prepare('SELECT made_from_member_id AS id FROM members WHERE id = ?').get(group.memberIds[1]) as { id: string };
    const from = made.id === t.goa.of.Aman ? t.goa : t.flat;
    expect((await t.sync(bob)).groups.some((g) => g.group.id === group.id)).toBe(true);

    await me(t, from.id, bob, from === t.goa ? { memberId: t.goa.of.Bob } : { displayName: 'Bob' });
    expect((await t.sync(bob)).groups.some((g) => g.group.id === group.id)).toBe(false);
    // Om still has it, with the person it was meant for.
    const pair = (await t.sync(t.om)).groups.find((g) => g.group.id === group.id)!;
    expect(pair.members.map((m) => [m.displayName, m.status])).toEqual([['Om', 'joined'], ['Aman', 'ghost']]);
    expect(await t.debts(group.id)).toMatchObject([{ amount: 2000 }]);
  });

  it('also from what was made from that, after the group was left', async () => {
    const t = await setup();
    const wasim = await t.signUp('Wasim');
    await t.join(t.goa.id, 'Aman', wasim);
    await t.openPair(t.goa.of.Aman);
    // Om leaves Goa, so in dollars there's only the first of these to go by.
    expect((await t.call('POST', `/groups/${t.goa.id}/leave`, t.om)).status).toBe(200);
    const [pair] = (await t.sync(t.om)).groups.filter((g) => g.group.pair);
    expect((await t.openPair(pair.members[1].id, t.om, 'USD')).status).toBe(201);
    expect(await t.pairsOf(wasim)).toEqual(['Om & Aman', 'Om & Aman']);

    expect((await me(t, t.goa.id, wasim, { displayName: 'Wasim' })).status).toBe(200);
    expect(await t.pairsOf(wasim)).toEqual([]);
    expect(await t.pairsOf(t.om)).toEqual(['Om & Aman', 'Om & Aman']);
  });

  it('also from what they were let into because of it, having opened the link of one', async () => {
    const t = await setup();
    const wasim = await t.signUp('Wasim');
    const inr = (await t.openPair(t.goa.of.Aman)).body.group;
    await t.openPair(t.goa.of.Aman, t.om, 'USD');
    await t.join(inr.id, 'Aman', wasim);
    await t.openPair(t.goa.of.Aman);
    expect(await t.pairsOf(wasim)).toEqual(['Om & Aman', 'Om & Aman']);
    // Both were made for Goa's Aman, and in Goa he's Bob.
    await t.join(t.goa.id, 'Bob', wasim);
    expect(await t.pairsOf(wasim)).toEqual([]);
  });

  it('and puts the name right in what they made themselves, the same way', async () => {
    const t = await setup();
    const [ravi, bob] = [await t.signUp('Aman'), await t.signUp('Bob')];
    await t.join(t.goa.id, 'Aman', ravi);
    // Bob joins only what the two share, so the one in dollars is made from that.
    const { group } = (await t.openPair(t.goa.of.Bob, ravi)).body;
    await t.join(group.id, 'Bob', bob, ravi);
    await t.openPair(t.goa.of.Bob, ravi, 'USD');
    expect(await t.pairsOf(bob)).toEqual(['Aman & Bob', 'Aman & Bob']);
    await me(t, t.goa.id, ravi, { displayName: 'Ravi' });
    expect(await t.pairsOf(bob)).toEqual(['Ravi & Bob', 'Ravi & Bob']);
  });

  it('does the same for someone who leaves the wrong name and comes back as themselves', async () => {
    const t = await setup();
    const [bob, aman] = [await t.signUp('Bob'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', bob);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const withOm = (await t.openPair(t.goa.of.Om, bob, 'USD')).body.group;
    expect(withOm.name).toBe('Aman & Om');
    const pairs = async (who: Someone) => (await t.sync(who)).groups.filter((g) => g.group.pair).map((g) => g.group.id).sort();

    // Leaving alone says nothing of who he is: the real Aman can leave Goa too, and still split things with Om.
    await t.call('POST', `/groups/${t.goa.id}/leave`, bob);
    await t.join(t.goa.id, 'Aman', bob);
    expect(await pairs(bob)).toEqual([group.id, withOm.id].sort());

    await t.call('POST', `/groups/${t.goa.id}/leave`, bob);
    await t.join(t.goa.id, 'Bob', bob);
    expect(await pairs(bob)).toEqual([withOm.id]);
    expect((await t.sync(t.om)).groups.find((g) => g.group.id === withOm.id)!.group.name).toBe('Bob & Om');
    // To Om it's Bob's now, with the rest of him, though leaving had kept it with Aman.
    expect(await friendsNamed(t, 'Bob')).toEqual([['Bob & Om', 'Goa']]);
    // What Om shares with Aman from here on is Aman's to see, not Bob's.
    await t.join(t.goa.id, 'Aman', aman);
    await t.openPair(t.goa.of.Aman);
    expect(await pairs(aman)).toHaveLength(1);
    expect(await pairs(bob)).toEqual([withOm.id]);
  });

  it('and for one who has to be let back in, once nothing there is still being paid', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Aman', bob);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    await t.call('PUT', `/groups/${t.goa.id}`, t.om, { approveJoins: true });
    const comeBack = async () => {
      expect((await t.call('POST', `/groups/${t.goa.id}/leave`, bob)).status).toBe(200);
      const { token } = (await t.call<GroupLink>('POST', `/groups/${t.goa.id}/link`, t.om)).body;
      const { ref } = (await t.call<JoinView>('GET', `/join/${token}`)).body.members.find((m) => m.name === 'Bob')!;
      return (await t.call<JoinRequest>('POST', '/join-requests', bob, { token, ref })).body.id;
    };
    const letIn = (id: string) => t.call('POST', `/join-requests/${id}/approve`, t.om);
    const now = new Date().toISOString();
    t.db
      .prepare(
        `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
         VALUES ('s-open', ?, ?, ?, 100, 'INR', 'invoice', 'created', ?, ?)`
      )
      .run(group.id, group.memberIds[0], group.memberIds[1], now, now);
    // It would land on whoever he is when it finishes. So he waits, as for saying it with "Not you?".
    const asked = await comeBack();
    expect(await letIn(asked)).toMatchObject({
      status: 409,
      // Nothing of what's between him and one other person, to whoever is letting him in.
      body: { code: 'conflict', message: 'Bob can’t be let in just yet. Try again in a few minutes.' },
    });
    expect((await t.sync(bob)).groups.map((g) => g.group.id)).toEqual([group.id]);
    t.db.prepare(`UPDATE settlements SET status = 'failed' WHERE id = 's-open'`).run();
    expect((await letIn(asked)).status).toBe(200);
    expect((await t.sync(bob)).groups.map((g) => g.group.name)).toEqual(['Goa']);
  });

  it('or who comes back by the link, who is told to wait the same way', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Aman', bob);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const now = new Date().toISOString();
    t.db
      .prepare(
        `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
         VALUES ('s-open', ?, ?, ?, 100, 'INR', 'invoice', 'created', ?, ?)`
      )
      .run(group.id, group.memberIds[0], group.memberIds[1], now, now);
    await t.call('POST', `/groups/${t.goa.id}/leave`, bob);
    expect(await t.join(t.goa.id, 'Bob', bob)).toMatchObject({
      status: 409,
      body: { message: 'A payment Aman is part of is still in progress. Wait for it to finish.' },
    });
    // Under the name he had, nothing changes, so there's nothing to wait for.
    expect((await t.join(t.goa.id, 'Aman', bob)).status).toBe(201);
  });

  it.each(['by saying so', 'by leaving and coming back'])('gives up what the user had with that person from before anyone had joined as them, %s', async (how) => {
    const t = await setup();
    const trek = await t.group('Trek', ['Wasim']);
    const party = await t.group('Party', ['Bob', 'Wasim']);
    const { group: loan } = (await t.openPair(party.of.Bob)).body;
    await t.spend(loan.id, loan.memberIds[0], loan.memberIds, 500_000, t.om, 'Loan to Bob');
    const wasim = await t.signUp('Wasim');
    await t.join(trek.id, 'Wasim', wasim);
    await t.join(party.id, 'Bob', wasim);
    // Something with Wasim, which lets him into all that's his: and he's Bob too, as far as anyone can tell.
    await t.openPair(trek.of.Wasim);
    expect((await t.sync(wasim)).groups.map((g) => g.group.id)).toContain(loan.id);

    if (how === 'by saying so') await t.call('PUT', `/groups/${party.id}/me`, wasim, { memberId: party.of.Wasim });
    else {
      await t.call('POST', `/groups/${party.id}/leave`, wasim);
      await t.join(party.id, 'Wasim', wasim);
    }
    expect((await t.sync(wasim)).groups.map((g) => g.group.id)).not.toContain(loan.id);
    expect((await t.sync(t.om)).groups.find((g) => g.group.id === loan.id)!.group.name).toBe('Om & Bob');
  });

  it.each([
    ['one person', 'by saying so'],
    ['two', 'by saying so'],
    ['one person', 'by leaving and coming back'],
    ['two', 'by leaving and coming back'],
  ])('takes that name out of what was said while they were on it, that he and someone are %s, %s', async (answer, how) => {
    const t = await setup();
    const [trek, home, work] = [await t.group('Trek', ['Wasim']), await t.group('Home', ['Wasim']), await t.group('Work', ['Wasim'])];
    const wasim = await t.signUp('Wasim');
    await t.join(trek.id, 'Wasim', wasim);
    await t.join(home.id, 'Wasim', wasim);
    const party = await t.group('Party', ['Bob', 'Wasim']);
    await t.join(party.id, 'Bob', wasim);
    // "Same Wasim?", as the app writes either answer: with all that he was taken for then.
    const each = [[party.of.Bob, home.of.Wasim, trek.of.Wasim], [work.of.Wasim]];
    expect((await t.call('PUT', '/me/friends', t.om, { people: answer === 'one person' ? [each.flat()] : each })).status).toBe(200);

    if (how === 'by saying so') await t.call('PUT', `/groups/${party.id}/me`, wasim, { memberId: party.of.Wasim });
    else {
      await t.call('POST', `/groups/${party.id}/leave`, wasim);
      await t.join(party.id, 'Wasim', wasim);
    }
    const bob = await t.signUp('Bob');
    await t.join(party.id, 'Bob', bob);
    expect(await friendsNamed(t, 'Wasim')).toEqual(answer === 'one person' ? [['Home', 'Party', 'Trek', 'Work']] : [['Home', 'Party', 'Trek'], ['Work']]);
    // Bob is on his own, and so is what he owes. (Party has them both, so each list has it once.)
    expect((await t.sync(t.om)).friends!.people.filter((ids) => ids.includes(party.of.Bob))).toEqual([[party.of.Bob]]);
  });

  it('but leaves what was rightly said about them, under a name they go by in that group too', async () => {
    const t = await setup();
    const [trek, home, work] = [await t.group('Trek', ['Wasim']), await t.group('Home', ['Wasim']), await t.group('Work', ['Wasim'])];
    const party = await t.group('Party', ['Bob', 'Wasim K']);
    const wasim = await t.signUp('Wasim');
    await t.join(trek.id, 'Wasim', wasim);
    await t.join(home.id, 'Wasim', wasim);
    await t.call('PUT', '/me/friends', t.om, { people: [[party.of['Wasim K'], trek.of.Wasim, work.of.Wasim]] });
    await t.join(party.id, 'Bob', wasim);
    await t.call('PUT', `/groups/${party.id}/me`, wasim, { memberId: party.of['Wasim K'] });
    expect(await friendsNamed(t, 'Wasim')).toEqual([['Home', 'Party', 'Trek', 'Work']]);
    expect(await friendsNamed(t, 'Bob')).toEqual([['Party'], ['Goa']]);
  });

  it('and of what was kept without a word from anyone, which still counts as nothing said', async () => {
    const t = await setup();
    const trek = await t.group('Trek', ['Wasim']);
    const party = await t.group('Party', ['Bob', 'Wasim']);
    const rupees = (await t.openPair(party.of.Bob)).body;
    const wasim = await t.signUp('Wasim');
    await t.join(trek.id, 'Wasim', wasim);
    await t.join(party.id, 'Bob', wasim);
    const dollars = (await t.openPair(trek.of.Wasim, t.om, 'USD')).body;
    expect(dollars.friends.kept).toEqual([[party.of.Bob, rupees.members[1].id, dollars.members[1].id]]);
    await t.call('PUT', `/groups/${party.id}/me`, wasim, { memberId: party.of.Wasim });
    // The rupees one is out of both: he comes off it, and who it's with is for Om to say.
    expect((await t.sync(t.om)).friends).toMatchObject({ people: [], kept: [[party.of.Bob], [dollars.members[1].id]] });
  });

  it('and out of what was said of that person before they were on it', async () => {
    const t = await setup();
    const [trek, office] = [await t.group('Trek', ['Wasim']), await t.group('Work', ['Bob'])];
    const party = await t.group('Party', ['Bob', 'Wasim']);
    await t.call('PUT', '/me/friends', t.om, { people: [[party.of.Bob, office.of.Bob]] });
    const wasim = await t.signUp('Wasim');
    await t.join(trek.id, 'Wasim', wasim);
    await t.join(party.id, 'Bob', wasim);
    // Kept with Wasim, whom the user's words about Bob now go for too.
    await t.openPair(trek.of.Wasim);
    await t.call('PUT', `/groups/${party.id}/me`, wasim, { memberId: party.of.Wasim });
    expect(await friendsNamed(t, 'Wasim')).toEqual([['Om & Wasim', 'Party', 'Trek']]);
    const { people } = (await t.sync(t.om)).friends!;
    expect(people.filter((ids) => ids.includes(party.of.Bob)).map((ids) => [...ids].sort())).toEqual([[party.of.Bob, office.of.Bob].sort()]);
  });

  it('keeps what they share with a friend themselves, under the right name', async () => {
    const t = await setup();
    const bob = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', bob);
    // Bob shares a cab with Om, and one with Ravi, before he notices.
    const withOm = (await t.openPair(t.goa.of.Om, bob)).body.group;
    const withRavi = (await t.pairWith('Ravi', bob)).group;
    expect([withOm.name, withRavi.name]).toEqual(['Aman & Om', 'Aman & Ravi']);

    await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob });
    const mine = (await t.sync(bob)).groups.filter((g) => g.group.pair);
    expect(mine.map((g) => g.group.name).sort()).toEqual(['Bob & Om', 'Bob & Ravi']);
    expect(mine.every((g) => g.members[0].displayName === 'Bob' && g.members[0].claimedByUserId === bob.user.id)).toBe(true);
    // Om sees Bob in both, as one person.
    const oms = (await t.sync(t.om)).groups.find((g) => g.group.id === withOm.id)!;
    expect(oms.members[0]).toMatchObject({ displayName: 'Bob', claimedByUserId: bob.user.id });
  });

  it('under whichever name they come to in the end, if they change it again', async () => {
    const t = await setup();
    const ravi = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', ravi);
    await t.openPair(t.goa.of.Om, ravi);
    await me(t, t.goa.id, ravi, { memberId: t.goa.of.Bob });
    expect(await t.pairsOf(t.om)).toEqual(['Bob & Om']);
    await me(t, t.goa.id, ravi, { displayName: 'Ravi' });
    expect(await t.pairsOf(t.om)).toEqual(['Ravi & Om']);
  });

  it('takes it with them whatever had been said about who they were there', async () => {
    const t = await setup();
    const [wasim, kabir] = [await t.signUp('Aman'), await t.signUp('Kabir')];
    await t.join(t.goa.id, 'Aman', wasim);
    const { group } = (await t.openPair(t.goa.of.Om, wasim)).body;
    // To Om there are three Amans, and he says they're one.
    await t.call('PUT', '/me/friends', t.om, { people: [[t.goa.of.Aman, group.memberIds[0], t.flat.of.Aman]] });
    // The same for someone in none of his groups, who joined with its link.
    const byName = (await t.pairWith('Kabir', wasim)).group;
    await t.join(byName.id, 'Kabir', kabir, wasim);
    const work = await t.group('Work', ['Aman'], 'INR', kabir);
    await t.call('PUT', '/me/friends', kabir, { people: [[byName.memberIds[0], work.of.Aman]] });

    await me(t, t.goa.id, wasim, { displayName: 'Wasim' });
    expect(await friendsNamed(t, 'Wasim')).toEqual([['Goa', 'Wasim & Om']]);
    expect(await friendsNamed(t, 'Aman')).toEqual([['Flat', 'Goa']]);
    expect(await friendsNamed(t, 'Wasim', kabir)).toEqual([['Wasim & Kabir']]);
    expect(await friendsNamed(t, 'Aman', kabir)).toEqual([['Work']]);
  });

  it('but not what was said about somebody else who is on that name too', async () => {
    const t = await setup();
    const [aman, eve] = [await t.signUp('Aman'), await t.signUp('Eve')];
    await t.join(t.goa.id, 'Aman', aman);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    // Eve is him as well, in both.
    await t.join(t.goa.id, 'Aman', eve);
    await t.join(group.id, 'Aman', eve);
    const said = [t.goa.of.Aman, group.memberIds[1], t.flat.of.Aman];
    await t.call('PUT', '/me/friends', t.om, { people: [said] });
    expect((await me(t, t.goa.id, eve, { displayName: 'Eve' })).status).toBe(200);
    expect(await t.pairsOf(eve)).toEqual([]);
    expect((await t.sync(t.om)).friends!.people.map((ids) => [...ids].sort())).toEqual([[...said].sort()]);
  });

  it('from a second device on somebody’s name, leaves what that one made as it was', async () => {
    const t = await setup();
    const [priya, aman] = [await t.signUp('Priya'), await t.signUp('Aman')];
    await t.join(t.office.id, 'Priya', priya);
    const { group } = (await t.openPair(t.office.of.Om, priya)).body;
    // Aman's phone is Priya too, in both.
    await t.join(t.office.id, 'Priya', aman);
    await t.join(group.id, 'Priya', aman, priya);
    const lunch = await t.group('Lunch', ['Priya']);
    await t.call('PUT', '/me/friends', t.om, { people: [[t.office.of.Priya, group.memberIds[0], lunch.of.Priya]] });

    expect((await me(t, t.office.id, aman, { displayName: 'Aman' })).status).toBe(200);
    expect(await t.pairsOf(t.om)).toEqual(['Priya & Om']);
    expect(await t.pairsOf(aman)).toEqual([]);
    expect(await friendsNamed(t, 'Priya')).toEqual([['Lunch', 'Office', 'Priya & Om']]);
  });

  it('between two people, is the other name’s too for a device that isn’t alone on its own', async () => {
    const t = await setup();
    const [phone, laptop] = [await t.signUp('Aman'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', phone);
    const { group, members: [om, aman] } = (await t.openPair(t.goa.of.Aman)).body;
    // Each has to stay somebody's, so Aman's phone can't leave his name for Om's.
    expect(await me(t, group.id, phone, { memberId: om.id })).toMatchObject({ status: 400, body: { message: expect.stringMatching(/^This is just between the two of you/) } });
    // His laptop opened the link and tapped Om.
    await t.join(group.id, 'Om', laptop);
    expect(await me(t, group.id, laptop, { memberId: aman.id })).toMatchObject({ status: 200, body: { id: aman.id, displayName: 'Aman' } });
    const pair = (await t.sync(t.om)).groups.find((g) => g.group.id === group.id)!;
    expect(pair.members.map((m) => [m.displayName, m.claimedByUserId, m.alsoHeldBy ?? []])).toEqual([
      ['Om', t.om.user.id, []],
      ['Aman', phone.user.id, [laptop.user.id]],
    ]);
    expect((await me(t, group.id, laptop, { displayName: 'Eve' })).status).toBe(400);
  });

  it('is not for whoever made the group, who’d lose the right to delete it, but is for another device on their name', async () => {
    const t = await setup();
    expect(await me(t, t.goa.id, t.om, { memberId: t.goa.of.Bob })).toMatchObject({ status: 400, body: { message: 'You made this, as Om, so that’s who you are in it.' } });
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Om', bob);
    expect((await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob })).status).toBe(200);
    expect((await t.sync(t.om)).groups.find((g) => g.group.id === t.goa.id)!.group.createdByMemberId).toBe(t.goa.of.Om);
  });

  it('leaves a line in the log for a name someone has joined as, which can be their own other device', async () => {
    const t = await setup();
    const [phone, laptop, aman] = [await t.signUp('Bob'), await t.signUp('Bob'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', aman);
    await t.join(t.goa.id, 'Bob', phone);
    await t.join(t.goa.id, 'Aman', laptop);
    expect(await me(t, t.goa.id, laptop, { memberId: t.goa.of.Bob })).toMatchObject({ status: 200, body: { claimedByUserId: phone.user.id, alsoHeldBy: [laptop.user.id] } });
    const log = (await t.call<GroupLogEntry[]>('GET', `/groups/${t.goa.id}/log`, t.om)).body;
    const comings = log.filter((l) => l.change.kind === 'joined' || l.change.kind === 'left');
    expect(comings.map((l) => [l.byMemberId, l.change.kind])).toEqual([[t.goa.of.Aman, 'joined'], [t.goa.of.Bob, 'joined'], [t.goa.of.Bob, 'joined']]);
  });

  it('takes their payout address off the name they leave, so nobody pays them there by mistake', async () => {
    const t = await setup();
    const wasim = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', wasim);
    await t.call('PUT', `/members/${t.goa.of.Aman}/payout-address`, wasim, { address: 'wasim@example.com' });
    const his = async () => (await t.sync(t.om)).groups.find((g) => g.group.id === t.goa.id)!.members.find((m) => m.id === t.goa.of.Aman)!;
    expect(await his()).toMatchObject({ status: 'joined', lightningAddress: 'wasim@example.com' });
    await me(t, t.goa.id, wasim, { displayName: 'Wasim' });
    expect(await his()).toMatchObject({ status: 'ghost' });
    expect(await his()).not.toHaveProperty('lightningAddress');
  });

  it('and off what somebody shares with that person, though another device is on the name there', async () => {
    const t = await setup();
    const [wasim, aman] = [await t.signUp('Aman'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', wasim);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    await t.call('PUT', `/members/${group.memberIds[1]}/payout-address`, wasim, { address: 'wasim@example.com' });
    await t.join(group.id, 'Aman', aman);
    await me(t, t.goa.id, wasim, { displayName: 'Wasim' });
    const his = (await t.sync(t.om)).groups.find((g) => g.group.id === group.id)!.members[1];
    expect(his).toMatchObject({ claimedByUserId: aman.user.id });
    expect(his).not.toHaveProperty('lightningAddress');
  });

  it('takes what they had set as that person with them, with somebody else on the name', async () => {
    const t = await setup();
    const [wasim, aman] = [await t.signUp('Wasim'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', wasim);
    await t.call('PUT', `/members/${t.goa.of.Aman}/payout-address`, wasim, { address: 'wasim@example.com' });
    await t.call('PUT', `/me/upi/group-links/${t.goa.id}`, wasim, { on: true });
    await t.join(t.goa.id, 'Aman', aman);
    await me(t, t.goa.id, wasim, { displayName: 'Wasim' });
    const his = (await t.sync(t.om)).groups.find((g) => g.group.id === t.goa.id)!.members.find((m) => m.id === t.goa.of.Aman)!;
    expect(his).toMatchObject({ claimedByUserId: aman.user.id });
    expect(his).not.toHaveProperty('lightningAddress');
    expect((await t.call('GET', `/me/upi/group-links/${t.goa.id}`, aman)).body).toMatchObject({ choice: null });
  });

  it('leaves the name’s UPI ID off the group’s link if it was turned off, whoever did that', async () => {
    const t = await setup();
    const [wasim, aman] = [await t.signUp('Wasim'), await t.signUp('Aman')];
    await t.join(t.goa.id, 'Aman', wasim);
    await t.join(t.goa.id, 'Aman', aman);
    await t.call('PUT', `/me/upi/group-links/${t.goa.id}`, aman, { on: false });
    await me(t, t.goa.id, wasim, { displayName: 'Wasim' });
    expect((await t.call('GET', `/me/upi/group-links/${t.goa.id}`, aman)).body).toEqual({ on: false, choice: false });
  });

  it('lets nobody else into what was kept with them until whoever made it says who it’s with', async () => {
    const t = await setup();
    const [wasim, aman] = [await t.signUp('Wasim'), await t.signUp('Aman')];
    const trek = await t.group('Trek', ['Wasim']);
    const paris = await t.group('Paris', ['Aman', 'Wasim']);
    t.db.prepare(`UPDATE expense_groups SET created_at = '2099-01-01T00:00:00.000Z' WHERE id = ?`).run(paris.id);
    await t.join(trek.id, 'Wasim', wasim);
    await t.join(paris.id, 'Aman', wasim);
    // One account, so one friend. Om taps him, as Wasim, and adds something only for him to see.
    const { group } = (await t.openPair(trek.of.Wasim)).body;
    await t.spend(group.id, group.memberIds[0], group.memberIds, 20000);

    await me(t, paris.id, wasim, { memberId: paris.of.Wasim });
    await t.join(paris.id, 'Aman', aman);
    // The next thing Om adds with Aman starts one of their own.
    const next = await t.openPair(paris.of.Aman);
    expect(next.status).toBe(201);
    expect((await t.sync(aman)).groups.map((g) => g.group.id).sort()).toEqual([paris.id, next.body.group.id].sort());

    // It was with Wasim, Om says, and then it's his to see again.
    await t.call('PUT', '/me/friends', t.om, { people: [[trek.of.Wasim, paris.of.Wasim, group.memberIds[1]]] });
    expect(await t.openPair(trek.of.Wasim)).toMatchObject({ status: 200, body: { group: { id: group.id } } });
    expect((await t.sync(wasim)).groups.some((g) => g.group.id === group.id)).toBe(true);
  });

  it('nor when it was started before anyone had joined, which says it’s with whoever that name is', async () => {
    const t = await setup();
    const [wasim, aman] = [await t.signUp('Aman'), await t.signUp('Aman')];
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    await t.spend(group.id, group.memberIds[0], group.memberIds, 4000);
    await t.join(t.goa.id, 'Aman', wasim);
    // He's let into it as Om next adds something, and comes off it with the name.
    expect((await t.openPair(t.goa.of.Aman)).status).toBe(200);
    expect((await t.sync(wasim)).groups.some((g) => g.group.id === group.id)).toBe(true);
    await me(t, t.goa.id, wasim, { displayName: 'Wasim' });
    expect((await t.sync(wasim)).groups.some((g) => g.group.id === group.id)).toBe(false);

    // What Om and Wasim had in it isn't the real Aman's to see.
    await t.join(t.goa.id, 'Aman', aman);
    const next = await t.openPair(t.goa.of.Aman);
    expect(next.status).toBe(201);
    expect((await t.sync(aman)).groups.map((g) => g.group.id).sort()).toEqual([t.goa.id, next.body.group.id].sort());
  });

  it('waits for a payment in something they’d come out of with it', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Aman', bob);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const now = new Date().toISOString();
    t.db
      .prepare(
        `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status, created_at, updated_at)
         VALUES ('s-open', ?, ?, ?, 100, 'INR', 'invoice', 'created', ?, ?)`
      )
      .run(group.id, group.memberIds[0], group.memberIds[1], now, now);
    expect(await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob })).toMatchObject({ status: 409, body: { message: 'A payment Aman is part of is still in progress. Wait for it to finish.' } });
  });

  it('never takes the last person out of what two people shared, which would lose it', async () => {
    const t = await setup();
    const bob = await t.signUp('Bob');
    await t.join(t.goa.id, 'Aman', bob);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    expect((await t.call('DELETE', '/me', t.om)).status).toBe(200);
    expect((await me(t, t.goa.id, bob, { memberId: t.goa.of.Bob })).status).toBe(200);
    expect((await t.sync(bob)).groups.some((g) => g.group.id === group.id)).toBe(true);
  });

  it('can’t take the other one’s place in what two people share', async () => {
    const t = await setup();
    const aman = await t.signUp('Aman');
    await t.join(t.goa.id, 'Aman', aman);
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    expect((await me(t, group.id, aman, { memberId: group.memberIds[0] })).status).toBe(400);
  });

  it('lets someone who opened a pair’s link as the wrong one of the two be the other, and nobody new', async () => {
    const t = await setup();
    const { group } = (await t.openPair(t.goa.of.Aman)).body;
    const aman = await t.signUp('Aman');
    await t.join(group.id, 'Om', aman);
    expect((await me(t, group.id, aman, { displayName: 'Eve' })).status).toBe(400);
    expect(await me(t, group.id, aman, { memberId: group.memberIds[1] })).toMatchObject({ status: 200, body: { displayName: 'Aman' } });
    expect((await t.sync(t.om)).groups.find((g) => g.group.id === group.id)!.members[0]).toMatchObject({ claimedByUserId: t.om.user.id });
  });
});

import { describe, expect, it } from 'vitest';

import { matchFriends, type Debt, type Member, type Settlement, type SyncView } from '@sattle/core';

import { MockClient } from './MockClient';

const client = () => new MockClient({ latencyMs: 0 });

async function view(c: MockClient): Promise<SyncView> {
  const answer = await c.sync();
  if (answer.unchanged) throw new Error('expected the whole view');
  return answer;
}

/** Everyone the user shares a group with, as names, the way the app puts them together. */
const friends = async (c: MockClient) => {
  const v = await view(c);
  return matchFriends(v.groups, v.user.id, v.friends?.people, v.friends?.kept).map((ms) => ms.map((m) => `${m.displayName}@${m.groupId}`));
};

const spend = (groupId: string, amount: number, paidBy: string, between: string[]) => ({
  groupId,
  description: 'Chai',
  amount,
  paidByMemberId: paidBy,
  splitMode: 'equal' as const,
  parts: between.map((memberId) => ({ memberId })),
});

/** A pair with Aman, a ghost, and what he owes in it. */
async function pairWithAman(c: MockClient) {
  const { pair } = await c.openPair({ currency: 'INR', memberId: 'm-goa-aman' });
  const [me, them] = pair.group.memberIds as [string, string];
  return { id: pair.group.id, me, them };
}

const debtBetween = (debts: Debt[], a: string, b: string) =>
  debts.find((d) => (d.fromMemberId === a && d.toMemberId === b) || (d.fromMemberId === b && d.toMemberId === a));

describe('MockClient: who is one person', () => {
  it('puts Om together by his account, and leaves the two Priyas for the user to say', async () => {
    const c = client();
    expect(await friends(c)).toEqual([
      ['Om@g-goa', 'Om@g-flat'],
      ['Aman@g-goa'],
      ['Priya@g-goa'],
      ['Priya@g-flat'],
    ]);
    expect(await c.setFriends([['m-goa-priya', 'm-flat-priya']])).toEqual({ people: [['m-goa-priya', 'm-flat-priya']], kept: [], hidden: [] });
    expect(await friends(c)).toContainEqual(['Priya@g-goa', 'Priya@g-flat']);
    // And apart again.
    await c.setFriends([['m-goa-priya'], ['m-flat-priya']]);
    expect(await friends(c)).toContainEqual(['Priya@g-goa']);
  });

  it('refuses what the server refuses, and changes nothing', async () => {
    const c = client();
    await expect(c.setFriends([['m-goa-om', 'm-goa-aman']])).rejects.toMatchObject({ code: 'conflict' });
    await expect(c.setFriends([['m-goa-priya'], ['m-goa-priya']])).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(c.setFriends([['m-goa-yash']])).rejects.toMatchObject({ code: 'not_found' });
    await expect(c.setFriends([['nobody']])).rejects.toMatchObject({ code: 'not_found' });
    expect((await view(c)).friends).toEqual({ people: [], kept: [], hidden: [] });
  });
});

describe('MockClient: what two people share outside every group', () => {
  it('makes one per friend and currency, whole, with a friend who has joined in it from the start', async () => {
    const c = client();
    const first = await c.openPair({ currency: 'inr', memberId: 'm-flat-om' });
    expect(first.pair.group).toMatchObject({ pair: true, name: 'Yash & Om', currency: 'INR', simplifyDebts: false });
    expect(first.pair.members.map((m) => [m.displayName, m.claimedByUserId])).toEqual([['Yash', 'u-yash'], ['Om', 'u-om']]);
    // His account says it's him, so nothing more is kept.
    expect(first.friends).toMatchObject({ people: [], kept: [] });
    // As sync has it, and the same one again whichever of him is asked with.
    expect((await view(c)).groups.find((g) => g.group.id === first.pair.group.id)).toEqual(first.pair);
    expect((await c.openPair({ currency: 'INR', memberId: 'm-goa-om' })).pair.group.id).toBe(first.pair.group.id);
    expect((await c.openPair({ currency: 'USD', memberId: 'm-goa-om' })).pair.group.id).not.toBe(first.pair.group.id);
    // He's one friend, with everything he's in.
    expect((await friends(c)).filter((f) => f[0]!.startsWith('Om'))).toHaveLength(1);
  });

  it('makes one with somebody in no group, by name', async () => {
    const c = client();
    const { pair, friends: said } = await c.openPair({ currency: 'INR', name: ' Kabir ' });
    expect(pair.members.map((m) => [m.displayName, m.status])).toEqual([['Yash', 'joined'], ['Kabir', 'ghost']]);
    expect(said.people).toEqual([]);
    await expect(c.openPair({ currency: 'INR', memberId: 'nobody' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps that it’s somebody else than the friend of that name, when that’s what the user said', async () => {
    const c = client();
    expect((await c.openPair({ currency: 'INR', name: 'Priya' })).friends.people).toEqual([]);
    const { pair, friends: said } = await c.openPair({ currency: 'INR', name: 'aman', someoneElse: true });
    const [, them] = pair.group.memberIds as [string, string];
    // Said of each of the two, so the app has nothing to ask.
    expect(said.people).toEqual([['m-goa-aman'], [them]]);
    // What's next with either of them is with that one.
    expect((await c.openPair({ currency: 'INR', memberId: them })).pair.group.id).toBe(pair.group.id);
    expect((await c.openPair({ currency: 'INR', memberId: 'm-goa-aman' })).pair.group.id).not.toBe(pair.group.id);
  });

  it('lets in a friend who has joined since, called what they are there, except into what’s hidden', async () => {
    const c = client();
    const opened = (who: 'name' | 'memberId', value: string, currency = 'INR') =>
      c.openPair(who === 'name' ? { currency, name: value } : { currency, memberId: value }).then(({ pair }) => pair);
    // Two kept with Dev by name alone, and one more that's hidden. Then the user says he's Om, who is in Goa with an account.
    const first = await opened('name', 'Dev');
    const dev = first.group.memberIds[1]!;
    const usd = await opened('memberId', dev, 'USD');
    const hidden = await opened('memberId', dev, 'BTC');
    await c.hidePair(hidden.group.id, true);
    await c.setFriends([['m-goa-om', dev, usd.group.memberIds[1]!, hidden.group.memberIds[1]!]]);

    expect((await opened('memberId', 'm-goa-om')).group.id).toBe(first.group.id);
    const v = await view(c);
    const who = (id: string) => {
      const { group, members } = v.groups.find((g) => g.group.id === id)!;
      return [group.name, members[1]!.displayName, members[1]!.claimedByUserId];
    };
    expect(who(first.group.id)).toEqual(['Yash & Om', 'Om', 'u-om']);
    expect(who(usd.group.id)).toEqual(['Yash & Om', 'Om', 'u-om']);
    expect(who(hidden.group.id)).toEqual(['Yash & Dev', 'Dev', undefined]);
  });

  it('has the payout address given for a friend, until they join and it’s theirs to give', async () => {
    const c = client();
    await c.setMemberPayoutAddress('m-goa-aman', 'aman@example.com');
    const { pair } = await c.openPair({ currency: 'INR', memberId: 'm-goa-aman' });
    expect(pair.members[1]).toMatchObject({ displayName: 'Aman', status: 'ghost', lightningAddress: 'aman@example.com' });
    // The user says he's Om, who has an account in Goa.
    const dev = await c.openPair({ currency: 'USD', name: 'Dev' });
    await c.setMemberPayoutAddress(dev.pair.group.memberIds[1]!, 'dev@example.com');
    await c.setFriends([['m-goa-om', dev.pair.group.memberIds[1]!]]);
    const om = (await c.openPair({ currency: 'USD', memberId: 'm-goa-om' })).pair;
    expect(om.group.id).toBe(dev.pair.group.id);
    expect(om.members[1]).toMatchObject({ displayName: 'Om', status: 'joined', claimedByUserId: 'u-om' });
    expect(om.members[1]).not.toHaveProperty('lightningAddress');
  });

  it('is with the whole of a friend, whichever of who they are something was said about', async () => {
    const c = client();
    // Om is one person by his account, and something has been said of who he is in Flat 4B alone.
    await c.setFriends([['m-flat-om']]);
    const { pair, friends: said } = await c.openPair({ currency: 'INR', memberId: 'm-goa-om' });
    expect(said.people).toEqual([['m-flat-om', pair.group.memberIds[1]]]);
    expect((await friends(c)).filter((f) => f[0]!.startsWith('Om'))).toHaveLength(1);
  });

  it('stays the two of them', async () => {
    const c = client();
    const { id, them } = await pairWithAman(c);
    await expect(c.addMember(id, 'Zoya')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(c.removeMember(id, them)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(c.setApproveJoins(id, true)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(c.setDefaultGroup(id)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(c.leaveGroup(id)).rejects.toMatchObject({ code: 'invalid_input' });
    const { token } = await c.createGroupLink(id);
    expect(await c.getJoinView(token)).toMatchObject({ pair: true });
    expect(await c.getGroupGuestView(token)).toMatchObject({ pair: true });
  });

  it('hides one, and shows it again once the user adds to it', async () => {
    const c = client();
    const { id } = await pairWithAman(c);
    expect((await c.hidePair(id, true)).hidden).toEqual([id]);
    expect((await c.hidePair(id, false)).hidden).toEqual([]);
    await c.hidePair(id, true);
    expect((await c.openPair({ currency: 'INR', memberId: 'm-goa-aman' })).friends.hidden).toEqual([]);
    await expect(c.hidePair('g-goa', true)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('goes with everything said about it when it’s deleted', async () => {
    const c = client();
    const { id } = await pairWithAman(c);
    await c.hidePair(id, true);
    await c.deleteGroup(id);
    expect((await view(c)).friends).toEqual({ people: [], kept: [['m-goa-aman']], hidden: [] });
  });
});

describe('MockClient: settling with one friend at once', () => {
  /** Yash owes Om in Goa; Om owes Yash for a chai. */
  async function both(c: MockClient) {
    const { pair } = await c.openPair({ currency: 'INR', memberId: 'm-goa-om' });
    const [me, om] = pair.group.memberIds as [string, string];
    await c.addExpense(spend(pair.group.id, 20_000, me, [me, om]));
    const goa = debtBetween(await c.getDebts('g-goa'), 'm-goa-yash', 'm-goa-om')!;
    const chai = debtBetween(await c.getDebts(pair.group.id), me, om)!;
    return { pairId: pair.group.id, debts: [goa, chai].map(({ groupId, fromMemberId, toMemberId, amount }) => ({ groupId, fromMemberId, toMemberId, amount })) };
  }

  it('settles each in its own group as one payment, and one undo takes them all back', async () => {
    const c = client();
    const { debts, pairId } = await both(c);
    const paid = await c.settleTogether({ debts, upi: { byPayer: true } });
    expect(paid.map((s) => [s.groupId, s.rail, s.status])).toEqual([
      ['g-goa', 'upi', 'manually_confirmed'],
      [pairId, 'manual', 'manually_confirmed'],
    ]);
    expect(new Set(paid.map((s) => s.batchId)).size).toBe(1);
    expect(paid[0]!.batchId).toBeTruthy();
    expect(await c.getDebts(pairId)).toEqual([]);

    expect((await c.undoSettlement(paid[1]!.id)).status).toBe('undone');
    expect((await c.getSettlement(paid[0]!.id)).status).toBe('undone');
    expect((await c.getDebts(pairId))[0]!.amount).toBe(10_000);
  });

  it('by UPI is kept once, whatever is owed by now, when it says what it knew of', async () => {
    const c = client();
    const { debts, pairId } = await both(c);
    const [goa, chai] = debts as [(typeof debts)[number], (typeof debts)[number]];
    const seen = (await c.getSettlements('g-goa')).map((s) => s.id);
    const marked = await c.markSettledManually(goa);
    const paid = await c.settleTogether({ debts: [goa, { ...chai, amount: chai.amount + 1 }], upi: { byPayer: true }, seen });
    expect(paid.map((s) => [s.id === marked.id, s.amount, s.batchId])).toEqual([[true, goa.amount, undefined], [false, chai.amount + 1, undefined]]);
    // The one paisa over is owed back.
    expect(await c.getDebts(pairId)).toMatchObject([{ fromMemberId: chai.toMemberId, amount: 1 }]);
  });

  it('and is kept though they’ve been told apart since, as two people to settle with', async () => {
    const c = client();
    const { debts, pairId } = await both(c);
    const seen = (await c.getSettlements('g-goa')).map((s) => s.id);
    await c.setFriends([['m-goa-om'], [debts[1]!.fromMemberId]]);
    await expect(c.settleTogether({ debts, upi: { byPayer: true } })).rejects.toMatchObject({ code: 'invalid_input' });
    expect((await c.settleTogether({ debts, upi: { byPayer: true }, seen })).map((s) => s.rail)).toEqual(['upi', 'manual']);
    expect(await c.getDebts(pairId)).toEqual([]);
  });

  it('settles none of them when one can’t be', async () => {
    const c = client();
    const { debts, pairId } = await both(c);
    const [goa, chai] = debts as [(typeof debts)[number], (typeof debts)[number]];
    const refused = async (input: Parameters<MockClient['settleTogether']>[0], code: string) =>
      expect(c.settleTogether(input)).rejects.toMatchObject({ code });
    await refused({ debts: [goa, { ...chai, amount: chai.amount + 1 }] }, 'conflict');
    // Whatever changed, what's said is about all of it: something is still owed.
    await expect(c.settleTogether({ debts: [goa, { ...chai, amount: chai.amount + 1 }] })).rejects.toThrow('What you owe each other has changed.');
    await refused({ debts: [goa, goa] }, 'invalid_input');
    await refused({ debts: [goa, { ...chai, fromMemberId: chai.toMemberId, toMemberId: chai.fromMemberId }] }, 'conflict');
    // Two different people.
    const aman = debtBetween(await c.getDebts('g-goa'), 'm-goa-yash', 'm-goa-aman')!;
    await refused({ debts: [chai, aman] }, 'invalid_input');
    // An invoice is out for what Om owes in Flat 4B.
    const flat = debtBetween(await c.getDebts('g-flat'), 'm-flat-om', 'm-flat-yash')!;
    await refused({ debts: [chai, flat] }, 'conflict');
    expect(await c.getSettlements(pairId)).toEqual([]);
    expect((await c.getSettlements('g-goa')).filter((s) => s.batchId)).toEqual([]);
  });

  it('takes UPI only when the user is the one paying, and only to someone who takes it', async () => {
    const c = client();
    const { debts } = await both(c);
    await expect(c.settleTogether({ debts: [debts[1]!], upi: { byPayer: true } })).rejects.toMatchObject({ code: 'invalid_input' });
    const aman = debtBetween(await c.getDebts('g-goa'), 'm-goa-yash', 'm-goa-aman')!;
    await expect(c.settleTogether({ debts: [aman], upi: { byPayer: true } })).rejects.toMatchObject({ code: 'member_cannot_receive' });
    // Nor for dollars, to anyone.
    const { pair } = await c.openPair({ currency: 'USD', memberId: 'm-goa-om' });
    const [me, om] = pair.group.memberIds as [string, string];
    await c.addExpense(spend(pair.group.id, 1_000, om, [me, om]));
    const dollars = debtBetween(await c.getDebts(pair.group.id), me, om)!;
    await expect(c.settleTogether({ debts: [dollars], upi: { byPayer: true } })).rejects.toMatchObject({ code: 'invalid_input' });
    // One on its own is one payment, like any other.
    const [alone] = await c.settleTogether({ debts: [debts[0]!] });
    expect(alone).toMatchObject({ rail: 'manual' });
    expect(alone!.batchId).toBeUndefined();
  });
});

describe('MockClient: having joined as the wrong person', () => {
  /** Flat 4B is Om's, with an invoice of his to Yash out from the start. Here it has been paid. */
  async function inFlat() {
    const c = client();
    await c.submitProof('demo', 'ab'.repeat(32));
    return c;
  }

  it('moves the user to the right one, and leaves the name with what it had', async () => {
    const c = await inFlat();
    const { pair } = await c.openPair({ currency: 'INR', memberId: 'm-flat-om' });
    const ravi = await c.openPair({ currency: 'INR', name: 'Ravi' });
    const before = await c.getDebts('g-flat');
    expect(before.length).toBeGreaterThan(0);
    expect(await c.beSomeoneElse('g-flat', { memberId: 'm-flat-priya' })).toMatchObject({ id: 'm-flat-priya', status: 'joined', claimedByUserId: 'u-yash' });
    // The money is where it was, on the names.
    expect(await c.getDebts('g-flat')).toEqual(before);
    const v = await view(c);
    const flat = v.groups.find((g) => g.group.id === 'g-flat')!;
    expect(flat.members.find((m) => m.id === 'm-flat-yash')).toMatchObject({ displayName: 'Yash', status: 'ghost' });
    expect(flat.log.map((l) => l.change)).toEqual([{ kind: 'left', name: 'Yash' }, { kind: 'joined', name: 'Priya' }]);
    // What the user is called themselves is their own.
    expect(v.user.displayName).toBe('Yash');
    // What they made with somebody is still theirs, under who they are: with Ravi, who's nowhere else. The one
    // with Om was made from Goa, where they're Yash still.
    const called = (id: string) => v.groups.find((g) => g.group.id === id)!.group.name;
    expect(called(ravi.pair.group.id)).toBe('Priya & Ravi');
    expect(called(pair.group.id)).toBe('Yash & Om');
  });

  it('takes the user’s payout address off the name, and leaves alone an account that has a name of its own', async () => {
    const c = await inFlat();
    const { members } = c as unknown as { members: Member[] };
    // They picked Aman on Flat 4B's list. On their account they're Yash.
    const aman = members.find((m) => m.id === 'm-flat-yash')!;
    aman.displayName = 'Aman';
    await c.setMemberPayoutAddress(aman.id, 'yash@example.com');
    await c.beSomeoneElse('g-flat', { memberId: 'm-flat-priya' });
    const v = await view(c);
    const now = v.groups.find((g) => g.group.id === 'g-flat')!.members.find((m) => m.id === aman.id)!;
    expect(now).toMatchObject({ displayName: 'Aman', status: 'ghost' });
    expect(now).not.toHaveProperty('lightningAddress');
    expect(v.user.displayName).toBe('Yash');
  });

  it('is put right by leaving and coming back as themselves too', async () => {
    const c = await inFlat();
    const { pair } = await c.openPair({ currency: 'INR', memberId: 'm-flat-priya' });
    expect(pair.group.name).toBe('Yash & Priya');
    const { token } = await c.createGroupLink('g-flat');
    for (const d of await c.getDebts('g-flat')) await c.markSettledManually({ groupId: 'g-flat', fromMemberId: d.fromMemberId, toMemberId: d.toMemberId, amount: d.amount });
    await c.leaveGroup('g-flat');
    await c.join(token, { displayName: 'Zoya' });
    const now = (await view(c)).groups.find((g) => g.group.id === pair.group.id)!;
    expect(now.group.name).toBe('Zoya & Priya');
    expect(now.members[0]).toMatchObject({ displayName: 'Zoya', claimedByUserId: 'u-yash' });
  });

  it('and whatever is being paid there: it’s still theirs, under the right name', async () => {
    const c = await inFlat();
    const { pair } = await c.openPair({ currency: 'INR', memberId: 'm-flat-priya' });
    const [me, priya] = pair.group.memberIds as [string, string];
    const { settlements } = c as unknown as { settlements: Settlement[] };
    settlements.push({
      id: 's-paying', groupId: pair.group.id, fromMemberId: priya, toMemberId: me, amount: 100, currency: 'INR',
      rail: 'in_app', status: 'in_flight', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const { token } = await c.createGroupLink('g-flat');
    for (const d of await c.getDebts('g-flat')) await c.markSettledManually({ groupId: 'g-flat', fromMemberId: d.fromMemberId, toMemberId: d.toMemberId, amount: d.amount });
    await c.leaveGroup('g-flat');
    await c.join(token, { displayName: 'Zoya' });
    expect((await view(c)).groups.find((g) => g.group.id === pair.group.id)!.group.name).toBe('Zoya & Priya');
  });

  it('takes a new name nobody there has, and refuses one somebody does', async () => {
    const c = await inFlat();
    await expect(c.beSomeoneElse('g-flat', { displayName: 'priya' })).rejects.toMatchObject({ code: 'conflict' });
    await expect(c.beSomeoneElse('g-flat', { displayName: 'Om' })).rejects.toMatchObject({ code: 'conflict' });
    const kabir = await c.beSomeoneElse('g-flat', { displayName: 'Kabir' });
    expect(kabir).toMatchObject({ displayName: 'Kabir', status: 'joined' });
    expect((await view(c)).groups.find((g) => g.group.id === 'g-flat')!.group.memberIds).toContain(kabir.id);
  });

  it('can be somebody who has joined, on the user’s other device, but not the other of a pair', async () => {
    const c = await inFlat();
    expect(await c.beSomeoneElse('g-flat', { memberId: 'm-flat-om' })).toMatchObject({ claimedByUserId: 'u-om', alsoHeldBy: ['u-yash'] });
    const { id, me } = await pairWithAman(c);
    await expect(c.beSomeoneElse(id, { memberId: me })).resolves.toMatchObject({ id: me });
    await expect(c.beSomeoneElse(id, { displayName: 'Zoya' })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('in a pair, is also for a device that isn’t alone on its name, which can leave it too', async () => {
    const c = client();
    /** The user has opened the link to what Om and Priya share, and tapped Om, who made it. */
    const opened = async (name: string) => {
      const { pair } = await c.openPair({ currency: 'INR', name });
      const [om, priya] = pair.group.memberIds as [string, string];
      const { members } = c as unknown as { members: Member[] };
      Object.assign(members.find((m) => m.id === om)!, { claimedByUserId: 'u-om', alsoHeldBy: ['u-yash'] });
      Object.assign(members.find((m) => m.id === priya)!, { status: 'joined', claimedByUserId: 'u-priya' });
      return { id: pair.group.id, om, priya };
    };
    const first = await opened('Priya');
    expect(await c.beSomeoneElse(first.id, { memberId: first.priya })).toMatchObject({ claimedByUserId: 'u-priya', alsoHeldBy: ['u-yash'] });
    await c.leaveGroup(first.id);
    const second = await opened('Priya K');
    await c.leaveGroup(second.id);
    expect((await view(c)).groups.filter((g) => g.group.pair)).toEqual([]);
  });

  it('is not for whoever made the group', async () => {
    await expect(client().beSomeoneElse('g-goa', { memberId: 'm-goa-aman' })).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('waits for a payment that name is part of', async () => {
    const c = client();
    // Om's invoice to Yash, in Flat 4B.
    await expect(c.beSomeoneElse('g-flat', { memberId: 'm-flat-priya' })).rejects.toMatchObject({ code: 'conflict' });
  });
});

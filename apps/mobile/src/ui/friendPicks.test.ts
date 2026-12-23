import { describe, expect, it } from 'vitest';

import type { Group, GroupSnapshot, Member, SyncView } from '@sattle/core';

import { MockClient } from '../client/MockClient';
import { friendsOf, type Friend } from '../data/friends';
import { friendsToOffer, samePeople, type InGroup } from './friendPicks';

const OM = 'u-om';

/** `goa-aman` is Aman in Goa, joined on `account` if there is one. */
const member = (id: string, displayName: string, account?: string): Member => ({
  id,
  groupId: id.split('-')[0]!,
  displayName,
  status: account ? 'joined' : 'ghost',
  ...(account ? { claimedByUserId: account } : {}),
});

/** A group with Om in it, who is looking, and the others. */
function group(id: string, others: Member[], extra: Partial<Group> = {}): GroupSnapshot {
  const members = [member(`${id}-om`, 'Om', OM), ...others];
  return {
    group: {
      id,
      name: id,
      currency: 'INR',
      memberIds: members.map((m) => m.id),
      approveJoins: false,
      createdAt: '2026-11-01T10:00:00.000Z',
      simplifyDebts: false,
      ...extra,
    },
    members,
    expenses: [],
    settlements: [],
    pendingJoins: [],
    log: [],
    changes: [],
  };
}

const view = (groups: GroupSnapshot[], friends: SyncView['friends'] = { people: [], kept: [], hidden: [] }): SyncView => ({
  user: { id: OM, displayName: 'Om' },
  groups,
  joinRequests: [],
  upiProfile: { upiId: null, onGroupLinks: true },
  friends,
});

const names = (friends: readonly Friend[]) => friends.map((f) => f.name);

describe('friendsToOffer', () => {
  const many = friendsOf(
    view([
      group('goa', ['Aman', 'Priya', 'Kabir', 'Riya', 'Dev', 'Sana', 'Amit', 'Zoya'].map((n) => member(`goa-${n}`, n))),
    ])
  );

  it('is the first six, in the order friends come in', () => {
    expect(names(friendsToOffer(many, []))).toEqual(['Aman', 'Priya', 'Kabir', 'Riya', 'Dev', 'Sana']);
  });

  it('has the next one in place of whoever goes on the list', () => {
    expect(names(friendsToOffer(many, [{ displayName: 'Priya', id: 'goa-Priya' }]))).toEqual([
      'Aman',
      'Kabir',
      'Riya',
      'Dev',
      'Sana',
      'Amit',
    ]);
  });

  it('has each name once before any twice, so one that’s in every group leaves room for the others', () => {
    // Nobody here has joined, so each Priya can be another one.
    const of = (id: string, ...who: string[]) => group(id, who.map((n) => member(`${id}-${n}`, n)));
    const friends = friendsOf(view([of('dinner', 'Priya'), of('goa', 'Priya', 'Riya'), of('flat', 'priya', 'Riya', 'Kabir'), of('office', 'Priya', 'Zoya')]));
    expect(names(friendsToOffer(friends, []))).toEqual(['Priya', 'Riya', 'Kabir', 'Zoya', 'Priya', 'priya']);
    expect(friendsToOffer(friends, [], 'pri').map((f) => f.id)).toEqual(['dinner-Priya', 'goa-Priya', 'flat-priya', 'office-Priya']);
  });

  it('finds anyone by how their name starts, past the first six too', () => {
    expect(names(friendsToOffer(many, [], 'z'))).toEqual(['Zoya']);
    expect(names(friendsToOffer(many, [], ' AM'))).toEqual(['Aman', 'Amit']);
    expect(names(friendsToOffer(many, [], 'Aman'))).toEqual(['Aman']);
    expect(friendsToOffer(many, [], 'man')).toEqual([]);
    // Only spaces isn't a name being typed.
    expect(friendsToOffer(many, [], '  ')).toHaveLength(6);
  });

  it('leaves out whoever is in the group already, whatever it calls them, and their namesakes', () => {
    const friends = friendsOf(
      view([
        group('flat', [member('flat-aman', 'Aman S', 'u-aman'), member('flat-kabir', 'Kabir')]),
        group('goa', [member('goa-aman', 'Aman', 'u-aman'), member('goa-kabir', 'kabir'), member('goa-riya', 'Riya')]),
      ])
    );
    expect(names(friends)).toEqual(['Aman S', 'Kabir', 'kabir', 'Riya']);
    const inGroup = (...people: InGroup[]) => names(friendsToOffer(friends, people));
    // The same person, under the name they have in another group.
    expect(inGroup({ id: 'goa-aman', displayName: 'Aman' })).not.toContain('Aman S');
    // Neither Kabir could be told from the one who's there.
    expect(inGroup({ id: 'flat-kabir', displayName: 'Kabir' })).toEqual(['Aman S', 'Riya']);
    expect(inGroup({ displayName: ' KABIR ' })).toEqual(['Aman S', 'Riya']);
  });

  it('has a friend who’s in no group, and not one whose only tie is hidden', () => {
    const pairs = [
      group('chai', [member('chai-zoya', 'Zoya')], { name: 'Om & Zoya', pair: true }),
      group('cab', [member('cab-dev', 'Dev')], { name: 'Om & Dev', pair: true }),
    ];
    expect(names(friendsToOffer(friendsOf(view(pairs, { people: [], kept: [], hidden: ['cab'] })), []))).toEqual(['Zoya']);
  });
});

describe('samePeople', () => {
  const groups = [
    group('flat', [member('flat-aman', 'Aman', 'u-aman'), member('flat-priya', 'Priya')]),
    group('goa', [member('goa-aman', 'Aman', 'u-aman'), member('goa-riya', 'Riya')]),
  ];

  it('is a list for each friend who was tapped, of every member they were and the new one', () => {
    const put = [{ id: 'flat-aman', memberId: 'new-1' }, { memberId: 'new-2' }, { id: 'goa-riya', memberId: 'new-3' }];
    expect(samePeople(view(groups), put)).toEqual([
      ['flat-aman', 'goa-aman', 'new-1'],
      ['goa-riya', 'new-3'],
    ]);
  });

  it('finds them by any member they are, since a newer group changes which comes first', () => {
    expect(samePeople(view(groups), [{ id: 'goa-aman', memberId: 'new-1' }])).toEqual([['flat-aman', 'goa-aman', 'new-1']]);
  });

  it('has nothing to say of names that were typed, or of a friend who has gone', () => {
    expect(samePeople(view(groups), [{ memberId: 'new-1' }, { id: 'trip-zoya', memberId: 'new-2' }])).toEqual([]);
  });

  it('has nothing to say to a server that doesn’t keep it, or before there’s a view', () => {
    const { friends: _, ...older } = view(groups);
    expect(samePeople(older, [{ id: 'flat-aman', memberId: 'new-1' }])).toEqual([]);
    expect(samePeople(null, [{ id: 'flat-aman', memberId: 'new-1' }])).toEqual([]);
  });
});

describe('putting friends in a group', () => {
  async function look(c: MockClient): Promise<SyncView> {
    const answer = await c.sync();
    if (answer.unchanged) throw new Error('expected the whole view');
    return answer;
  }
  /** Each friend as everywhere they are. */
  const everyone = async (c: MockClient) => {
    const v = await look(c);
    const nameOf = new Map(v.groups.map((g) => [g.group.id, g.group.name]));
    return friendsOf(v).map((f) => [f.name, ...f.members.map((m) => nameOf.get(m.groupId))]);
  };

  it('keeps each who was tapped as one friend in a new group, with typed names between them', async () => {
    const c = new MockClient({ latencyMs: 0 });
    const list: InGroup[] = [
      { displayName: 'Aman' },
      { displayName: 'Priya', id: 'm-flat-priya' },
      { displayName: 'Zoya' },
      { displayName: 'Om', id: 'm-goa-om' },
    ];
    const group = await c.createGroup({
      name: 'Trek',
      currency: 'INR',
      memberNames: list.map((p) => p.displayName),
      simplifyDebts: false,
    });
    const same = samePeople(await look(c), list.map((p, i) => ({ id: p.id, memberId: group.memberIds[i + 1]! })));
    await c.setFriends(same);
    expect(await everyone(c)).toEqual([
      ['Aman', 'Trek'],
      // The Priya from the flat, and not the one from Goa.
      ['Priya', 'Trek', 'Flat 4B'],
      ['Zoya', 'Trek'],
      ['Om', 'Trek', 'Goa trip', 'Flat 4B'],
      ['Aman', 'Goa trip'],
      ['Priya', 'Goa trip'],
    ]);
  });

  it('does the same for one added to a group there already is', async () => {
    const c = new MockClient({ latencyMs: 0 });
    const added = await c.addMember('g-flat', 'Aman');
    await c.setFriends(samePeople(await look(c), [{ id: 'm-goa-aman', memberId: added.id }]));
    expect((await everyone(c)).filter(([name]) => name === 'Aman')).toEqual([['Aman', 'Goa trip', 'Flat 4B']]);
  });
});

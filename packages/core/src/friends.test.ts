import { describe, expect, it } from 'vitest';

import { accountOn, friendName, matchFriends, pairFor, pairName, sameName } from './friends';
import type { Member } from './types';

/** `goa-aman` is Aman in Goa. `accounts` are the devices that joined as them, the first to join first. */
const member = (id: string, displayName: string, ...accounts: string[]): Member => ({
  id,
  groupId: id.split('-')[0],
  displayName,
  status: accounts.length ? 'joined' : 'ghost',
  ...(accounts.length ? { claimedByUserId: accounts[0] } : {}),
  ...(accounts.length > 1 ? { alsoHeldBy: accounts.slice(1) } : {}),
});

/** Om, who is looking, and everyone else in the group. */
const group = (name: string, ...others: Member[]) => ({ members: [member(`${name}-om`, 'Om', 'u-om'), ...others] });

/** Each friend as the ids of who they are, for reading at a glance. */
const ids = (friends: Member[][]) => friends.map((ms) => ms.map((m) => m.id));

describe('matchFriends', () => {
  it('makes one person of an account in several groups, and never lists the user', () => {
    const groups = [
      group('goa', member('goa-aman', 'Aman', 'u-aman')),
      group('flat', member('flat-aman', 'Aman K', 'u-aman')),
      group('office', member('office-priya', 'Priya', 'u-priya')),
    ];
    expect(ids(matchFriends(groups, 'u-om'))).toEqual([['goa-aman', 'flat-aman'], ['office-priya']]);
  });

  it('makes one person of a phone and a laptop that joined one group as the same name', () => {
    const groups = [
      // The laptop in one, the phone in another, and both of them in Goa, which is what says so.
      group('flat', member('flat-aman', 'Aman', 'u-laptop')),
      group('office', member('office-aman', 'Aman', 'u-phone')),
      group('goa', member('goa-aman', 'Aman', 'u-phone', 'u-laptop')),
    ];
    expect(ids(matchFriends(groups, 'u-om'))).toEqual([['flat-aman', 'office-aman', 'goa-aman']]);
    // Without that group nothing joins them: they're two accounts.
    expect(ids(matchFriends(groups.slice(0, 2), 'u-om'))).toEqual([['flat-aman'], ['office-aman']]);
  });

  it('never joins people by name alone', () => {
    const groups = [group('goa', member('goa-aman', 'Aman')), group('flat', member('flat-aman', 'Aman'))];
    expect(ids(matchFriends(groups, 'u-om'))).toEqual([['goa-aman'], ['flat-aman']]);
  });

  it('joins those the user has said are one person, joined or not', () => {
    const groups = [
      group('goa', member('goa-aman', 'Aman')),
      group('flat', member('flat-aman', 'Aman K', 'u-aman')),
      // Not mentioned by the user, but the same account as one that is.
      group('office', member('office-aman', 'A. Khan', 'u-aman')),
    ];
    expect(ids(matchFriends(groups, 'u-om', [['goa-aman', 'flat-aman']]))).toEqual([['goa-aman', 'flat-aman', 'office-aman']]);
  });

  it('keeps apart those the user has said are not, even with an account in common', () => {
    // Bob picked Aman by mistake when he joined Goa.
    const groups = [group('goa', member('goa-aman', 'Aman', 'u-bob')), group('flat', member('flat-bob', 'Bob', 'u-bob'))];
    expect(ids(matchFriends(groups, 'u-om'))).toEqual([['goa-aman', 'flat-bob']]);
    expect(ids(matchFriends(groups, 'u-om', [['goa-aman'], ['flat-bob']]))).toEqual([['goa-aman'], ['flat-bob']]);

    // A third group with that account goes to the one it's named like, whichever was said first.
    const more = [...groups, group('office', member('office-bob', 'bob ', 'u-bob'))];
    expect(ids(matchFriends(more, 'u-om', [['goa-aman'], ['flat-bob']]))).toEqual([['goa-aman'], ['flat-bob', 'office-bob']]);
    expect(ids(matchFriends(more, 'u-om', [['flat-bob'], ['goa-aman']]))).toEqual([['goa-aman'], ['flat-bob', 'office-bob']]);
    // And whichever of the three groups is the newest.
    for (const order of [[0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const found = ids(matchFriends(order.map((i) => more[i]!), 'u-om', [['goa-aman'], ['flat-bob']]));
      expect(found.map((one) => [...one].sort()).sort()).toEqual([['flat-bob', 'office-bob'], ['goa-aman']]);
    }
  });

  it('never makes one person of two in the same group', () => {
    // Both of a couple's phones joined the flat as one name, and Goa has the two of them by name.
    const groups = [
      group('goa', member('goa-aman', 'Aman', 'u-aman'), member('goa-priya', 'Priya', 'u-priya')),
      group('flat', member('flat-priya', 'Priya', 'u-aman', 'u-priya')),
    ];
    expect(ids(matchFriends(groups, 'u-om'))).toEqual([['goa-aman'], ['goa-priya', 'flat-priya']]);
    // Not even if that's what was said: a list can outlive the groups it was made from.
    expect(ids(matchFriends(groups, 'u-om', [['goa-aman', 'goa-priya', 'flat-priya']]))).toEqual([
      ['goa-aman', 'flat-priya'],
      ['goa-priya'],
    ]);
  });

  describe('when somebody has joined as a friend of the user’s, by mistake', () => {
    // Eve is in Trek, and tapped Aman when she opened Goa's link. Nobody is told.
    const trek = group('trek', member('trek-eve', 'Eve', 'u-eve'));
    const flat = group('flat', member('flat-aman', 'Aman', 'u-aman'));
    const goa = (...accounts: string[]) => group('goa', member('goa-aman', 'Aman', ...accounts));
    const find = (...groups: Parameters<typeof matchFriends>[0][number][]) => ids(matchFriends(groups, 'u-om'));

    it('goes on having two friends, whichever of them joined first', () => {
      expect(find(goa('u-aman', 'u-eve'), flat, trek)).toEqual([['goa-aman', 'flat-aman'], ['trek-eve']]);
      expect(find(goa('u-eve', 'u-aman'), flat, trek)).toEqual([['goa-aman', 'flat-aman'], ['trek-eve']]);
      expect(find(goa('u-aman', 'u-eve'), trek)).toEqual([['goa-aman'], ['trek-eve']]);
      // She was first, and nothing else says who Aman is. It goes on as it was before he joined too.
      expect(find(goa('u-eve'), trek)).toEqual([['goa-aman', 'trek-eve']]);
      expect(find(goa('u-eve', 'u-aman'), trek)).toEqual([['goa-aman', 'trek-eve']]);
    });

    it('counts the groups before what’s shared outside them, which she was let into because of it', () => {
      const hers = ['pair', 'usd'].map((id) => ({ group: { pair: true as const }, ...group(id, member(`${id}-aman`, 'Aman', 'u-eve')) }));
      expect(find(...hers, goa('u-eve', 'u-aman'), flat, trek)).toEqual([['pair-aman', 'usd-aman', 'trek-eve'], ['goa-aman', 'flat-aman']]);
      // Where that comes to the same, what's shared outside them counts.
      const his = { group: { pair: true as const }, ...group('pair', member('pair-aman', 'Aman', 'u-aman')) };
      expect(find(his, goa('u-eve', 'u-aman'), trek)).toEqual([['pair-aman', 'goa-aman'], ['trek-eve']]);
    });

    it('keeps one person who goes by two names, whatever else they join from', () => {
      const work = group('work', member('work-ak', 'AK', 'u-aman'));
      expect(find(goa('u-aman'), work)).toEqual([['goa-aman', 'work-ak']]);
      expect(find(goa('u-aman', 'u-laptop'), work)).toEqual([['goa-aman', 'work-ak']]);
      // The two devices are together under either name.
      const both = group('work', member('work-ak', 'AK', 'u-laptop', 'u-aman'));
      expect(find(goa('u-aman', 'u-laptop'), both)).toEqual([['goa-aman', 'work-ak']]);
      // Only the laptop goes by the other one. That's how Eve looks too, so it's for the user to say.
      expect(find(goa('u-aman', 'u-laptop'), group('work', member('work-ak', 'AK', 'u-laptop')))).toEqual([['goa-aman'], ['work-ak']]);
    });
  });

  it('lists someone who once joined as the user too, under their own name', () => {
    // Bob picked Om in the flat by mistake. He is still Bob in Goa, and Om's friend.
    const flat = { members: [member('flat-om', 'Om', 'u-om', 'u-bob'), member('flat-priya', 'Priya')] };
    expect(ids(matchFriends([group('goa', member('goa-bob', 'Bob', 'u-bob')), flat], 'u-om'))).toEqual([['goa-bob'], ['flat-priya']]);
  });

  it('passes over a member who has gone, and one listed twice', () => {
    const groups = [group('goa', member('goa-aman', 'Aman')), group('flat', member('flat-aman', 'Aman'))];
    expect(ids(matchFriends(groups, 'u-om', [['old-aman', 'goa-aman'], ['goa-aman', 'flat-aman'], ['old-aman']]))).toEqual([
      ['goa-aman'],
      ['flat-aman'],
    ]);
  });

  it('comes to the same people whatever order the groups are in', () => {
    const groups = [
      group('a', member('a-aman', 'Aman', 'u-1')),
      group('b', member('b-aman', 'Aman', 'u-1', 'u-2'), member('b-bob', 'Bob', 'u-3')),
      group('c', member('c-aman', 'Aman', 'u-2')),
      group('d', member('d-bob', 'Bob')),
      group('e', member('e-bob', 'Robert', 'u-3')),
    ];
    const said = [['b-bob', 'd-bob']];
    const sorted = (gs: typeof groups) => ids(matchFriends(gs, 'u-om', said)).map((f) => [...f].sort().join()).sort();
    const want = ['a-aman,b-aman,c-aman', 'b-bob,d-bob,e-bob'];
    expect(sorted(groups)).toEqual(want);
    expect(sorted([...groups].reverse())).toEqual(want);
    expect(sorted([groups[2], groups[4], groups[0], groups[3], groups[1]])).toEqual(want);
  });
});

describe('friendName', () => {
  const named = (...names: string[]) => friendName(names.map((displayName) => ({ displayName })));

  it('is what most of the groups call them, as the newest of those has it', () => {
    expect(named('Aman')).toBe('Aman');
    expect(named('A. Khan', 'aman', 'Aman')).toBe('aman');
    expect(named('Aman K', 'Aman')).toBe('Aman K');
    expect(named()).toBe('');
  });
});

describe('sameName', () => {
  it('reads past capitals and stray spaces, and nothing more', () => {
    expect(sameName(' Aman  Khan', 'aman khan ')).toBe(true);
    expect(sameName('Aman', 'Aman K')).toBe(false);
  });
});

describe('accountOn', () => {
  const goa = member('goa-aman', 'Aman', 'u-eve', 'u-phone', 'u-laptop');
  const who = (m: Member, ...others: Member[]) => accountOn([m, ...others].map((x) => group(x.groupId, x)), 'u-om')(m);

  it('is the first that joined as them', () => {
    expect(who(goa)).toBe('u-eve');
    expect(who(member('goa-aman', 'Aman'))).toBeUndefined();
    // Eve goes by another name elsewhere, but nothing says the others are any more Aman than she is.
    expect(who(goa, member('flat-eve', 'Eve', 'u-eve'))).toBe('u-eve');
  });

  it('is the next one when the first is somebody else, who tapped the wrong name', () => {
    const [eve, aman] = [member('flat-eve', 'Eve', 'u-eve'), member('trek-aman', 'Aman', 'u-phone')];
    expect(who(goa, eve, aman)).toBe('u-phone');
    // Both are Aman in another group each, and she was first.
    expect(who(goa, eve, aman, member('nyc-aman', 'Aman', 'u-eve'))).toBe('u-eve');
  });
});

describe('pairFor', () => {
  // Each member's group is the first part of its id. These are pairs, and the last is in dollars.
  const PAIRS = ['pair', 'pair2', 'usd'];
  const groupOf = (id: string) => ({ currency: id === 'usd' ? 'USD' : 'INR', ...(PAIRS.includes(id) ? { pair: true as const } : {}) });
  // Om has no other friends, unless said.
  const find = (friend: Member[], name = 'Aman', currency = 'INR', others: Member[] = []) => {
    const groups = [...friend, ...others].map((m) => ({ group: groupOf(m.groupId), members: [m] }));
    const { there, from } = pairFor(friend, name, currency, groupOf, accountOn(groups, 'u-om'));
    return { there: there?.id, from: from.id };
  };
  const ghost = member('goa-aman', 'Aman');

  it('makes a new one from the first who has joined, or else the first, and a group before a pair', () => {
    const phone = member('flat-aman', 'Aman', 'u-phone');
    const both = member('office-aman', 'Aman', 'u-laptop', 'u-phone');
    expect(find([ghost, phone]).from).toBe('flat-aman');
    expect(find([ghost, member('nyc-aman', 'Aman')]).from).toBe('goa-aman');
    // The phone is Aman in both, and the laptop in one.
    expect(find([both, phone]).from).toBe('flat-aman');
    expect(find([member('usd-aman', 'Aman', 'u-phone'), phone]).from).toBe('flat-aman');
    expect(find([member('usd-aman', 'Aman'), ghost]).from).toBe('goa-aman');
  });

  it('is only what there is in that currency', () => {
    const friend = [member('pair-aman', 'Aman', 'u-aman'), member('usd-aman', 'Aman', 'u-aman'), member('goa-aman', 'Aman', 'u-aman')];
    expect(find(friend)).toEqual({ there: 'pair-aman', from: 'goa-aman' });
    expect(find(friend, 'Aman', 'USD').there).toBe('usd-aman');
    expect(find(friend, 'Aman', 'BTC').there).toBeUndefined();
  });

  it('goes by the name the user knows them by, where they have several', () => {
    const friend = [member('trek-robert', 'Robert', 'u-bob'), member('pair-bobby', 'Bobby', 'u-bob'), member('goa-bob', 'Bob', 'u-bob')];
    expect(find(friend, 'bob ')).toEqual({ there: 'pair-bobby', from: 'goa-bob' });
    expect(find([...friend, member('pair2-bob', 'Bob', 'u-bob')], 'Bob').there).toBe('pair2-bob');
    // Nobody of that name has joined, but they have, as somebody else the user says they are.
    expect(find([member('trek-robert', 'Robert', 'u-bob'), member('goa-bob', 'Bob')], 'Bob').from).toBe('trek-robert');
  });

  it('is with the one who’s that name in the most groups, when somebody was on it first by mistake', () => {
    const goa = member('goa-aman', 'Aman', 'u-eve', 'u-aman');
    const flat = member('flat-aman', 'Aman', 'u-aman');
    expect(find([goa, flat]).from).toBe('flat-aman');
    // Everything Om shares with Eve in Aman's name comes of her being on it in Goa.
    const eves = [member('pair-aman', 'Aman', 'u-eve'), member('usd-aman', 'Aman', 'u-eve')];
    expect(find([...eves, goa, flat], 'Aman', 'BTC').from).toBe('flat-aman');
    expect(find([...eves, member('pair2-aman', 'Aman', 'u-aman'), goa, flat]).there).toBe('pair2-aman');
    // He's in Goa too, and in what the two share, which she isn't.
    expect(find([goa, member('pair-aman', 'Aman', 'u-aman')]).from).toBe('pair-aman');
  });

  it('goes by who is taken to be them, not by somebody else who was on the name first', () => {
    // Eve tapped Aman in Paris, before he joined it.
    const paris = member('paris-aman', 'Aman', 'u-eve', 'u-phone');
    const trek = member('trek-aman', 'Aman', 'u-laptop', 'u-phone');
    const eve = member('flat-eve', 'Eve', 'u-eve');
    expect(find([trek, paris], 'Aman', 'INR', [eve]).from).toBe('paris-aman');
    // With nothing to say she's Eve, she's as good as him there.
    expect(find([trek, paris]).from).toBe('trek-aman');
  });

  it('knows a friend who joined only what the two share', () => {
    const friend = [member('usd-aman', 'Aman'), member('pair-aman', 'Aman', 'u-aman'), member('goa-aman', 'Aman')];
    expect(find(friend)).toEqual({ there: 'pair-aman', from: 'pair-aman' });
    expect(find(friend, 'Aman', 'BTC').from).toBe('pair-aman');
  });
});

describe('pairName', () => {
  it('names both, within what a group’s name may be', () => {
    expect(pairName('Om', 'Aman')).toBe('Om & Aman');
    expect(pairName('O'.repeat(40), 'A'.repeat(40))).toHaveLength(80);
  });
});

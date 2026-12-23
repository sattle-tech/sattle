import { describe, expect, it } from 'vitest';

import type { Expense, Group, GroupSnapshot, Member, Settlement, SyncView } from '@sattle/core';

import {
  asSpent,
  betweenOf,
  byPlace,
  couldBe,
  debtsToSettle,
  friendsOf,
  friendStill,
  friendWith,
  inAll,
  keepsFriends,
  listOf,
  openIn,
  ordinaryGroups,
  lastCurrency,
  pairsWith,
  placeName,
  placeOf,
  sameNameAnswer,
  sameNameQuestion,
  shownGroups,
  toldApart,
  totalsOf,
  whoToPay,
  type Friend,
} from './friends';

const OM = 'u-om';

/** `goa-aman` is Aman in Goa. `accounts` are the devices that joined as them, the first to join first. */
const member = (id: string, displayName: string, ...accounts: string[]): Member => ({
  id,
  groupId: id.split('-')[0]!,
  displayName,
  status: accounts.length ? 'joined' : 'ghost',
  ...(accounts.length ? { claimedByUserId: accounts[0] } : {}),
  ...(accounts.length > 1 ? { alsoHeldBy: accounts.slice(1) } : {}),
});

const at = (day: number, hour = 10) => `2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

/** A spend split equally between `between`, written as the names in the group: `spend('goa', 'Dinner', 300, 'om', ['om', 'aman'], 2)`. */
const spend = (groupId: string, description: string, amount: number, by: string, between: string[], day: number, hour?: number): Expense => ({
  id: `${groupId}-${description}`,
  groupId,
  description,
  amount,
  paidByMemberId: `${groupId}-${by}`,
  splitMode: 'equal',
  parts: between.map((who) => ({ memberId: `${groupId}-${who}`, amount: amount / between.length })),
  createdAt: at(day, hour),
});

const paid = (groupId: string, from: string, to: string, amount: number, day: number, extra: Partial<Settlement> = {}): Settlement => ({
  id: `${groupId}-${from}-${to}-${day}`,
  groupId,
  fromMemberId: `${groupId}-${from}`,
  toMemberId: `${groupId}-${to}`,
  amount,
  currency: 'INR',
  rail: 'manual',
  status: 'manually_confirmed',
  createdAt: at(day),
  updatedAt: at(day),
  ...extra,
});

/** A group with Om in it, who is looking, and the others. */
function group(
  id: string,
  others: Member[],
  expenses: Expense[] = [],
  settlements: Settlement[] = [],
  extra: Partial<Group> = {}
): GroupSnapshot {
  const members = [member(`${id}-om`, 'Om', OM), ...others];
  return {
    group: {
      id,
      name: id[0]!.toUpperCase() + id.slice(1),
      currency: 'INR',
      memberIds: members.map((m) => m.id),
      approveJoins: false,
      createdAt: at(1),
      simplifyDebts: false,
      ...extra,
    },
    members,
    expenses,
    settlements,
    pendingJoins: [],
    log: [],
    changes: [],
  };
}

/** What's between Om and one friend, outside any group. */
const pair = (id: string, them: Member, expenses: Expense[] = [], settlements: Settlement[] = [], extra: Partial<Group> = {}) =>
  group(id, [them], expenses, settlements, { name: `Om & ${them.displayName}`, pair: true, ...extra });

const view = (groups: GroupSnapshot[], friends: SyncView['friends'] = { people: [], kept: [], hidden: [] }): SyncView => ({
  user: { id: OM, displayName: 'Om' },
  groups,
  joinRequests: [],
  upiProfile: { upiId: null, onGroupLinks: true },
  ...(friends ? { friends } : {}),
});

const only = (v: SyncView): Friend => {
  const friends = friendsOf(v);
  expect(friends).toHaveLength(1);
  return friends[0]!;
};
const names = (friends: readonly Friend[]) => friends.map((f) => f.name);

describe('pairsWith', () => {
  const inr = (v: SyncView, currency = 'INR') => {
    const { pairs, there, waiting } = pairsWith(v, only(v), currency);
    return { pairs: pairs.map((x) => x.snapshot.group.id), there: there?.snapshot.group.id, waiting };
  };
  const goa = (...accounts: string[]) => group('goa', [member('goa-aman', 'Aman', ...accounts)]);

  it('is what’s shared with a friend alone, and which of it a spend goes in', () => {
    const v = view([
      pair('usd', member('usd-aman', 'Aman', 'u-aman'), [], [], { currency: 'USD' }),
      pair('inr', member('inr-aman', 'Aman', 'u-aman')),
      goa('u-aman'),
    ]);
    expect(inr(v)).toEqual({ pairs: ['usd', 'inr'], there: 'inr', waiting: false });
    expect(inr(v, 'USD').there).toBe('usd');
    expect(inr(v, 'BTC').there).toBeUndefined();
  });

  it('is never what’s shared with somebody else, who joined a group as them too', () => {
    // Eve tapped Aman in Goa by mistake.
    const v = view([pair('hers', member('hers-eve', 'Eve', 'u-eve')), goa('u-aman', 'u-eve')]);
    const found = friendsOf(v).map((friend) => [friend.name, pairsWith(v, friend, 'INR').there?.snapshot.group.id]);
    expect(found).toEqual([['Eve', 'hers'], ['Aman', undefined]]);
  });

  it('is the one the server gives, whoever was on their name there first', () => {
    // Eve opened the link of the newer one, and tapped Aman.
    const aman = (id: string, ...accounts: string[]) => member(`${id}-aman`, 'Aman', ...accounts);
    const v = view([
      pair('newer', aman('newer', 'u-eve', 'u-aman')),
      pair('older', aman('older', 'u-aman')),
      goa('u-aman'),
      group('trek', [member('trek-eve', 'Eve', 'u-eve')]),
    ]);
    expect(pairsWith(v, friendsOf(v).find((f) => f.name === 'Aman')!, 'INR').there?.snapshot.group.id).toBe('newer');
  });

  it('leaves the server to bring back what’s hidden', () => {
    const his = pair('his', member('his-aman', 'Aman', 'u-aman'));
    const mine = pair('mine', member('mine-aman', 'Aman', 'u-aman'));
    expect(inr(view([his, mine, goa('u-aman')])).there).toBe('his');
    // It gives that one still, so the other doesn't stand in for it.
    expect(inr(view([his, mine, goa('u-aman')], { people: [], kept: [], hidden: ['his'] }))).toMatchObject({ pairs: ['mine'], there: undefined });
  });

  it('says when they’ve joined, and aren’t in all of it yet', () => {
    const kept = pair('inr', member('inr-aman', 'Aman'));
    const said = { people: [['goa-aman', 'inr-aman']], kept: [], hidden: [] };
    expect(inr(view([kept, goa()], said))).toEqual({ pairs: ['inr'], there: 'inr', waiting: false });
    expect(inr(view([kept, goa('u-aman')], said))).toEqual({ pairs: ['inr'], there: 'inr', waiting: true });
  });
});

describe('lastCurrency', () => {
  const aman = (id: string) => member(`${id}-aman`, 'Aman', 'u-aman');
  const of = (groups: GroupSnapshot[]) => lastCurrency(friendsOf(view(groups))[0]!.shared.filter((x) => x.snapshot.group.pair));

  it('is that of the spend added last, not of what was started last', () => {
    const dollars = pair('usd', aman('usd'), [spend('usd', 'Coffee', 800, 'om', ['om', 'aman'], 3)], [], { currency: 'USD', createdAt: at(3) });
    const rupees = pair('inr', aman('inr'), [
      spend('inr', 'Cab', 100, 'om', ['om', 'aman'], 2),
      spend('inr', 'Tea', 200, 'om', ['om', 'aman'], 5),
      spend('inr', 'Bus', 300, 'om', ['om', 'aman'], 4),
    ]);
    expect(of([dollars, rupees])).toBe('INR');
  });

  it('is that of the newest while nothing has been added, and nobody’s when there is none', () => {
    expect(of([pair('usd', aman('usd'), [], [], { currency: 'USD' }), pair('inr', aman('inr'))])).toBe('USD');
    expect(lastCurrency([])).toBeUndefined();
  });
});

describe('friendsOf', () => {
  it('shows someone in four groups once, with what they owe across all of them', () => {
    const friend = only(
      view([
        group('goa', [member('goa-aman', 'Aman', 'u-aman')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]),
        group('flat', [member('flat-aman', 'Aman', 'u-aman')], [spend('flat', 'Rent', 1000, 'aman', ['om', 'aman'], 3)]),
        group('office', [member('office-aman', 'Aman', 'u-aman')], [spend('office', 'Lunch', 400, 'om', ['om', 'aman'], 4)]),
        group('gym', [member('gym-aman', 'Aman', 'u-aman')]),
      ])
    );
    expect(friend.shared.map((s) => [s.snapshot.group.id, s.net])).toEqual([
      ['goa', 300],
      ['flat', -500],
      ['office', 200],
      ['gym', 0],
    ]);
    // 300 and 200 to Om, 500 to Aman: nothing in all, and still three debts to settle.
    expect(friend.totals).toEqual([{ currency: 'INR', net: 0 }]);
    expect(openIn(friend, 'INR')).toHaveLength(3);
  });

  it('counts what’s between only the two of them with the rest', () => {
    const friend = only(
      view([
        pair('two', member('two-aman', 'Aman', 'u-aman'), [spend('two', 'Chai', 100, 'om', ['om', 'aman'], 5)]),
        group('goa', [member('goa-aman', 'Aman', 'u-aman')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]),
      ])
    );
    expect(friend.totals).toEqual([{ currency: 'INR', net: 350 }]);
    // As the page lists them, whichever is newer.
    expect(friend.shared.map((s) => placeOf(s.snapshot.group))).toEqual(['Goa', 'Just you two']);
  });

  it('never adds one currency to another, and lists them in the app’s order', () => {
    const friend = only(
      view([
        group('nyc', [member('nyc-aman', 'Aman', 'u-aman')], [spend('nyc', 'Pizza', 40, 'aman', ['om', 'aman'], 2)], [], { currency: 'USD' }),
        group('goa', [member('goa-aman', 'Aman', 'u-aman')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]),
      ])
    );
    expect(friend.totals).toEqual([
      { currency: 'INR', net: 300 },
      { currency: 'USD', net: -20 },
    ]);
  });

  it('says what the group says is owed, which with Simplify debts can be nothing', () => {
    // Aman owes Om 300, and Om owes Priya 300: simplified, Aman pays Priya.
    const others = [member('goa-aman', 'Aman', 'u-aman'), member('goa-priya', 'Priya', 'u-priya')];
    const expenses = [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2), spend('goa', 'Cab', 600, 'priya', ['om', 'priya'], 3)];
    const [aman, priya] = friendsOf(view([group('goa', others, expenses, [], { simplifyDebts: true })]));
    expect([aman!.totals, priya!.totals]).toEqual([[], []]);
    expect(asSpent(aman!.shared[0]!)).toBe(300);
    expect(asSpent(priya!.shared[0]!)).toBe(-300);
    // Without it, each owes as they spent, and there's nothing to explain.
    const plain = friendsOf(view([group('goa', others, expenses)]));
    expect(plain.map((f) => f.totals[0]!.net)).toEqual([300, -300]);
    expect(plain.map((f) => asSpent(f.shared[0]!))).toEqual([null, null]);
  });

  it('knows a friend from the user’s own answers, and calls them what most groups do', () => {
    const groups = [
      group('goa', [member('goa-aman', 'Aman K')]),
      group('flat', [member('flat-aman', 'Aman', 'u-aman')]),
      group('gym', [member('gym-aman', 'aman', 'u-aman')]),
    ];
    expect(friendsOf(view(groups))).toHaveLength(2);
    expect(only(view(groups, { people: [['goa-aman', 'gym-aman', 'flat-aman']], kept: [], hidden: [] })).name).toBe('Aman');
  });

  it('goes by a member with the name it shows, which needn’t be who they are in the newest group', () => {
    const friend = only(
      view([
        group('goa', [member('goa-ak', 'Aman who never pays', 'u-aman')]),
        group('flat', [member('flat-aman', 'Aman', 'u-aman')]),
        group('office', [member('office-aman', 'Aman', 'u-aman')]),
      ])
    );
    expect(friend).toMatchObject({ id: 'flat-aman', name: 'Aman' });
  });

  it('adds up two pairs in one currency, when each of them had started one', () => {
    const friend = only(
      view([
        pair('his', member('his-aman', 'Aman', 'u-aman'), [spend('his', 'Samosa', 60, 'aman', ['om', 'aman'], 6)]),
        pair('two', member('two-aman', 'Aman', 'u-aman'), [spend('two', 'Chai', 100, 'om', ['om', 'aman'], 5)]),
        pair('usd', member('usd-aman', 'Aman', 'u-aman'), [spend('usd', 'Coffee', 10, 'om', ['om', 'aman'], 4)], [], { currency: 'USD' }),
      ])
    );
    expect(totalsOf(friend.shared)).toEqual([{ currency: 'INR', net: 20 }, { currency: 'USD', net: 5 }]);
  });

  it('has started only once something was spent or paid between the two', () => {
    const others = [member('goa-aman', 'Aman'), member('goa-priya', 'Priya')];
    const started = (expenses: Expense[], settlements: Settlement[] = []) =>
      friendsOf(view([group('goa', others, expenses, settlements)])).map((f) => f.started);
    expect(started([])).toEqual([false, false]);
    expect(started([spend('goa', 'Dinner', 600, 'om', ['om', 'priya'], 2)])).toEqual([false, true]);
    // Both in it, with somebody else paying: they've shared something.
    expect(started([spend('goa', 'Dinner', 600, 'priya', ['om', 'aman'], 2)])).toEqual([true, true]);
    expect(started([], [paid('goa', 'aman', 'om', 100, 2)])).toEqual([true, false]);
    // One that was undone, or never went through, is as if it hadn't been.
    expect(started([], [paid('goa', 'aman', 'om', 100, 2, { status: 'undone' })])).toEqual([false, false]);
  });

  it('works each view out once, however many screens ask', () => {
    const v = view([group('goa', [member('goa-aman', 'Aman')])]);
    expect(friendsOf(v)).toBe(friendsOf(v));
    expect(friendsOf({ ...v })).not.toBe(friendsOf(v));
  });
});

describe('a hidden pair', () => {
  const two = pair('two', member('two-aman', 'Aman', 'u-aman'), [spend('two', 'Chai', 100, 'om', ['om', 'aman'], 5)]);
  const goa = group('goa', [member('goa-aman', 'Aman', 'u-aman')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]);

  it('is out of the totals and the page, and still the friend’s', () => {
    const v = view([two, goa], { people: [], kept: [], hidden: ['two'] });
    const friend = only(v);
    expect(friend.totals).toEqual([{ currency: 'INR', net: 300 }]);
    expect(friend.shared.map((s) => s.snapshot.group.id)).toEqual(['goa']);
    expect(friend.hidden.map((s) => s.snapshot.group.id)).toEqual(['two']);
    expect(betweenOf(friend).map((b) => b.id)).toEqual(['goa-Dinner']);
    expect(friendWith(friendsOf(v), 'two')).toBe(friend);
    expect(shownGroups(v).map((g) => g.group.id)).toEqual(['goa']);
  });

  it('takes the friend off the list when it’s all there is', () => {
    const friends = friendsOf(view([two], { people: [], kept: [], hidden: ['two'] }));
    expect(names(friends)).toEqual(['Aman']);
    expect(listOf(friends)).toEqual([]);
  });

  it('hides nothing else: a group in the list of hidden ones stays', () => {
    expect(shownGroups(view([goa], { people: [], kept: [], hidden: ['goa'] }))).toHaveLength(1);
  });
});

describe('ordinaryGroups', () => {
  it('is every group but the pairs', () => {
    const v = view([pair('two', member('two-aman', 'Aman')), group('goa', [member('goa-aman', 'Aman')])]);
    expect(ordinaryGroups(v).map((g) => g.group.id)).toEqual(['goa']);
  });
});

describe('listOf', () => {
  it('puts who there’s something owed with first, each by name', () => {
    const v = view([
      group(
        'goa',
        [member('goa-zoya', 'Zoya'), member('goa-bina', 'Bina'), member('goa-aman', 'Aman'), member('goa-dev', 'dev')],
        [spend('goa', 'Dinner', 600, 'om', ['om', 'zoya'], 2), spend('goa', 'Cab', 600, 'bina', ['om', 'bina'], 2)]
      ),
    ]);
    expect(names(listOf(friendsOf(v)))).toEqual(['Bina', 'Zoya', 'Aman', 'dev']);
    // The order they came in is left as it was: other screens read the same list.
    expect(names(friendsOf(v))).toEqual(['Zoya', 'Bina', 'Aman', 'dev']);
  });

  it('counts debts that cancel out as owed, since they still have to be settled', () => {
    const v = view([
      group('goa', [member('goa-aman', 'Zed', 'u-z'), member('goa-bina', 'Bina')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]),
      group('flat', [member('flat-aman', 'Zed', 'u-z')], [spend('flat', 'Rent', 600, 'aman', ['om', 'aman'], 2)]),
    ]);
    expect(names(listOf(friendsOf(v)))).toEqual(['Zed', 'Bina']);
  });
});

describe('inAll', () => {
  const lent = (id: string, name: string, amount: number, extra: Partial<Group> = {}) =>
    pair(id, member(`${id}-x`, name), [spend(id, 'Chai', Math.abs(amount) * 2, amount > 0 ? 'om' : 'x', ['om', 'x'], 2)], [], extra);
  const of = (groups: GroupSnapshot[]) => inAll(friendsOf(view(groups)));

  it('adds up what’s owed each way, with whoever it’s most with first', () => {
    expect(of([lent('a', 'Aman', 100), lent('b', 'Bob', -250), lent('c', 'Chitra', 400), lent('d', 'Dev', 100)])).toEqual([
      { currency: 'INR', net: 350, owed: 600, owe: 250, from: ['Chitra', 'Aman', 'Dev'], to: ['Bob'] },
    ]);
  });

  it('keeps currencies apart, in the app’s order', () => {
    const [rupees, dollars, ...more] = of([lent('a', 'Aman', 100, { currency: 'USD' }), lent('b', 'Bob', 300)]);
    expect([rupees!.currency, rupees!.net, dollars!.currency, dollars!.net]).toEqual(['INR', 300, 'USD', 100]);
    expect(more).toEqual([]);
  });

  it('counts a friend once, by what the two owe each other in all', () => {
    const goa = group('goa', [member('goa-aman', 'Aman', 'u-aman')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]);
    const flat = group('flat', [member('flat-aman', 'Aman', 'u-aman')], [spend('flat', 'Rent', 200, 'aman', ['om', 'aman'], 3)]);
    expect(of([goa, flat])).toEqual([{ currency: 'INR', net: 200, owed: 200, owe: 0, from: ['Aman'], to: [] }]);
  });

  it('is a line of nothing once it’s all settled, and no line before anything is spent', () => {
    const square = pair('a', member('a-x', 'Aman'), [spend('a', 'Chai', 200, 'om', ['om', 'x'], 2)], [paid('a', 'x', 'om', 100, 3)], { currency: 'USD' });
    expect(of([square])).toEqual([{ currency: 'USD', net: 0, owed: 0, owe: 0, from: [], to: [] }]);
    expect(of([group('goa', [member('goa-aman', 'Aman')])])).toEqual([]);
  });
});

describe('friendWith', () => {
  it('finds a friend by any member they are or by a pair, and never by a group', () => {
    const friends = friendsOf(
      view([
        pair('two', member('two-aman', 'Aman', 'u-aman')),
        group('goa', [member('goa-aman', 'Aman', 'u-aman'), member('goa-priya', 'Priya')]),
      ])
    );
    for (const id of ['two-aman', 'goa-aman', 'two']) expect(friendWith(friends, id)?.name).toBe('Aman');
    expect(friendWith(friends, 'goa-priya')?.name).toBe('Priya');
    expect(friendWith(friends, 'goa')).toBeUndefined();
    expect(friendWith(friends, 'goa-om')).toBeUndefined();
  });
});

describe('friendStill', () => {
  const goa = group('goa', [member('goa-aman', 'Aman', 'u-aman')]);
  const flat = group('flat', [member('flat-aman', 'Aman', 'u-aman'), member('flat-priya', 'Priya')]);
  const been = ['goa-aman', 'flat-aman'];

  it('finds them by who they still are, once the member they were opened by has gone', () => {
    expect(friendWith(friendsOf(view([flat])), 'goa-aman')).toBeUndefined();
    expect(friendStill(friendsOf(view([flat])), 'goa-aman', been)?.id).toBe('flat-aman');
    // While that one is there, it says who, whatever else they had been.
    expect(friendStill(friendsOf(view([goa, flat])), 'flat-priya', [...been, 'flat-priya'])?.name).toBe('Priya');
  });

  it('is nobody once all of them have gone, and never whoever a page was about before', () => {
    expect(friendStill(friendsOf(view([group('gym', [member('gym-zoya', 'Zoya')])])), 'goa-aman', been)).toBeUndefined();
    expect(friendStill(friendsOf(view([flat])), 'gym-zoya', been)).toBeUndefined();
  });
});

describe('toldApart', () => {
  it('names a group only for those who share a name', () => {
    const friends = friendsOf(
      view([
        pair('two', member('two-aman', 'aman')),
        group('goa', [member('goa-aman', 'Aman'), member('goa-priya', 'Priya')]),
        group('flat', [member('flat-aman', 'Aman')]),
      ])
    );
    expect(Object.fromEntries(toldApart(friends))).toEqual({ 'two-aman': 'Just you two', 'goa-aman': 'Goa', 'flat-aman': 'Flat' });
  });

  it('adds what was last spent with each when two are in groups of one name, or in none', () => {
    const friends = friendsOf(
      view([
        pair('one', member('one-zoya', 'Zoya'), [spend('one', 'Movie', 500, 'om', ['om', 'zoya'], 2), spend('one', 'Popcorn', 90, 'zoya', ['om', 'zoya'], 3)]),
        pair('two', member('two-zoya', 'Zoya'), [spend('two', 'Cab', 300, 'om', ['om', 'zoya'], 4)]),
        pair('six', member('six-zoya', 'zoya')),
        group('goa', [member('goa-zoya', 'Zoya')], [spend('goa', 'Villa', 900, 'om', ['om', 'zoya'], 5)]),
      ])
    );
    expect(Object.fromEntries(toldApart(friends))).toEqual({
      'one-zoya': 'Just you two: Popcorn',
      'two-zoya': 'Just you two: Cab',
      // Nothing has been spent with this one.
      'six-zoya': 'Just you two',
      'goa-zoya': 'Goa',
    });
  });

  it('names one the other isn’t in, for two who are in a group together', () => {
    const friends = friendsOf(
      view(
        [
          group('goa', [member('goa-a', 'Priya'), member('goa-b', 'priya')]),
          group('flat', [member('flat-a', 'Priya')]),
        ],
        { people: [['goa-a', 'flat-a'], ['goa-b']], kept: [], hidden: [] }
      )
    );
    expect(friends).toHaveLength(2);
    expect([...toldApart(friends).values()].sort()).toEqual(['Flat', 'Goa']);
  });
});

describe('betweenOf', () => {
  it('has every spend both were in, wherever it was, and what each made one owe the other', () => {
    const friend = friendsOf(
      view([
        pair('two', member('two-aman', 'Aman', 'u-aman'), [spend('two', 'Chai', 100, 'om', ['om', 'aman'], 6)]),
        group(
          'goa',
          [member('goa-aman', 'Aman', 'u-aman'), member('goa-priya', 'Priya')],
          [
            spend('goa', 'Dinner', 900, 'om', ['om', 'aman', 'priya'], 2),
            spend('goa', 'Cab', 300, 'aman', ['om', 'aman', 'priya'], 3),
            spend('goa', 'Beach', 600, 'priya', ['om', 'aman', 'priya'], 4),
            // Not between these two: Aman isn't in the first, nor Om in the second.
            spend('goa', 'Spa', 200, 'om', ['om', 'priya'], 5),
            spend('goa', 'Scooter', 200, 'aman', ['aman', 'priya'], 5),
          ]
        ),
      ])
    )[0]!;
    expect(betweenOf(friend).map((b) => [b.id, b.mine])).toEqual([
      ['two-Chai', 50],
      ['goa-Beach', null],
      ['goa-Cab', -100],
      ['goa-Dinner', 300],
    ]);
  });

  it('counts a spend one of them paid entirely for the other', () => {
    const friend = only(view([group('goa', [member('goa-aman', 'Aman')], [spend('goa', 'Ticket', 500, 'om', ['aman'], 2)])]));
    expect(betweenOf(friend).map((b) => b.mine)).toEqual([500]);
  });

  it('has the payments between them, and leaves out one that was undone or didn’t go through', () => {
    const friend = friendsOf(
      view([
        group(
          'goa',
          [member('goa-aman', 'Aman'), member('goa-priya', 'Priya')],
          [],
          [
            paid('goa', 'aman', 'om', 100, 2),
            paid('goa', 'om', 'aman', 50, 3),
            paid('goa', 'aman', 'priya', 70, 4),
            paid('goa', 'aman', 'om', 20, 5, { status: 'undone' }),
            paid('goa', 'aman', 'om', 30, 6, { status: 'expired', rail: 'invoice' }),
          ]
        ),
      ])
    )[0]!;
    expect(betweenOf(friend).map((b) => [b.id, b.mine])).toEqual([
      ['goa-om-aman-3', -50],
      ['goa-aman-om-2', 100],
    ]);
  });

  it('makes one line of what was settled in several places at once, for what changed hands', () => {
    const friend = only(
      view([
        group('goa', [member('goa-aman', 'Aman', 'u-aman')], [], [paid('goa', 'aman', 'om', 300, 2, { batchId: 'b1', batchOf: 3 })]),
        group('flat', [member('flat-aman', 'Aman', 'u-aman')], [], [paid('flat', 'om', 'aman', 100, 2, { batchId: 'b1', batchOf: 3 }), paid('flat', 'om', 'aman', 40, 3)]),
        group('gym', [member('gym-aman', 'Aman', 'u-aman')], [], [paid('gym', 'aman', 'om', 25, 2, { batchId: 'b1', batchOf: 3, status: 'undone' })]),
      ])
    );
    const lines = betweenOf(friend);
    expect(lines.map((b) => b.mine)).toEqual([-40, 200]);
    const together = lines[1]!;
    expect(together.kind === 'payment' && together.shared.map((s) => s.snapshot.group.name)).toEqual(['Goa', 'Flat']);
    expect(together.kind === 'payment' && together.settlements.map((s) => s.id)).toEqual(['goa-aman-om-2', 'flat-om-aman-2']);
  });

  it('keeps them apart when some of it is where the user can’t see, since what changed hands can’t be told', () => {
    const friend = only(
      view([
        group('goa', [member('goa-aman', 'Aman', 'u-aman')], [], [paid('goa', 'aman', 'om', 300, 2, { batchId: 'b1', batchOf: 3 })]),
        group('flat', [member('flat-aman', 'Aman', 'u-aman')], [], [paid('flat', 'om', 'aman', 100, 2, { batchId: 'b1', batchOf: 3 })]),
      ])
    );
    expect(betweenOf(friend).map((b) => b.mine)).toEqual([-100, 300]);
  });

  it('keeps them apart too when some of it is in what the user has hidden', () => {
    const friend = only(
      view(
        [
          pair('two', member('two-aman', 'Aman', 'u-aman'), [], [paid('two', 'aman', 'om', 50, 2, { batchId: 'b1', batchOf: 3 })]),
          group('goa', [member('goa-aman', 'Aman', 'u-aman')], [], [paid('goa', 'aman', 'om', 300, 2, { batchId: 'b1', batchOf: 3 })]),
          group('flat', [member('flat-aman', 'Aman', 'u-aman')], [], [paid('flat', 'om', 'aman', 100, 2, { batchId: 'b1', batchOf: 3 })]),
        ],
        { people: [], kept: [], hidden: ['two'] }
      )
    );
    expect(betweenOf(friend).map((b) => b.kind === 'payment' && [b.settlements.length, b.mine])).toEqual([[1, -100], [1, 300]]);
  });

  it('puts the later of two in the same instant on top', () => {
    const friend = only(
      view([
        group('goa', [member('goa-aman', 'Aman')], [spend('goa', 'First', 100, 'om', ['om', 'aman'], 2), spend('goa', 'Second', 100, 'om', ['om', 'aman'], 2)]),
      ])
    );
    expect(betweenOf(friend).map((b) => b.id)).toEqual(['goa-Second', 'goa-First']);
  });
});

describe('byPlace', () => {
  it('is a line for each group, and one for whatever is between only the two of them', () => {
    const aman = (id: string) => member(`${id}-aman`, 'Aman', 'u-aman');
    const friend = only(
      view([
        pair('his', aman('his'), [spend('his', 'Samosa', 40, 'aman', ['om', 'aman'], 4)]),
        pair('mine', aman('mine'), [spend('mine', 'Chai', 100, 'om', ['om', 'aman'], 3)]),
        // Two groups can share a name, and are two.
        group('goa', [aman('goa')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)], [], { name: 'Trip' }),
        group('manali', [aman('manali')], [spend('manali', 'Fuel', 200, 'aman', ['om', 'aman'], 1)], [], { name: 'Trip' }),
      ])
    );
    const lines = byPlace(openIn(friend, 'INR'), (x) => x.snapshot.group, (x) => x.net);
    expect(lines.map(({ group: g, amount }) => [placeOf(g), amount])).toEqual([['Trip', 300], ['Trip', -100], ['Just you two', 30]]);
  });
});

describe('settling everything with one friend', () => {
  it('asks for each group’s own debt, whichever way it goes, in one currency', () => {
    const friend = only(
      view([
        group('goa', [member('goa-aman', 'Aman', 'u-aman')], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]),
        group('flat', [member('flat-aman', 'Aman', 'u-aman')], [spend('flat', 'Rent', 1000, 'aman', ['om', 'aman'], 3)]),
        group('nyc', [member('nyc-aman', 'Aman', 'u-aman')], [spend('nyc', 'Pizza', 40, 'aman', ['om', 'aman'], 2)], [], { currency: 'USD' }),
      ])
    );
    expect(debtsToSettle(openIn(friend, 'INR'))).toEqual([
      { groupId: 'goa', fromMemberId: 'goa-aman', toMemberId: 'goa-om', amount: 300 },
      { groupId: 'flat', fromMemberId: 'flat-om', toMemberId: 'flat-aman', amount: 500 },
    ]);
    expect(debtsToSettle(openIn(friend, 'USD'))).toHaveLength(1);
    expect(openIn(friend, 'EUR')).toEqual([]);
  });

  it('asks for their UPI ID where they’re owed, and where they can be seen to have one', () => {
    const places = (gymUpi: boolean) =>
      openIn(
        only(
          view([
            // They have an ID here too, but owe the user: nothing is paid to them for this one.
            group('goa', [{ ...member('goa-aman', 'Aman', 'u-aman'), upi: true }], [spend('goa', 'Dinner', 600, 'om', ['om', 'aman'], 2)]),
            // Only a name in this one, so no ID is known here.
            group('flat', [member('flat-aman', 'Aman')], [spend('flat', 'Rent', 1000, 'aman', ['om', 'aman'], 3)]),
            group('gym', [{ ...member('gym-aman', 'Aman', 'u-aman'), ...(gymUpi ? { upi: true } : {}) }], [spend('gym', 'Pass', 400, 'aman', ['om', 'aman'], 4)]),
          ], { people: [['goa-aman', 'flat-aman', 'gym-aman']], kept: [], hidden: [] })
        ),
        'INR'
      );
    expect(whoToPay(places(true))?.them.id).toBe('gym-aman');
    // With none to be seen, it's still somebody they owe: the sheet says there what to do about it.
    expect(whoToPay(places(false))!.net).toBeLessThan(0);
    expect(whoToPay(places(true).filter((s) => s.net > 0))).toBeUndefined();
  });
});

describe('sameNameQuestion', () => {
  const groups = [
    group('goa', [member('goa-aman', 'Aman', 'u-a'), member('goa-priya', 'Priya')]),
    group('flat', [member('flat-aman', 'aman ')]),
    group('gym', [member('gym-priya', 'Priya'), member('gym-dev', 'Dev')]),
  ];
  const asked = (people: string[][], of = groups) => sameNameQuestion(friendsOf(view(of, { people, kept: [], hidden: [] })), people)?.map((f) => f.id) ?? null;

  it('asks about one name at a time, until each has an answer', () => {
    const friends = friendsOf(view(groups));
    const first = sameNameQuestion(friends)!;
    expect(first.map((f) => f.id)).toEqual(['goa-aman', 'flat-aman']);
    const same = sameNameAnswer(first, true);
    expect(same).toEqual([['goa-aman', 'flat-aman']]);
    expect(asked(same)).toEqual(['goa-priya', 'gym-priya']);
    expect(asked([...same, ['goa-priya'], ['gym-priya']])).toBeNull();
  });

  it('takes “different” for an answer, and doesn’t ask again', () => {
    const different = sameNameAnswer(sameNameQuestion(friendsOf(view(groups)))!, false);
    expect(different).toEqual([['goa-aman'], ['flat-aman']]);
    expect(asked([...different, ['goa-priya'], ['gym-priya']])).toBeNull();
  });

  it('never asks about two in one group: they’re two people', () => {
    expect(asked([], [group('goa', [member('goa-aman', 'Aman'), member('goa-aman2', 'Aman')])])).toBeNull();
  });

  it('leaves out somebody added as someone else of that name, and still asks about the others', () => {
    const more = [pair('two', member('two-aman', 'Aman')), ...groups, group('trek', [member('trek-aman', 'Aman')])];
    const priyas = [['goa-priya'], ['gym-priya']];
    expect(asked([['two-aman'], ...priyas], more)).toEqual(['goa-aman', 'flat-aman', 'trek-aman']);
    // Beside one already told apart, too.
    expect(asked([['two-aman'], ['goa-aman'], ['flat-aman'], ...priyas], more)).toEqual(['goa-aman', 'trek-aman']);
    // With nobody else to ask about, one who is new could be them after all.
    expect(asked([['two-aman'], ...priyas], [more[0]!, group('trek', [member('trek-aman', 'Aman')])])).toEqual(['two-aman', 'trek-aman']);
  });

  it('asks about someone new by a name already told apart, beside the first they could be', () => {
    const more = [...groups, group('office', [member('office-aman', 'Aman')])];
    const people = [['goa-aman'], ['flat-aman'], ['goa-priya'], ['gym-priya']];
    expect(asked(people, more)).toEqual(['goa-aman', 'office-aman']);
    // And beside the next, when it can't be the first: they're in one group.
    const twoInGoa = [group('goa', [member('goa-aman', 'Aman', 'u-a'), member('goa-aman2', 'Aman')]), group('flat', [member('flat-aman', 'Aman')])];
    expect(asked([['goa-aman'], ['flat-aman']], twoInGoa)?.sort()).toEqual(['flat-aman', 'goa-aman2']);
  });
});

describe('couldBe', () => {
  it('is everyone who shares no group with them', () => {
    const friends = friendsOf(
      view([
        group('goa', [member('goa-aman', 'Aman'), member('goa-priya', 'Priya')]),
        group('flat', [member('flat-ak', 'AK'), member('flat-dev', 'Dev')]),
      ])
    );
    const aman = friendWith(friends, 'goa-aman')!;
    expect(names(couldBe(aman, friends))).toEqual(['AK', 'Dev']);
  });
});

describe('what a screen calls a group', () => {
  it('is its name, or for a pair the friend’s, whatever the server named it', () => {
    const v = view([
      pair('two', member('two-aman', 'Aman', 'u-aman')),
      group('goa', [member('goa-aman', 'Aman', 'u-aman')]),
    ]);
    expect(placeName(v, 'goa')).toBe('Goa');
    expect(placeName(v, 'two')).toBe('Aman');
    expect(placeName(v, 'gone')).toBeUndefined();
    expect(placeName(null, 'goa')).toBeUndefined();
  });
});

describe('a server from before friends', () => {
  it('still has friends to show, from their accounts, and keeps nothing said about them', () => {
    const v = view([group('goa', [member('goa-aman', 'Aman', 'u-aman')]), group('flat', [member('flat-aman', 'Aman', 'u-aman')])], undefined);
    delete (v as { friends?: unknown }).friends;
    expect(keepsFriends(v)).toBe(false);
    expect(keepsFriends(null)).toBe(false);
    expect(keepsFriends(view([]))).toBe(true);
    expect(names(friendsOf(v))).toEqual(['Aman']);
  });
});

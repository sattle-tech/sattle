import { describe, expect, it } from 'vitest';

import type { Expense, ExpenseChange, GroupLogEntry, GroupSnapshot, Member, Settlement, SyncView } from '@sattle/core';

import { activityOf, groupRowsOf, withSnapshot } from './views';

const USER = 'u-riya';

const member = (id: string, groupId: string, displayName: string, userId?: string): Member => ({
  id,
  groupId,
  displayName,
  status: userId ? 'joined' : 'ghost',
  ...(userId ? { claimedByUserId: userId } : {}),
});

const expense = (id: string, groupId: string, amount: number, by: string, between: string[], at: string): Expense => ({
  id,
  groupId,
  description: id,
  amount,
  paidByMemberId: by,
  splitMode: 'equal',
  parts: between.map((memberId) => ({ memberId, amount: amount / between.length })),
  createdAt: at,
});

const settlement = (id: string, groupId: string, from: string, to: string, amount: number, at: string, extra: Partial<Settlement> = {}): Settlement => ({
  id,
  groupId,
  fromMemberId: from,
  toMemberId: to,
  amount,
  currency: 'INR',
  rail: 'upi',
  status: 'confirmed',
  createdAt: at,
  updatedAt: at,
  ...extra,
});

function snapshot(
  id: string,
  name: string,
  members: Member[],
  expenses: Expense[],
  settlements: Settlement[] = [],
  log: GroupLogEntry[] = [],
  changes: ExpenseChange[] = []
): GroupSnapshot {
  return {
    group: {
      id,
      name,
      currency: 'INR',
      memberIds: members.map((m) => m.id),
      approveJoins: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      simplifyDebts: false,
    },
    members,
    expenses,
    settlements,
    pendingJoins: [],
    log,
    changes,
  };
}

const view = (groups: GroupSnapshot[]): SyncView => ({
  user: { id: USER, displayName: 'Riya' },
  groups,
  joinRequests: [],
  upiProfile: { upiId: null, onGroupLinks: true },
});

const goaMembers = [member('m-riya', 'g-goa', 'Riya', USER), member('m-om', 'g-goa', 'Om'), member('m-kabir', 'g-goa', 'Kabir')];
const flatMembers = [member('m-riya2', 'g-flat', 'Riya', USER), member('m-yash', 'g-flat', 'Yash')];

describe('activityOf', () => {
  it('puts every group’s expenses and payments in one list, newest first', () => {
    const items = activityOf(
      view([
        snapshot('g-goa', 'Goa', goaMembers, [expense('Dinner', 'g-goa', 300, 'm-riya', ['m-riya', 'm-om', 'm-kabir'], '2026-11-02T10:00:00.000Z')], [
          settlement('s1', 'g-goa', 'm-om', 'm-riya', 100, '2026-11-04T10:00:00.000Z'),
        ]),
        snapshot('g-flat', 'Flat', flatMembers, [expense('Rent', 'g-flat', 2000, 'm-yash', ['m-riya2', 'm-yash'], '2026-11-03T10:00:00.000Z')]),
      ])
    );
    expect(items.map((i) => [i.groupName, i.title])).toEqual([
      ['Goa', 'Om paid you'],
      ['Flat', 'Rent'],
      ['Goa', 'Dinner'],
    ]);
    expect(new Set(items.map((i) => i.id)).size).toBe(3);
  });

  it('says what each did for the user: lent, borrowed, paid, received, or nothing', () => {
    const items = activityOf(
      view([
        snapshot(
          'g-goa',
          'Goa',
          goaMembers,
          [
            expense('Dinner', 'g-goa', 300, 'm-riya', ['m-riya', 'm-om', 'm-kabir'], '2026-11-02T10:00:00.000Z'),
            expense('Cab', 'g-goa', 200, 'm-om', ['m-riya', 'm-om'], '2026-11-02T11:00:00.000Z'),
            expense('Beer', 'g-goa', 100, 'm-om', ['m-om', 'm-kabir'], '2026-11-02T12:00:00.000Z'),
            expense('Coffee', 'g-goa', 150, 'm-riya', ['m-riya'], '2026-11-02T13:00:00.000Z'),
          ],
          [
            settlement('s1', 'g-goa', 'm-riya', 'm-om', 100, '2026-11-03T10:00:00.000Z'),
            settlement('s2', 'g-goa', 'm-kabir', 'm-riya', 100, '2026-11-03T11:00:00.000Z', { rail: 'manual' }),
            settlement('s3', 'g-goa', 'm-kabir', 'm-om', 50, '2026-11-03T12:00:00.000Z'),
          ]
        ),
      ])
    );
    const by = (title: string) => items.find((i) => i.title === title)!;
    expect(by('Dinner')).toMatchObject({ kind: 'expense', detail: 'You paid', mine: 200 });
    expect(by('Cab')).toMatchObject({ detail: 'Om paid', mine: -100 });
    expect(by('Beer').mine).toBeNull();
    expect(by('Coffee')).toMatchObject({ amount: 150, mine: 0 });
    expect(by('You paid Om')).toMatchObject({ kind: 'payment', detail: 'UPI', mine: -100 });
    expect(by('Kabir settled with you')).toMatchObject({ detail: 'Marked as settled', mine: 100 });
    expect(by('Kabir paid Om').mine).toBeNull();
  });

  it('says who did each thing: added an expense, settled a debt, changed the group', () => {
    const items = activityOf(
      view([
        snapshot(
          'g-goa',
          'Goa',
          goaMembers,
          [
            { ...expense('Dinner', 'g-goa', 300, 'm-riya', ['m-riya', 'm-om'], '2026-11-02T10:00:00.000Z'), addedByMemberId: 'm-om' },
            { ...expense('Cab', 'g-goa', 200, 'm-riya', ['m-riya', 'm-om'], '2026-11-02T11:00:00.000Z'), addedByMemberId: 'm-riya' },
          ],
          [
            settlement('s1', 'g-goa', 'm-kabir', 'm-riya', 100, '2026-11-03T10:00:00.000Z', { rail: 'manual', recordedByMemberId: 'm-riya' }),
            settlement('s2', 'g-goa', 'm-om', 'm-kabir', 100, '2026-11-03T11:00:00.000Z', { recordedByMemberId: 'm-kabir' }),
          ],
          [
            { id: '1', groupId: 'g-goa', at: '2026-11-04T10:00:00.000Z', byMemberId: 'm-om', change: { kind: 'simplify_debts', on: true } },
            { id: '2', groupId: 'g-goa', at: '2026-11-04T11:00:00.000Z', byMemberId: 'm-riya', change: { kind: 'renamed', from: 'Goa', to: 'Goa 2026' } },
          ]
        ),
      ])
    );
    const by = (title: string) => items.find((i) => i.title === title)!;
    expect(by('Dinner').detail).toBe('Added by Om · You paid');
    expect(by('Cab').detail).toBe('Added by you');
    expect(by('Kabir settled with you').detail).toBe('Marked as settled by you');
    expect(by('Om paid Kabir').detail).toBe('UPI');
    expect(items.slice(0, 2)).toMatchObject([
      { kind: 'change', title: 'You renamed the group to “Goa 2026”', detail: '', amount: 0, mine: null, groupName: 'Goa' },
      { kind: 'change', title: 'Om turned on Simplify debts', mine: null },
    ]);
  });

  it('keeps an undone payment where it was, marked undone, and lists its undoing as a line of its own', () => {
    const items = activityOf(
      view([
        snapshot('g-goa', 'Goa', goaMembers, [], [
          settlement('s1', 'g-goa', 'm-om', 'm-riya', 100, '2026-11-03T10:00:00.000Z', {
            status: 'undone',
            recordedByMemberId: 'm-om',
            upi: { byPayer: true },
            undone: { byMemberId: 'm-riya', at: '2026-11-04T10:00:00.000Z' },
          }),
          settlement('s2', 'g-goa', 'm-kabir', 'm-om', 50, '2026-11-03T11:00:00.000Z', {
            rail: 'manual',
            status: 'undone',
            viaLink: true,
            undone: { byMemberId: 'm-om', at: '2026-11-04T11:00:00.000Z' },
          }),
        ]),
      ])
    );
    expect(items.map((i) => [i.kind, i.title, i.detail, i.amount, i.mine, i.undone ?? false])).toEqual([
      ['undone', 'Kabir settled with Om', 'Undone by Om', 50, null, false],
      ['undone', 'Om paid you', 'Undone by you', 100, null, false],
      // The payments, still there as they read, but no longer moving anything for the user.
      ['payment', 'Kabir settled with Om', 'Marked as settled on a shared link', 50, null, true],
      ['payment', 'Om paid you', 'UPI', 100, null, true],
    ]);
    expect(items.map((i) => i.at)).toEqual([
      '2026-11-04T11:00:00.000Z',
      '2026-11-04T10:00:00.000Z',
      '2026-11-03T11:00:00.000Z',
      '2026-11-03T10:00:00.000Z',
    ]);
    expect(new Set(items.map((i) => i.id)).size).toBe(4);
  });

  it('says a payment said on a shared link was, since nobody there signed in', () => {
    const items = activityOf(
      view([
        snapshot('g-goa', 'Goa', goaMembers, [], [
          settlement('s1', 'g-goa', 'm-om', 'm-riya', 100, '2026-11-03T10:00:00.000Z', { status: 'manually_confirmed', viaLink: true }),
        ]),
      ])
    );
    expect(items).toMatchObject([{ kind: 'payment', title: 'Om paid you', detail: 'UPI, said on a shared link', mine: 100 }]);
    expect(items[0].undone).toBeUndefined();
  });

  it('reads a group with no log, from a server that keeps none, as one with nothing changed', () => {
    const { log: _none, ...old } = snapshot('g-flat', 'Flat', flatMembers, [
      expense('Rent', 'g-flat', 2000, 'm-yash', ['m-riya2', 'm-yash'], '2026-11-03T10:00:00.000Z'),
    ]);
    const items = activityOf(view([old as GroupSnapshot]));
    expect(items.map((i) => i.title)).toEqual(['Rent']);
  });

  it('lists an edit and a removal as lines of their own, saying who did it, with the expense as it was added', () => {
    const dinner = { ...expense('Dinner', 'g-goa', 30_000, 'm-riya', ['m-riya', 'm-om'], '2026-11-02T10:00:00.000Z'), addedByMemberId: 'm-riya' };
    const supper = { ...dinner, description: 'Supper', amount: 45_000 };
    const cab = { ...expense('Cab', 'g-goa', 20_000, 'm-om', ['m-riya', 'm-om'], '2026-11-02T11:00:00.000Z'), addedByMemberId: 'm-om' };
    const changes: ExpenseChange[] = [
      { id: '1', expenseId: dinner.id, before: dinner, after: supper, byMemberId: 'm-riya', at: '2026-11-03T10:00:00.000Z' },
      // Renamed only: the amount it shows says nothing changed there, so the line doesn't either.
      { id: '2', expenseId: dinner.id, before: supper, after: { ...supper, description: 'Late supper' }, byMemberId: 'm-om', at: '2026-11-03T10:30:00.000Z' },
      { id: '3', expenseId: cab.id, before: cab, byMemberId: 'm-om', at: '2026-11-03T11:00:00.000Z' },
    ];
    const items = activityOf(view([snapshot('g-goa', 'Goa', goaMembers, [{ ...supper, description: 'Late supper' }], [], [], changes)]));
    expect(items.map((i) => [i.kind, i.title, i.detail, i.amount, i.mine])).toEqual([
      ['removed', 'Cab', 'Removed by Om', 20_000, null],
      ['edited', 'Late supper', 'Edited by Om', 45_000, null],
      ['edited', 'Supper', 'Edited by you · was ₹300', 45_000, null],
      // As each was first added, and what that did for the user then.
      ['expense', 'Cab', 'Added by Om', 20_000, -10_000],
      ['expense', 'Dinner', 'Added by you', 30_000, 15_000],
    ]);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it('leaves out payments that didn’t go through, and keeps to the limit', () => {
    const items = activityOf(
      view([
        snapshot('g-flat', 'Flat', flatMembers, [], [
          settlement('s1', 'g-flat', 'm-yash', 'm-riya2', 500, '2026-11-03T10:00:00.000Z', { status: 'failed', rail: 'invoice' }),
          settlement('s2', 'g-flat', 'm-yash', 'm-riya2', 500, '2026-11-03T11:00:00.000Z', { rail: 'invoice' }),
          settlement('s3', 'g-flat', 'm-yash', 'm-riya2', 500, '2026-11-03T12:00:00.000Z', { rail: 'invoice' }),
        ]),
      ]),
      1
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'g-flat:settled-s3', title: 'Yash paid you', detail: 'Lightning' });
  });
});

describe('what the user and a friend share outside any group', () => {
  /** Riya and Om, in Goa as one account each and in a pair of their own. */
  const goa = [member('m-riya', 'g-goa', 'Riya', USER), member('m-om', 'g-goa', 'Om', 'u-om'), member('m-kabir', 'g-goa', 'Kabir')];
  const two = [member('p-riya', 'g-two', 'Riya', USER), member('p-om', 'g-two', 'Om S', 'u-om')];
  const pairOf = (expenses: Expense[] = [], settlements: Settlement[] = [], log: GroupLogEntry[] = []) => {
    const s = snapshot('g-two', 'Riya & Om S', two, expenses, settlements, log);
    return { ...s, group: { ...s.group, pair: true as const } };
  };
  const chai = expense('Chai', 'g-two', 100, 'p-riya', ['p-riya', 'p-om'], '2026-11-05T10:00:00.000Z');

  it('isn’t on the groups list', () => {
    expect(groupRowsOf(view([pairOf([chai]), snapshot('g-goa', 'Goa', goa, [])])).map((r) => r.group.id)).toEqual(['g-goa']);
  });

  it('is in Activity under the friend’s name, opens them, and isn’t called a group', () => {
    const log: GroupLogEntry[] = [
      { id: 'l1', groupId: 'g-two', at: '2026-11-06T10:00:00.000Z', byMemberId: 'p-riya', change: { kind: 'link_made' } },
    ];
    const items = activityOf(view([pairOf([chai], [], log), snapshot('g-goa', 'Goa', goa, [])]));
    expect(items.map((i) => [i.title, i.groupName, i.friendId, i.groupId])).toEqual([
      ['You made the link', 'Om S', 'p-om', 'g-two'],
      ['Chai', 'Om S', 'p-om', 'g-two'],
    ]);
  });

  it('is out of Activity once it’s hidden', () => {
    const v = { ...view([pairOf([chai])]), friends: { people: [], kept: [], hidden: ['g-two'] } };
    expect(activityOf(v)).toEqual([]);
  });

  describe('with several places settled at once', () => {
    const part = (id: string, groupId: string, from: string, to: string, amount: number, extra: Partial<Settlement> = {}) =>
      settlement(id, groupId, from, to, amount, '2026-11-07T10:00:00.000Z', {
        rail: 'manual',
        status: 'manually_confirmed',
        batchId: 'b1',
        batchOf: 2,
        recordedByMemberId: from.startsWith('p') ? 'p-riya' : 'm-riya',
        ...extra,
      });
    const undone = (byMemberId: string, at: string): Partial<Settlement> => ({ status: 'undone', undone: { at, byMemberId } });
    const settled = (goaExtra: Partial<Settlement> = {}, twoExtra: Partial<Settlement> = {}) =>
      activityOf(
        view([
          pairOf([], [part('s2', 'g-two', 'p-om', 'p-riya', 50, twoExtra)]),
          snapshot('g-goa', 'Goa', goa, [], [part('s1', 'g-goa', 'm-riya', 'm-om', 300, goaExtra)]),
        ])
      );

    it('is one line, for what changed hands, and opens the friend', () => {
      expect(settled()).toEqual([
        {
          id: 'b1:settled',
          kind: 'payment',
          groupId: 'g-two',
          groupName: 'Om S',
          friendId: 'p-om',
          currency: 'INR',
          at: '2026-11-07T10:00:00.000Z',
          title: 'You settled with Om S',
          detail: 'Marked as settled by you',
          amount: 250,
          mine: -250,
        },
      ]);
    });

    it('says UPI when what was owed went that way', () => {
      expect(settled({ rail: 'upi' })[0]).toMatchObject({ title: 'You paid Om S', detail: 'UPI', mine: -250 });
    });

    it('is undone as one, and stays where it was, marked so', () => {
      const items = settled(undone('m-om', '2026-11-08T10:00:00.000Z'), undone('p-om', '2026-11-08T10:00:01.000Z'));
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({ id: 'b1:undone', kind: 'undone', at: '2026-11-08T10:00:01.000Z', detail: 'Undone by Om S', amount: 250 });
      expect(items[1]).toMatchObject({ id: 'b1:settled', undone: true, mine: null });
    });

    it('is only marked undone when all of it is', () => {
      const items = settled(undone('m-om', '2026-11-08T10:00:00.000Z'));
      expect(items[0]).toMatchObject({ kind: 'undone', amount: 300 });
      expect(items[1]!.undone).toBeUndefined();
      expect(items[1]!.mine).toBe(-250);
    });

    it('is a line for each when some of it is where they can’t see, since what changed hands can’t be told', () => {
      const items = settled({ batchOf: 3 }, { batchOf: 3 });
      expect(items.map((i) => [i.groupName, i.mine]).sort()).toEqual([['Goa', -300], ['Om S', 50]]);
    });

    it('is the one payment it looks like to someone who only sees it in a group they share', () => {
      const items = activityOf(view([snapshot('g-goa', 'Goa', goa, [], [part('s1', 'g-goa', 'm-riya', 'm-om', 300)])]));
      expect(items.map((i) => [i.title, i.groupName, i.friendId])).toEqual([['You settled with Om', 'Goa', undefined]]);
      // Between two others, in two groups of the user's, it's two: neither is with a friend of theirs alone.
      const theirs = (id: string) =>
        snapshot(`g-${id}`, id, [member(`${id}-riya`, `g-${id}`, 'Riya', USER), member(`${id}-a`, `g-${id}`, 'A'), member(`${id}-b`, `g-${id}`, 'B')], [], [
          part(`s-${id}`, `g-${id}`, `${id}-a`, `${id}-b`, 10, { recordedByMemberId: `${id}-a` }),
        ]);
      expect(activityOf(view([theirs('x'), theirs('y')])).map((i) => i.title)).toEqual(['A settled with B', 'A settled with B']);
    });
  });
});

describe('withSnapshot', () => {
  const made = (id: string, createdAt: string) => {
    const s = snapshot(id, id, [], []);
    return { ...s, group: { ...s.group, createdAt } };
  };
  const v = view([made('new', '2026-11-05T00:00:00.000Z'), made('old', '2026-11-01T00:00:00.000Z')]);
  const order = (x: SyncView) => x.groups.map((g) => g.group.id);

  it('puts a group in where the server lists it, newest made first', () => {
    expect(order(withSnapshot(v, made('newest', '2026-11-09T00:00:00.000Z')))).toEqual(['newest', 'new', 'old']);
    expect(order(withSnapshot(v, made('middle', '2026-11-03T00:00:00.000Z')))).toEqual(['new', 'middle', 'old']);
    expect(order(withSnapshot(v, made('oldest', '2026-10-01T00:00:00.000Z')))).toEqual(['new', 'old', 'oldest']);
  });

  it('leaves one that’s there as it is', () => {
    expect(withSnapshot(v, made('old', '2026-11-20T00:00:00.000Z'))).toBe(v);
  });
});

import { describe, expect, it } from 'vitest';

import type { SyncView } from '@sattle/core';

import { MockClient } from '../client/MockClient';
import { catalogsOf, debtToPay } from './catalogs';

const viewOf = async (c: MockClient) => {
  const answer = await c.sync();
  if (answer.unchanged) throw new Error('expected a whole view');
  const { version: _, ...view } = answer;
  return view as SyncView;
};

describe('Siri’s catalogs', () => {
  it('lists the groups, with who else is in each, and the default group marked', async () => {
    const c = new MockClient({ latencyMs: 0 });
    await c.setDefaultGroup('g-flat');
    const { groups } = catalogsOf(await viewOf(c));
    expect(groups).toEqual([
      { id: 'g-goa', title: 'Goa trip', subtitle: 'With Om, Aman and Priya' },
      { id: 'g-flat', title: 'Flat 4B', subtitle: 'Default group · With Om and Priya' },
    ]);
  });

  it('lists each person once by name, whatever groups they’re in, and never the user', async () => {
    const c = new MockClient({ latencyMs: 0 });
    const { people } = catalogsOf(await viewOf(c));
    expect(people).toEqual([
      { id: 'om', title: 'Om', subtitle: 'In Goa trip and Flat 4B' },
      { id: 'aman', title: 'Aman', subtitle: 'In Goa trip' },
      { id: 'priya', title: 'Priya', subtitle: 'In Goa trip and Flat 4B' },
    ]);
  });

  it('gives a first name as another name for someone with two', async () => {
    const c = new MockClient({ latencyMs: 0 });
    await c.addMember('g-goa', 'Kabir Singh');
    const { people } = catalogsOf(await viewOf(c));
    expect(people.find((p) => p.id === 'kabir singh')).toEqual({
      id: 'kabir singh',
      title: 'Kabir Singh',
      subtitle: 'In Goa trip',
      synonyms: ['Kabir'],
    });
  });
});

describe('what the user and one friend share outside any group', () => {
  it('is no group to Siri, and the friend is still someone to name', async () => {
    const c = new MockClient({ latencyMs: 0 });
    await c.openPair({ memberId: 'm-goa-aman', currency: 'INR' });
    const { pair } = await c.openPair({ name: 'Kabir', currency: 'INR' });
    const view = await viewOf(c);
    const { groups, people } = catalogsOf(view);
    expect(groups.map((g) => g.id)).toEqual(['g-goa', 'g-flat']);
    expect(people.find((p) => p.id === 'aman')?.subtitle).toBe('In Goa trip');
    expect(people.find((p) => p.id === 'kabir')?.subtitle).toBe('Just you two');
    // Out of the user's sight, it's out of Siri's too.
    await c.hidePair(pair.group.id, true);
    expect(catalogsOf(await viewOf(c)).people.some((p) => p.id === 'kabir')).toBe(false);
  });
});

describe('debtToPay', () => {
  it('finds what the user owes someone, by name, and nothing for someone owed nothing', async () => {
    const view = await viewOf(new MockClient({ latencyMs: 0 }));
    const owed = debtToPay(view, 'aman');
    expect(owed?.snapshot.group.id).toBe('g-goa');
    expect(owed?.debt.fromMemberId).toBe('m-goa-yash');
    expect(debtToPay(view, 'Rohan')).toBeUndefined();
  });

  it('knows what’s owed outside any group, unless the user has hidden it', async () => {
    const c = new MockClient({ latencyMs: 0 });
    const { pair } = await c.openPair({ name: 'Kabir', currency: 'INR' });
    const [me, kabir] = pair.group.memberIds as [string, string];
    await c.addExpense({
      groupId: pair.group.id,
      description: 'Movie',
      amount: 50_000,
      paidByMemberId: kabir,
      splitMode: 'equal',
      parts: [{ memberId: me }, { memberId: kabir }],
    });
    expect(debtToPay(await viewOf(c), 'Kabir')?.debt).toMatchObject({ groupId: pair.group.id, amount: 25_000 });
    await c.hidePair(pair.group.id, true);
    expect(debtToPay(await viewOf(c), 'Kabir')).toBeUndefined();
  });
});

describe('MockClient default group', () => {
  it('is set, cleared, and only one of the user’s groups', async () => {
    const c = new MockClient({ latencyMs: 0 });
    expect((await viewOf(c)).defaultGroupId).toBeNull();
    expect(await c.setDefaultGroup('g-goa')).toEqual({ groupId: 'g-goa' });
    expect((await viewOf(c)).defaultGroupId).toBe('g-goa');
    expect(await c.setDefaultGroup(null)).toEqual({ groupId: null });
    await expect(c.setDefaultGroup('g-nope')).rejects.toMatchObject({ code: 'not_found' });
  });
});

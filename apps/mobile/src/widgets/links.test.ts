import { describe, expect, it } from 'vitest';

import type { GroupSnapshot } from '@sattle/core';

import { askedBy, groupsFor } from './links';

describe('What a link asks for', () => {
  it('is to read the bill that was shared, from either kind of phone', () => {
    expect(askedBy('sattle://shared-bill')).toBe('sharedBill');
    expect(askedBy('file:///private/var/mobile/Containers/Data/Application/1/Documents/Inbox/Bill%20(2).pdf')).toBe('sharedBill');
  });

  it('is known for each widget’s', () => {
    expect(askedBy('sattle://add-expense')).toBe('addExpense');
    expect(askedBy('sattle://scan-bill')).toBe('scanBill');
    // As a phone may hand it over.
    expect(askedBy('sattle://scan-bill/')).toBe('scanBill');
  });

  it('is nothing for any other link, and for none', () => {
    for (const url of ['https://example.test/g/abcdefgh', 'sattle://', 'sattle://add-expense/42', 'https://example.test/add-expense', '', null, undefined]) {
      expect(askedBy(url)).toBeNull();
    }
  });
});

describe('The groups it could be for', () => {
  const group = (name: string, currency: string, createdAt: string, ...spentAt: string[]) =>
    ({ group: { id: name, name, currency, createdAt }, expenses: spentAt.map((at) => ({ createdAt: at })) }) as unknown as GroupSnapshot;
  const groups = [
    group('Flat', 'INR', '2026-01-05T10:00:00.000Z', '2026-02-01T10:00:00.000Z', '2026-12-20T10:00:00.000Z'),
    group('Trip', 'INR', '2026-12-21T10:00:00.000Z'),
    group('Office', 'USD', '2026-11-01T10:00:00.000Z', '2026-12-22T10:00:00.000Z'),
    group('Old', 'INR', '2025-03-01T10:00:00.000Z'),
  ];
  const names = (list: GroupSnapshot[]) => list.map((g) => g.group.name);

  it('start with the one used last: spent in, or made', () => {
    expect(names(groupsFor('addExpense', groups))).toEqual(['Office', 'Trip', 'Flat', 'Old']);
    expect(names(groupsFor('history', groups))).toEqual(['Office', 'Trip', 'Flat', 'Old']);
  });

  it('are only those in rupees for a bill', () => {
    expect(names(groupsFor('scanBill', groups))).toEqual(['Trip', 'Flat', 'Old']);
    expect(names(groupsFor('sharedBill', groups))).toEqual(['Trip', 'Flat', 'Old']);
  });

  it('leave out what two friends share, which is never shown as a group', () => {
    const pair = group('Om & Aman', 'INR', '2026-12-24T10:00:00.000Z', '2026-12-25T10:00:00.000Z');
    pair.group.pair = true;
    for (const ask of ['addExpense', 'scanBill', 'sharedBill'] as const) {
      expect(names(groupsFor(ask, [pair, ...groups]))).toEqual(names(groupsFor(ask, groups)));
      expect(groupsFor(ask, [pair])).toEqual([]);
    }
  });

  it('leave the app’s own list in its order', () => {
    groupsFor('addExpense', groups);
    expect(names(groups)).toEqual(['Flat', 'Trip', 'Office', 'Old']);
  });
});

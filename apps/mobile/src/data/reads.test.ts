import { describe, expect, it } from 'vitest';

import { SattleError } from '@sattle/core';

import type { SattleClient } from '../client/SattleClient';
import { AppData } from './AppData';
import { isJoinView, JOIN_VIEW_KEY, readNow, reads, recent, warm } from './reads';

/** A client that answers each read with its own name and arguments, and counts the asking. */
function namingClient() {
  const asked: string[] = [];
  const client = new Proxy(
    {},
    {
      get: (_target, method: string) => (...args: unknown[]) => {
        asked.push(method);
        return Promise.resolve({ method, args });
      },
    }
  ) as unknown as SattleClient;
  return { client, asked };
}

describe('the reads the sync doesn’t carry', () => {
  it('each asks the client for the one thing it names', async () => {
    const { client } = namingClient();
    const said = async (read: { read: (c: SattleClient) => Promise<unknown> }) => await read.read(client);
    expect(await said(reads.history('g1'))).toEqual({ method: 'getHistory', args: ['g1'] });
    expect(await said(reads.groupLink('g1'))).toEqual({ method: 'getGroupLink', args: ['g1'] });
    expect(await said(reads.upiOnGroupLink('g1'))).toEqual({ method: 'getUpiOnGroupLink', args: ['g1'] });
    expect(await said(reads.ledgerBackup('g1'))).toEqual({ method: 'getLedgerBackup', args: ['g1'] });
    expect(await said(reads.upiPayee('g1', 'm2'))).toEqual({ method: 'getUpiPayee', args: ['g1', 'm2'] });
    expect(await said(reads.joinView('tok'))).toEqual({ method: 'getJoinView', args: ['tok'] });
    expect(await said(reads.groupPage('tok'))).toEqual({ method: 'getGroupGuestView', args: ['tok'] });
    expect(await said(reads.joinedGroup('tok'))).toEqual({ method: 'getJoinedGroup', args: ['tok'] });
    expect(await said(reads.wallet())).toEqual({ method: 'getWalletConnection', args: [] });
    expect(await said(reads.receiveAddress())).toEqual({ method: 'getReceiveAddress', args: [] });
    expect(await said(reads.upiId())).toEqual({ method: 'getUpiId', args: [] });
  });

  it('are kept under names no two share', () => {
    const keys = [
      reads.history('g1'),
      reads.groupLink('g1'),
      reads.upiOnGroupLink('g1'),
      reads.ledgerBackup('g1'),
      reads.upiPayee('g1', 'm2'),
      reads.upiPayee('g1', 'm3'),
      reads.joinView('tok'),
      reads.groupPage('tok'),
      reads.joinedGroup('tok'),
      reads.wallet(),
      reads.receiveAddress(),
      reads.upiId(),
    ].map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('are kept on the device only when they are the account’s own and open nothing', () => {
    const saved = (r: { save?: boolean }) => r.save === true;
    // The account's own settings, and what has happened in its groups.
    expect([reads.history('g'), reads.upiOnGroupLink('g'), reads.wallet(), reads.receiveAddress(), reads.upiId()].every(saved)).toBe(true);
    // A key to a group, someone else's UPI ID, or anything a link's token names: memory only.
    const memoryOnly = [
      reads.groupLink('g'),
      reads.ledgerBackup('g'),
      reads.upiPayee('g', 'm'),
      reads.joinView('t'),
      reads.groupPage('t'),
      reads.joinedGroup('t'),
    ];
    expect(memoryOnly.some(saved)).toBe(false);
  });

  it('a join view is kept under the name a page carries it over a page load by', () => {
    expect(reads.joinView('tok').key).toBe(`${JOIN_VIEW_KEY}tok`);
  });
});

describe('warm, recent and readNow', () => {
  it('reads ahead once, and the screen opens on it while it’s recent', async () => {
    let t = 1_000_000;
    const { client, asked } = namingClient();
    const data = new AppData(client, { now: () => t });
    const read = reads.joinView('tok');
    await warm(data, client, read, 30_000);
    await warm(data, client, read, 30_000);
    expect(asked).toEqual(['getJoinView']);

    expect(recent(data, read, 60_000, t)?.value).toEqual({ method: 'getJoinView', args: ['tok'] });
    t += 60_000;
    expect(recent(data, read, 60_000, t)).toBeUndefined();
    data.dispose();
  });

  it('readNow asks whatever is kept, waits on a read ahead still on its way, and throws what it throws', async () => {
    const calls: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
    const client = {
      getUpiPayee: () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
    } as unknown as SattleClient;
    const data = new AppData(client);
    const read = reads.upiPayee('g1', 'm2');
    data.remember(read.key, { upiId: 'old@upi', name: 'Om' });

    const now = readNow(data, client, read);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve({ upiId: 'new@upi', name: 'Om' });
    expect(await now).toEqual({ upiId: 'new@upi', name: 'Om' });
    expect(data.recall(read.key)?.value).toEqual({ upiId: 'new@upi', name: 'Om' });

    void warm(data, client, read);
    const waiting = readNow(data, client, read);
    expect(calls).toHaveLength(2);
    calls[1]!.reject(new SattleError('conflict', 'You don’t owe Om anything right now.'));
    await expect(waiting).rejects.toThrow('You don’t owe Om anything right now.');
    data.dispose();
  });
});

describe('isJoinView', () => {
  const view = {
    groupName: 'Goa trip',
    currency: 'INR',
    approveJoins: false,
    members: [{ ref: 'r1', name: 'Priya' }, { ref: 'r2', name: 'Aman', joined: true }],
  };

  it('takes what the server answers', () => {
    expect(isJoinView(view)).toBe(true);
    expect(isJoinView({ ...view, members: [] })).toBe(true);
  });

  it('refuses anything a screen couldn’t draw', () => {
    expect(isJoinView(null)).toBe(false);
    expect(isJoinView('Goa trip')).toBe(false);
    expect(isJoinView([])).toBe(false);
    expect(isJoinView({})).toBe(false);
    expect(isJoinView({ ...view, groupName: undefined })).toBe(false);
    expect(isJoinView({ ...view, currency: 7 })).toBe(false);
    expect(isJoinView({ ...view, approveJoins: 'no' })).toBe(false);
    expect(isJoinView({ ...view, members: null })).toBe(false);
    expect(isJoinView({ ...view, members: [{ ref: 'r1' }] })).toBe(false);
    expect(isJoinView({ ...view, members: [null] })).toBe(false);
    expect(isJoinView({ ...view, members: ['Priya'] })).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SattleError, type Expense, type ExpenseInput, type Group, type GroupSnapshot, type Member, type SyncAnswer, type SyncView } from '@sattle/core';

import type { SattleClient } from '../client/SattleClient';
import { AppData, tokenFingerprint, type SavedPart, type SavedStore } from './AppData';
import { isLocalId, marksFor, unsavedIn } from './changes';
import { groupViewOf } from './views';

// -- a server the test answers by hand -------------------------------------------

interface Pending<T> {
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function fakeClient() {
  const syncs: Array<Pending<SyncAnswer> & { version?: string; groups?: readonly string[] }> = [];
  const writes: Array<Pending<unknown> & { kind: 'add' | 'edit' | 'delete'; key?: string; args: unknown[] }> = [];
  const client = {
    sync: (version?: string, groups?: readonly string[]) =>
      new Promise<SyncAnswer>((resolve, reject) => syncs.push({ version, groups, resolve, reject })),
    addExpense: (input: ExpenseInput, key?: string) =>
      new Promise((resolve, reject) => writes.push({ kind: 'add', key, args: [input], resolve, reject })),
    updateExpense: (id: string, input: ExpenseInput, key?: string) =>
      new Promise((resolve, reject) => writes.push({ kind: 'edit', key, args: [id, input], resolve, reject })),
    deleteExpense: (groupId: string, id: string, key?: string) =>
      new Promise((resolve, reject) => writes.push({ kind: 'delete', key, args: [groupId, id], resolve, reject })),
  } as unknown as SattleClient;
  return { client, syncs, writes };
}

/** Lets every promise chain that can move, move. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A store in memory. `text` is both parts as one string, or null when neither is kept. */
function memoryStore(copy: string | null = null) {
  const parts: Record<SavedPart, string | null> = { copy, changes: null };
  const writes: Record<SavedPart, number> = { copy: 0, changes: 0 };
  const store: SavedStore & { parts: typeof parts; writes: typeof writes; readonly text: string | null } = {
    parts,
    writes,
    get text() {
      return parts.copy === null && parts.changes === null ? null : `${parts.copy}\n${parts.changes}`;
    },
    read: (part) => parts[part],
    write: (part, t) => {
      parts[part] = t;
      writes[part]++;
    },
    clear: () => {
      parts.copy = null;
      parts.changes = null;
    },
  };
  return store;
}

// -- a small world: Riya, in two groups ------------------------------------------

const riya = { id: 'u-riya', displayName: 'Riya' };
const member = (id: string, groupId: string, displayName: string, userId?: string): Member => ({
  id,
  groupId,
  displayName,
  status: userId ? 'joined' : 'ghost',
  ...(userId ? { claimedByUserId: userId } : {}),
});
const group = (id: string, name: string, memberIds: string[]): Group => ({
  id,
  name,
  currency: 'INR',
  memberIds,
  approveJoins: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  simplifyDebts: false,
});
const expense = (id: string, groupId: string, amount: number, by: string, between: string[], description = id): Expense => ({
  id,
  groupId,
  description,
  amount,
  paidByMemberId: by,
  splitMode: 'equal',
  parts: between.map((memberId, i) => ({
    memberId,
    amount: Math.floor(amount / between.length) + (i < amount % between.length ? 1 : 0),
  })),
  createdAt: '2026-11-02T10:00:00.000Z',
});

function goa(expenses: Expense[] = []): GroupSnapshot {
  return {
    group: group('g-goa', 'Goa', ['m-riya', 'm-om']),
    members: [member('m-riya', 'g-goa', 'Riya', riya.id), member('m-om', 'g-goa', 'Om')],
    expenses,
    settlements: [],
    pendingJoins: [],
    log: [],
    changes: [],
  };
}
function flat(expenses: Expense[] = []): GroupSnapshot {
  return {
    group: group('g-flat', 'Flat', ['m-riya2', 'm-yash']),
    members: [member('m-riya2', 'g-flat', 'Riya', riya.id), member('m-yash', 'g-flat', 'Yash')],
    expenses,
    settlements: [],
    pendingJoins: [],
    log: [],
    changes: [],
  };
}
const world = (groups: GroupSnapshot[] = [goa(), flat()]): SyncView => ({
  user: riya,
  groups,
  joinRequests: [],
  upiProfile: { upiId: null, onGroupLinks: true },
});
/** What the server answers: the view, and a version that changes with it. */
const answer = (view: SyncView): SyncAnswer => ({ version: `v${JSON.stringify(view).length}-${view.groups.map((g) => g.expenses.length).join('.')}`, ...view });

const dinner: ExpenseInput = {
  groupId: 'g-goa',
  description: 'Dinner',
  amount: 900,
  paidByMemberId: 'm-riya',
  splitMode: 'equal',
  parts: [{ memberId: 'm-riya' }, { memberId: 'm-om' }],
};

/** An AppData that has had its first sync answered with `view`. */
async function synced(view: SyncView = world(), opts: ConstructorParameters<typeof AppData>[1] = {}) {
  const server = fakeClient();
  const data = new AppData(server.client, opts);
  const first = data.sync();
  server.syncs[0]!.resolve(answer(view));
  await first;
  return { data, ...server };
}

const expensesOf = (data: AppData, groupId = 'g-goa') =>
  data.getView()!.groups.find((g) => g.group.id === groupId)!.expenses;

let disposers: AppData[] = [];
const track = (data: AppData) => (disposers.push(data), data);
afterEach(() => {
  for (const d of disposers) d.dispose();
  disposers = [];
  vi.useRealTimers();
});

// -- syncing ------------------------------------------------------------------------

describe('syncing', () => {
  it('shows nothing before the first answer, then what the server said', async () => {
    const { client, syncs } = fakeClient();
    const data = track(new AppData(client));
    expect(data.getView()).toBeNull();
    const done = data.sync();
    expect(data.getStatus().syncing).toBe(true);
    syncs[0]!.resolve(answer(world()));
    await done;
    expect(data.getView()!.groups.map((g) => g.group.name)).toEqual(['Goa', 'Flat']);
    expect(data.getStatus()).toMatchObject({ syncing: false, error: null });
    expect(data.getStatus().syncedAt).not.toBeNull();
  });

  it('asks with the version it has, and keeps the very same view when nothing changed', async () => {
    const t = await synced();
    track(t.data);
    const before = t.data.getView();
    const again = t.data.sync();
    expect(t.syncs[1]!.version).toBe(answer(world()).version);
    t.syncs[1]!.resolve({ version: t.syncs[1]!.version!, unchanged: true });
    await again;
    expect(t.data.getView()).toBe(before);
  });

  it('keeps each group that didn’t change as the object it was, so what shows it isn’t drawn again', async () => {
    const t = await synced();
    track(t.data);
    const [goaBefore, flatBefore] = t.data.getView()!.groups;
    const again = t.data.sync();
    t.syncs[1]!.resolve(answer(world([goa(), flat([expense('e-rent', 'g-flat', 1000, 'm-yash', ['m-riya2', 'm-yash'])])])));
    await again;
    const [goaAfter, flatAfter] = t.data.getView()!.groups;
    expect(goaAfter).toBe(goaBefore);
    expect(flatAfter).not.toBe(flatBefore);
    expect(flatAfter!.expenses).toHaveLength(1);
  });

  it('asked again while one is on its way, runs one more after it, for everything asked since', async () => {
    const t = await synced();
    track(t.data);
    const a = t.data.sync(['g-goa']);
    const b = t.data.sync(['g-flat']);
    const c = t.data.sync(['g-goa']);
    expect(t.syncs).toHaveLength(2);
    t.syncs[1]!.resolve({ version: 'x', unchanged: true });
    await a;
    await settle();
    expect(t.syncs).toHaveLength(3);
    expect([...t.syncs[2]!.groups!].sort()).toEqual(['g-flat', 'g-goa']);
    t.syncs[2]!.resolve({ version: 'y', unchanged: true });
    await Promise.all([b, c]);
  });

  it('for some groups only, changes those and leaves the rest as they were', async () => {
    const t = await synced();
    track(t.data);
    const flatBefore = t.data.getView()!.groups[1];
    const scoped = t.data.sync(['g-goa']);
    expect(t.syncs[1]!.groups).toEqual(['g-goa']);
    // Answered for Goa alone, with a new spend in it.
    const goaNow = goa([expense('e-1', 'g-goa', 500, 'm-om', ['m-riya', 'm-om'])]);
    t.syncs[1]!.resolve(answer({ ...world([goaNow]) }));
    await scoped;
    const groups = t.data.getView()!.groups;
    expect(groups.map((g) => g.group.id)).toEqual(['g-goa', 'g-flat']);
    expect(groups[0]!.expenses.map((e) => e.id)).toEqual(['e-1']);
    expect(groups[1]).toBe(flatBefore);
  });

  it('drops a group asked for that the answer left out: the user isn’t in it any more', async () => {
    const t = await synced();
    track(t.data);
    const scoped = t.data.sync(['g-goa']);
    t.syncs[1]!.resolve(answer(world([])));
    await scoped;
    expect(t.data.getView()!.groups.map((g) => g.group.id)).toEqual(['g-flat']);
  });

  it('keeps what it has when a sync fails, and says why', async () => {
    const t = await synced();
    track(t.data);
    const before = t.data.getView();
    const again = t.data.sync();
    t.syncs[1]!.reject(new SattleError('network', 'Couldn’t reach the server.'));
    await again;
    expect(t.data.getView()).toBe(before);
    expect(t.data.getStatus().error?.code).toBe('network');
  });

  it('stops, and says so once, when the server doesn’t know the token at the first sync', async () => {
    const onSignedOut = vi.fn();
    const { client, syncs } = fakeClient();
    const data = new AppData(client, { onSignedOut });
    const first = data.sync();
    syncs[0]!.reject(new SattleError('unauthorized', 'Sign in again.'));
    expect(await first).toBe(false);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(await data.sync()).toBe(false);
    expect(syncs).toHaveLength(1);
  });

  it('turned away after a sync has worked, says so, and doesn’t sign the device out: the next launch checks', async () => {
    const onSignedOut = vi.fn();
    const t = await synced(world(), { onSignedOut });
    track(t.data);
    const again = t.data.sync();
    t.syncs[1]!.reject(new SattleError('unauthorized', 'Sign in again.'));
    await again;
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(t.data.getStatus().error?.code).toBe('unauthorized');
    expect(t.data.getView()).not.toBeNull();
  });

  it('isn’t signed out by a refusal while its key is being replaced', async () => {
    const onSignedOut = vi.fn();
    const { client, syncs } = fakeClient();
    const data = track(new AppData(client, { onSignedOut }));
    const release = data.holdSignOut();
    const first = data.sync();
    syncs[0]!.reject(new SattleError('unauthorized', 'This sign-in key was replaced.'));
    await first;
    release();
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

// -- keeping current ----------------------------------------------------------------

describe('keeping current', () => {
  beforeEach(() => vi.useFakeTimers());

  it('checks every few seconds while a screen asks, only while the app is in front', async () => {
    const t = await synced();
    track(t.data);
    const stop = t.data.keepCurrent(4000, 'g-goa');
    await vi.advanceTimersByTimeAsync(3999);
    expect(t.syncs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.syncs).toHaveLength(2);
    // For the one group the screen shows.
    expect(t.syncs[1]!.groups).toEqual(['g-goa']);
    t.syncs[1]!.resolve({ version: 'v', unchanged: true });
    await vi.advanceTimersByTimeAsync(0);

    t.data.setActive(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.syncs).toHaveLength(2);
    // Back in front: at once, then on the beat again.
    t.data.setActive(true);
    expect(t.syncs).toHaveLength(3);
    t.syncs[2]!.resolve({ version: 'v', unchanged: true });
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.syncs).toHaveLength(4);
    stop();
    t.syncs[3]!.resolve({ version: 'v', unchanged: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.syncs).toHaveLength(4);
  });

  it('covers what was asked for less often only once its own time is up', async () => {
    const t = await synced();
    track(t.data);
    // A friend's page: the groups the two share every few seconds, and everything now and then.
    const shared = ['g-goa', 'g-flat'];
    for (const id of shared) t.data.keepCurrent(4000, id);
    const stop = t.data.keepCurrent(15_000);
    /** What the next check asks for, answered as nothing new. */
    const next = async () => {
      const n = t.syncs.length;
      await vi.advanceTimersByTimeAsync(4000);
      expect(t.syncs).toHaveLength(n + 1);
      t.syncs[n]!.resolve({ version: 'v', unchanged: true });
      await vi.advanceTimersByTimeAsync(0);
      return t.syncs[n]!.groups;
    };
    const everything = undefined;
    for (const asked of [shared, shared, shared, everything, shared, shared, shared, everything, shared]) {
      expect(await next()).toEqual(asked);
    }
    // Each of the two was answered for, so opening its own screen now has nothing to catch up with.
    expect(shared.map((id) => t.data.isFresh(2000, id))).toEqual([true, true]);
    expect(t.data.isFresh(2000)).toBe(false);

    // Back in front, it's all of it at once.
    t.data.setActive(false);
    t.data.setActive(true);
    expect(t.syncs[t.syncs.length - 1]!.groups).toEqual(everything);
    t.syncs[t.syncs.length - 1]!.resolve({ version: 'v', unchanged: true });
    await vi.advanceTimersByTimeAsync(0);

    // And once nobody asks for everything, only the two.
    stop();
    for (let i = 0; i < 5; i++) expect(await next()).toEqual(shared);
  });

  it('waits longer after each failure, up to half a minute', async () => {
    const t = await synced();
    track(t.data);
    t.data.keepCurrent(4000);
    const at: number[] = [];
    for (let i = 0; i < 6; i++) {
      const before = t.syncs.length;
      const started = Date.now();
      while (t.syncs.length === before) await vi.advanceTimersByTimeAsync(500);
      at.push(Date.now() - started);
      t.syncs[t.syncs.length - 1]!.reject(new SattleError('network', 'offline'));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(at).toEqual([4000, 8000, 16000, 30000, 30000, 30000]);
  });
});

// -- the user's own changes -----------------------------------------------------------

describe('an added expense', () => {
  it('shows at once, counted in the balances, before the server has answered', async () => {
    const t = await synced();
    track(t.data);
    const id = t.data.addExpense(dinner);
    expect(isLocalId(id)).toBe(true);
    const shown = expensesOf(t.data);
    expect(shown.map((e) => e.description)).toEqual(['Dinner']);
    expect(shown[0]!.parts).toEqual([
      { memberId: 'm-riya', amount: 450 },
      { memberId: 'm-om', amount: 450 },
    ]);
    expect(groupViewOf(t.data.getView()!, 'g-goa')!.myNet).toBe(450);
    expect(marksFor('g-goa', t.data.getChanges()).get(id)).toEqual({ state: 'sending' });
    expect(t.writes[0]).toMatchObject({ kind: 'add', args: [dinner] });
  });

  it('is never shown twice, whichever answer comes first', async () => {
    const t = await synced();
    track(t.data);
    t.data.addExpense(dinner);
    const real = expense('e-dinner', 'g-goa', 900, 'm-riya', ['m-riya', 'm-om'], 'Dinner');

    // A sync that already has it, under its real id, while the add is still on its way: not used.
    const early = t.data.sync();
    t.syncs[1]!.resolve(answer(world([goa([real]), flat()])));
    await early;
    expect(expensesOf(t.data).map((e) => e.description)).toEqual(['Dinner']);

    // The add's own answer: the real one takes the draft's place.
    t.writes[0]!.resolve(real);
    await settle();
    expect(expensesOf(t.data).map((e) => e.id)).toEqual(['e-dinner']);
    expect(marksFor('g-goa', t.data.getChanges()).size).toBe(0);

    // The sync that answer started has it too, and the change goes.
    expect(t.syncs).toHaveLength(3);
    t.syncs[2]!.resolve(answer(world([goa([real]), flat()])));
    await settle();
    expect(expensesOf(t.data).map((e) => e.id)).toEqual(['e-dinner']);
    expect(t.data.getChanges()).toEqual([]);
  });

  it('stays through a sync that left before the server had it', async () => {
    const t = await synced();
    track(t.data);
    t.data.addExpense(dinner);
    const real = expense('e-dinner', 'g-goa', 900, 'm-riya', ['m-riya', 'm-om'], 'Dinner');
    const slow = t.data.sync(['g-flat']);
    t.writes[0]!.resolve(real);
    await settle();
    // Answered after the add was, but asked before: it can't know of it, and doesn't take it away.
    t.syncs[1]!.resolve(answer(world([flat()])));
    await slow;
    expect(expensesOf(t.data).map((e) => e.id)).toEqual(['e-dinner']);
    expect(t.data.getChanges()).toHaveLength(1);
  });

  it('that the server refused shows as not saved, counts in nothing, and can be tried again or let go', async () => {
    const t = await synced();
    track(t.data);
    const id = t.data.addExpense(dinner);
    t.writes[0]!.reject(new SattleError('invalid_expense', 'Someone in that split isn’t in this group.'));
    await settle();
    expect(expensesOf(t.data)).toEqual([]);
    const g = t.data.getView()!.groups[0]!;
    const unsaved = unsavedIn(t.data.getChanges(), g, riya.id);
    expect(unsaved.map((u) => [u.expense.description, u.reason])).toEqual([['Dinner', 'Someone in that split isn’t in this group.']]);
    expect(groupViewOf(t.data.getView()!, 'g-goa')!.myNet).toBe(0);

    const firstKey = t.writes[0]!.key;
    t.data.retry(id);
    expect(t.writes[1]).toMatchObject({ kind: 'add', key: firstKey });
    t.writes[1]!.reject(new SattleError('invalid_expense', 'Still no.'));
    await settle();
    t.data.discard(id);
    expect(t.data.getChanges()).toEqual([]);
  });

  it('that couldn’t get there goes again with the same key once a sync works', async () => {
    const t = await synced();
    track(t.data);
    t.data.addExpense(dinner);
    t.writes[0]!.reject(new SattleError('network', 'offline'));
    await settle();
    expect(t.data.getChanges()[0]).toMatchObject({ state: 'failed', error: { retry: true } });
    // Not until the backoff is over.
    const soon = t.data.sync();
    t.syncs[1]!.resolve({ version: 'v', unchanged: true });
    await soon;
    expect(t.writes).toHaveLength(1);

    vi.useFakeTimers({ now: Date.now() + 3000 });
    const later = t.data.sync();
    t.syncs[2]!.resolve({ version: 'v', unchanged: true });
    await vi.advanceTimersByTimeAsync(0);
    await later;
    expect(t.writes).toHaveLength(2);
    expect(t.writes[1]!.key).toBe(t.writes[0]!.key);
  });
});

describe('a changed or deleted expense', () => {
  const lunch = expense('e-lunch', 'g-goa', 600, 'm-riya', ['m-riya', 'm-om'], 'Lunch');

  it('a change shows at once over the server’s, and one it refused is taken back and said', async () => {
    const t = await synced(world([goa([lunch]), flat()]));
    track(t.data);
    t.data.editExpense('e-lunch', { ...dinner, description: 'Brunch', amount: 800 });
    expect(expensesOf(t.data).map((e) => [e.id, e.description, e.amount])).toEqual([['e-lunch', 'Brunch', 800]]);
    t.writes[0]!.reject(new SattleError('invalid_input', 'Only Om can change this.'));
    await settle();
    expect(expensesOf(t.data).map((e) => e.description)).toEqual(['Lunch']);
    expect(t.data.getNotices().map((n) => n.text)).toEqual(['Only Om can change this.']);
  });

  it('two changes to one expense reach the server in the order they were made', async () => {
    const t = await synced(world([goa([lunch]), flat()]));
    track(t.data);
    t.data.editExpense('e-lunch', { ...dinner, description: 'One' });
    t.data.editExpense('e-lunch', { ...dinner, description: 'Two' });
    await settle();
    expect(t.writes.map((w) => (w.args[1] as ExpenseInput).description)).toEqual(['One']);
    t.writes[0]!.resolve({ ...lunch, description: 'One' });
    await settle();
    expect(t.writes.map((w) => (w.args[1] as ExpenseInput).description)).toEqual(['One', 'Two']);
    expect(expensesOf(t.data)[0]!.description).toBe('Two');
  });

  it('a delete takes it off at once, and one already gone elsewhere is just as done', async () => {
    const t = await synced(world([goa([lunch]), flat()]));
    track(t.data);
    t.data.deleteExpense('g-goa', 'e-lunch');
    expect(expensesOf(t.data)).toEqual([]);
    t.writes[0]!.reject(new SattleError('not_found', 'That expense doesn’t exist.'));
    await settle();
    expect(expensesOf(t.data)).toEqual([]);
    expect(t.data.getNotices()).toEqual([]);
  });

  it('deleting one that never saved just forgets it, with nothing sent', async () => {
    const t = await synced();
    track(t.data);
    const id = t.data.addExpense(dinner);
    t.writes[0]!.reject(new SattleError('invalid_expense', 'No.'));
    await settle();
    t.data.deleteExpense('g-goa', id);
    expect(t.writes).toHaveLength(1);
    expect(t.data.getChanges()).toEqual([]);
  });
});

describe('the order things land in', () => {
  const lunch = expense('e-lunch', 'g-goa', 600, 'm-riya', ['m-riya', 'm-om'], 'Lunch');

  it('lets an edit that didn’t get through go once a newer one is made, so it can’t land after it', async () => {
    const t = await synced(world([goa([lunch]), flat()]));
    track(t.data);
    t.data.editExpense('e-lunch', { ...dinner, description: 'One' });
    t.writes[0]!.reject(new SattleError('network', 'offline'));
    await settle();
    t.data.editExpense('e-lunch', { ...dinner, description: 'Two' });
    await settle();
    t.writes[1]!.resolve({ ...lunch, description: 'Two' });
    await settle();
    // Every sync from here works, long after any backoff: still nothing older goes after it.
    vi.useFakeTimers({ now: Date.now() + 120_000 });
    // The server has Two now, as each sync says.
    const now = answer(world([goa([{ ...lunch, description: 'Two' }]), flat()]));
    for (let i = 0; i < 4; i++) {
      for (const pending of t.syncs.splice(1)) pending.resolve(now);
      void t.data.sync();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(t.writes.map((w) => (w.args[1] as ExpenseInput).description)).toEqual(['One', 'Two']);
    expect(expensesOf(t.data)[0]!.description).toBe('Two');
  });

  it('shows an add whose answer was lost once, never beside the copy the server already has', async () => {
    const t = await synced();
    track(t.data);
    t.data.addExpense(dinner);
    t.writes[0]!.reject(new SattleError('network', 'The server took too long to answer.'));
    await settle();
    const real = expense('e-dinner', 'g-goa', 900, 'm-riya', ['m-riya', 'm-om'], 'Dinner');
    // It did get there: a sync has it under its real id. That answer isn't used, and the add goes again at once.
    const s1 = t.data.sync();
    t.syncs[1]!.resolve(answer(world([goa([real]), flat()])));
    expect(await s1).toBe(false);
    expect(expensesOf(t.data).map((e) => e.description)).toEqual(['Dinner']);
    expect(t.writes).toHaveLength(2);
    expect(t.writes[1]!.key).toBe(t.writes[0]!.key);
    // Answered as the first time; then the sync it brings is used, still with one Dinner.
    t.writes[1]!.resolve(real);
    await settle();
    expect(expensesOf(t.data).map((e) => e.id)).toEqual(['e-dinner']);
    t.syncs[2]!.resolve(answer(world([goa([real]), flat()])));
    await settle();
    expect(expensesOf(t.data).map((e) => e.id)).toEqual(['e-dinner']);
    expect(groupViewOf(t.data.getView()!, 'g-goa')!.myNet).toBe(450);
  });

  it('runs one sync at a time, even for a caller that syncs again the moment its own is done', async () => {
    const t = await synced();
    track(t.data);
    const first = t.data.sync();
    // A caller waiting on the first (as New group does), who syncs again as soon as it's done…
    const caller = first.then(() => void t.data.sync(['g-flat']));
    // …and one asked for while it was on its way, which waits for it.
    const queued = t.data.sync(['g-goa']);
    t.syncs[1]!.resolve({ version: 'v', unchanged: true });
    await caller;
    await settle();
    // The caller's joins the one waiting, rather than going beside it.
    expect(t.syncs).toHaveLength(3);
    expect([...t.syncs[2]!.groups!].sort()).toEqual(['g-flat', 'g-goa']);
    t.syncs[2]!.resolve({ version: 'v', unchanged: true });
    expect(await queued).toBe(true);
  });

  it('takes an answer it can’t read as a failed sync, and goes on to the next', async () => {
    const t = await synced();
    track(t.data);
    const bad = t.data.sync();
    const next = t.data.sync(['g-goa']);
    t.syncs[1]!.resolve({} as SyncAnswer);
    expect(await bad).toBe(false);
    expect(t.data.getStatus()).toMatchObject({ syncing: true });
    await settle();
    t.syncs[2]!.resolve({ version: 'v', unchanged: true });
    expect(await next).toBe(true);
    expect(t.data.getStatus()).toMatchObject({ syncing: false, error: null });
  });

  it('sends one the server is still working on again with the same key, never a new one', async () => {
    const t = await synced();
    track(t.data);
    t.data.addExpense(dinner);
    t.writes[0]!.reject(new SattleError('conflict', 'That request is still being processed.'));
    await settle();
    expect(t.data.getChanges()[0]).toMatchObject({ state: 'failed', error: { retry: true } });
    t.data.retry(t.data.getChanges()[0]!.id);
    expect(t.writes[1]!.key).toBe(t.writes[0]!.key);
  });
});

describe('when it stops', () => {
  it('writes nothing more after it stops: emptied first, nothing of the account is left behind', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    t.data.saveNow();
    expect(saved.text).not.toBeNull();
    t.data.clear();
    t.data.dispose();
    expect(saved.text).toBeNull();
  });

  it('hands its copy, and the changes still to send, to the same account under a new key', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'old' });
    t.data.addExpense(dinner);
    t.data.handOver('new');
    t.data.dispose();
    expect(JSON.parse(saved.parts.copy!).owner).toBe('new');
    expect(JSON.parse(saved.parts.changes!).owner).toBe('new');
    const { client } = fakeClient();
    const next = track(new AppData(client, { saved, owner: 'new' }));
    expect(next.getView()!.groups.map((g) => g.group.name)).toEqual(['Goa', 'Flat']);
    expect(next.getChanges().map((c) => c.kind)).toEqual(['add']);
  });
});

describe('what the server answered to other writes (known)', () => {
  it('shows at once, and stays until a sync that left after it lands', async () => {
    const t = await synced();
    track(t.data);
    const before = t.data.sync();
    t.data.known((v) => ({ ...v, groups: v.groups.filter((g) => g.group.id !== 'g-flat') }));
    expect(t.data.getView()!.groups.map((g) => g.group.id)).toEqual(['g-goa']);
    // This one left before: its answer still has Flat, and the known stays laid over it.
    t.syncs[1]!.resolve(answer(world()));
    await before;
    expect(t.data.getView()!.groups.map((g) => g.group.id)).toEqual(['g-goa']);
    const after = t.data.sync();
    t.syncs[2]!.resolve(answer(world([goa()])));
    await after;
    expect(t.data.getView()!.groups.map((g) => g.group.id)).toEqual(['g-goa']);
  });
});

// -- kept on the device -------------------------------------------------------------

describe('kept on the device', () => {
  it('opens at once on what it kept for this token, and not on another’s', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    t.data.saveNow();
    t.data.dispose();

    const { client } = fakeClient();
    const again = track(new AppData(client, { saved, owner: 'me' }));
    expect(again.getView()!.groups.map((g) => g.group.name)).toEqual(['Goa', 'Flat']);
    const someoneElse = track(new AppData(client, { saved, owner: 'not-me' }));
    expect(someoneElse.getView()).toBeNull();
    const nothingKept = track(new AppData(client, { saved: memoryStore('{not json'), owner: 'me' }));
    expect(nothingKept.getView()).toBeNull();
  });

  it('keeps a change the moment it’s made, and sends it again, with its key, after the app is opened', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    const writesBefore = saved.writes.changes;
    t.data.addExpense(dinner);
    expect(saved.writes.changes).toBe(writesBefore + 1);
    const key = t.writes[0]!.key;
    // Closed before the server answered.
    t.data.dispose();

    const next = fakeClient();
    const reopened = track(new AppData(next.client, { saved, owner: 'me' }));
    expect(reopened.getChanges()[0]).toMatchObject({ kind: 'add', state: 'failed', error: { retry: true } });
    const first = reopened.sync();
    next.syncs[0]!.resolve({ version: next.syncs[0]!.version ?? 'v', unchanged: true });
    await first;
    expect(next.writes).toHaveLength(1);
    expect(next.writes[0]).toMatchObject({ kind: 'add', key });
  });

  it('keeps the changes apart from the copy, and still sends them when the copy was thrown away', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    t.data.addExpense(dinner);
    const key = t.writes[0]!.key;
    t.data.dispose();
    expect(JSON.parse(saved.parts.copy!).changes).toBeUndefined();
    // The phone ran short of space and emptied the cache folder.
    saved.parts.copy = null;

    const next = fakeClient();
    const reopened = track(new AppData(next.client, { saved, owner: 'me' }));
    expect(reopened.getView()).toBeNull();
    expect(reopened.getChanges()[0]).toMatchObject({ kind: 'add', state: 'failed', error: { retry: true } });
    // The first sync can't be used while the add may be in it: the add goes again first, with its key.
    const first = reopened.sync();
    next.syncs[0]!.resolve(answer(world()));
    await first;
    expect(next.writes).toHaveLength(1);
    expect(next.writes[0]).toMatchObject({ kind: 'add', key });
  });

  it('takes the changes from a copy kept before they were kept apart', async () => {
    const older = memoryStore();
    const t = await synced(world(), { saved: older, owner: 'me' });
    t.data.addExpense(dinner);
    t.data.dispose();
    const copy = JSON.parse(older.parts.copy!);
    const changes = JSON.parse(older.parts.changes!).changes;
    const saved = memoryStore(JSON.stringify({ ...copy, changes }));

    const { client } = fakeClient();
    const reopened = track(new AppData(client, { saved, owner: 'me' }));
    expect(reopened.getChanges().map((c) => c.kind)).toEqual(['add']);
    expect(reopened.getView()!.groups.map((g) => g.group.name)).toEqual(['Goa', 'Flat']);
  });

  it('never keeps what a screen didn’t mark to keep', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    t.data.remember('link:g-goa', { token: 'secret-token' });
    t.data.remember('history:g-goa', [{ kind: 'added' }], true);
    t.data.saveNow();
    expect(saved.text).not.toContain('secret-token');
    expect(saved.text).toContain('history:g-goa');
    t.data.dispose();
  });

  it('keeps nothing without an owner', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: null });
    t.data.addExpense(dinner);
    t.data.saveNow();
    expect(saved.text).toBeNull();
    t.data.dispose();
  });
});

describe('a sync waited for, but not for long', () => {
  it('resolves as soon as the sync is answered', async () => {
    vi.useFakeTimers();
    const t = await synced();
    track(t.data);
    let done = false;
    void t.data.syncWithin(2500, ['g-goa']).then(() => (done = true));
    expect(t.syncs[1]!.groups).toEqual(['g-goa']);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(false);
    t.syncs[1]!.resolve(answer(world([goa([expense('e1', 'g-goa', 900, 'm-riya', ['m-riya', 'm-om'])])])));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(expensesOf(t.data)).toHaveLength(1);
  });

  it('gives up waiting after the time it was given, and the sync carries on', async () => {
    vi.useFakeTimers();
    const t = await synced();
    track(t.data);
    let done = false;
    void t.data.syncWithin(2500).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);

    // The answer still lands, for the screen that opened meanwhile.
    t.syncs[1]!.resolve(answer(world([goa([expense('e1', 'g-goa', 900, 'm-riya', ['m-riya', 'm-om'])]), flat()])));
    await vi.advanceTimersByTimeAsync(0);
    expect(expensesOf(t.data)).toHaveLength(1);
  });

  it('resolves when the sync fails, too: the next screen asks for itself', async () => {
    vi.useFakeTimers();
    const t = await synced();
    track(t.data);
    let done = false;
    void t.data.syncWithin(2500).then(() => (done = true));
    t.syncs[1]!.reject(new SattleError('network', 'offline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });

  it('resolves at once after it has stopped', async () => {
    const t = await synced();
    t.data.dispose();
    await t.data.syncWithin(2500);
    expect(t.syncs).toHaveLength(1);
  });
});

describe('reading ahead', () => {
  /** A read the test answers by hand, counting how often it was asked. */
  function handRead<T>() {
    const asked: Array<Pending<T>> = [];
    const read = () => new Promise<T>((resolve, reject) => asked.push({ resolve, reject }));
    return { asked, read };
  }
  /** A clock the test moves. */
  function clock(start = 1_000_000) {
    let t = start;
    return { now: () => t, pass: (ms: number) => (t += ms) };
  }

  it('keeps the answer for the screen that opens next, and asks once however often it’s wanted', async () => {
    const t = await synced();
    track(t.data);
    const link = handRead<{ token: string }>();
    const a = t.data.warm('link:g-goa', link.read);
    const b = t.data.warm('link:g-goa', link.read);
    expect(link.asked).toHaveLength(1);
    expect(t.data.isReading('link:g-goa')).toBe(true);
    expect(t.data.recall('link:g-goa')).toBeUndefined();

    link.asked[0]!.resolve({ token: 'abc' });
    expect(await a).toEqual({ token: 'abc' });
    expect(await b).toEqual({ token: 'abc' });
    expect(t.data.recall('link:g-goa')?.value).toEqual({ token: 'abc' });
    expect(t.data.isReading('link:g-goa')).toBe(false);
  });

  it('asks nothing while what’s kept is fresh, and again once it isn’t', async () => {
    const time = clock();
    const t = await synced(world(), { now: time.now });
    track(t.data);
    const history = handRead<string[]>();
    const first = t.data.warm('history:g-goa', history.read, { fresh: 60_000 });
    history.asked[0]!.resolve(['one']);
    await first;

    time.pass(59_000);
    expect(await t.data.warm('history:g-goa', history.read, { fresh: 60_000 })).toEqual(['one']);
    expect(history.asked).toHaveLength(1);

    time.pass(2000);
    const again = t.data.warm('history:g-goa', history.read, { fresh: 60_000 });
    expect(history.asked).toHaveLength(2);
    history.asked[1]!.resolve(['one', 'two']);
    expect(await again).toEqual(['one', 'two']);
  });

  it('keeps an answer of null as an answer', async () => {
    const t = await synced();
    track(t.data);
    const link = handRead<null>();
    const asked = t.data.warm('link:g-goa', link.read, { fresh: 60_000 });
    link.asked[0]!.resolve(null);
    expect(await asked).toBeNull();
    expect(t.data.recall('link:g-goa')).toEqual({ value: null, at: expect.any(Number) });
    // Known to be none: not asked again while that's fresh.
    expect(await t.data.warm('link:g-goa', link.read, { fresh: 60_000 })).toBeNull();
    expect(link.asked).toHaveLength(1);
  });

  it('never fails out loud, and leaves a read that failed alone for a moment', async () => {
    const time = clock();
    const t = await synced(world(), { now: time.now });
    track(t.data);
    const payee = handRead<{ upiId: string }>();
    const first = t.data.warm('upi-payee:g-goa:m-om', payee.read);
    payee.asked[0]!.reject(new SattleError('network', 'offline'));
    expect(await first).toBeUndefined();
    expect(t.data.recall('upi-payee:g-goa:m-om')).toBeUndefined();

    // A screen drawn again straight away doesn't ask again.
    expect(await t.data.warm('upi-payee:g-goa:m-om', payee.read)).toBeUndefined();
    expect(payee.asked).toHaveLength(1);

    time.pass(5000);
    const again = t.data.warm('upi-payee:g-goa:m-om', payee.read);
    expect(payee.asked).toHaveLength(2);
    payee.asked[1]!.resolve({ upiId: 'om@okaxis' });
    expect(await again).toEqual({ upiId: 'om@okaxis' });
  });

  it('a read that throws before it asks is a failed read, not a crash', async () => {
    const t = await synced();
    track(t.data);
    const boom = () => {
      throw new Error('no client');
    };
    expect(await t.data.warm('link:g-goa', boom)).toBeUndefined();
    await expect(t.data.read('link:g-flat', boom)).rejects.toThrow('no client');
  });

  it('a screen that opens while the read is on its way waits on it, and hears why it failed', async () => {
    const t = await synced();
    track(t.data);
    const join = handRead<{ groupName: string }>();
    void t.data.warm('join:tok', join.read);
    const screen = t.data.read('join:tok', join.read);
    expect(join.asked).toHaveLength(1);
    join.asked[0]!.reject(new SattleError('not_found', 'That link was turned off.'));
    await expect(screen).rejects.toThrow('That link was turned off.');

    // The screen's own read is not held back by the read ahead having failed.
    const retry = t.data.read('join:tok', join.read);
    expect(join.asked).toHaveLength(2);
    join.asked[1]!.resolve({ groupName: 'Goa' });
    expect(await retry).toEqual({ groupName: 'Goa' });
    expect(t.data.recall('join:tok')?.value).toEqual({ groupName: 'Goa' });
  });

  it('doesn’t put an older answer over one kept while it was on its way', async () => {
    const time = clock();
    const t = await synced(world(), { now: time.now });
    track(t.data);
    const link = handRead<{ token: string }>();
    const ahead = t.data.warm('link:g-goa', link.read);
    time.pass(100);
    // Manage replaced the link meanwhile, and kept what the server answered.
    t.data.remember('link:g-goa', { token: 'new' });
    time.pass(100);
    link.asked[0]!.resolve({ token: 'old' });
    expect(await ahead).toEqual({ token: 'new' });
    expect(t.data.recall('link:g-goa')?.value).toEqual({ token: 'new' });
  });

  it('doesn’t keep an answer for a read that was dropped while it was on its way', async () => {
    const time = clock();
    const t = await synced(world(), { now: time.now });
    track(t.data);
    const joined = handRead<null>();
    const ahead = t.data.warm('joined:tok', joined.read);
    time.pass(50);
    // They joined meanwhile: "not in it" is no longer so.
    t.data.forget('joined:tok');
    joined.asked[0]!.resolve(null);
    await ahead;
    expect(t.data.recall('joined:tok')).toBeUndefined();

    // One asked after the drop is kept as usual.
    time.pass(50);
    const after = t.data.warm('joined:tok', joined.read);
    joined.asked[1]!.resolve(null);
    await after;
    expect(t.data.recall('joined:tok')).toEqual({ value: null, at: expect.any(Number) });
  });

  it('forgets a kept read, on the device too', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    track(t.data);
    t.data.remember('history:g-goa', ['kept'], true);
    t.data.saveNow();
    expect(saved.text).toContain('history:g-goa');
    t.data.forget('history:g-goa');
    t.data.saveNow();
    expect(t.data.recall('history:g-goa')).toBeUndefined();
    expect(saved.text).not.toContain('history:g-goa');
  });

  it('keeps on the device only what the read says may be', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    track(t.data);
    const payee = handRead<{ upiId: string }>();
    const history = handRead<string[]>();
    const a = t.data.warm('upi-payee:g-goa:m-om', payee.read);
    const b = t.data.warm('history:g-goa', history.read, { save: true });
    payee.asked[0]!.resolve({ upiId: 'om@okaxis' });
    history.asked[0]!.resolve(['dinner-added']);
    await Promise.all([a, b]);
    t.data.saveNow();
    expect(saved.text).toContain('dinner-added');
    expect(saved.text).not.toContain('om@okaxis');
  });

  it('lets go of an answer that lands after the account’s reads were dropped', async () => {
    const t = await synced();
    track(t.data);
    const link = handRead<{ token: string }>();
    const ahead = t.data.warm('link:g-goa', link.read);
    t.data.clear();
    link.asked[0]!.resolve({ token: 'theirs' });
    await ahead;
    expect(t.data.recall('link:g-goa')).toBeUndefined();
    expect(t.data.isReading('link:g-goa')).toBe(false);
  });

  it('lets go of an answer that lands after another account has answered', async () => {
    const t = await synced();
    track(t.data);
    t.data.remember('wallet', { connected: true }, true);
    const payee = handRead<{ upiId: string }>();
    const ahead = t.data.warm('upi-payee:g-goa:m-om', payee.read);

    const next = t.data.sync();
    t.syncs[1]!.resolve(answer({ ...world([]), user: { id: 'u-someone-else', displayName: 'Someone' } }));
    await next;
    expect(t.data.recall('wallet')).toBeUndefined();

    payee.asked[0]!.resolve({ upiId: 'om@okaxis' });
    await ahead;
    expect(t.data.recall('upi-payee:g-goa:m-om')).toBeUndefined();
  });

  it('asks nothing, and keeps nothing, once it has stopped', async () => {
    const t = await synced();
    const link = handRead<{ token: string }>();
    const ahead = t.data.warm('link:g-goa', link.read);
    t.data.dispose();
    link.asked[0]!.resolve({ token: 'late' });
    await ahead;
    expect(t.data.recall('link:g-goa')).toBeUndefined();

    expect(await t.data.warm('link:g-flat', link.read)).toBeUndefined();
    expect(link.asked).toHaveLength(1);
  });

  it('takes in a read made before it was, as old as it is, and only in memory', async () => {
    const time = clock();
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me', now: time.now });
    track(t.data);
    t.data.adopt('join:tok', { groupName: 'Goa' }, time.now() - 40_000);
    expect(t.data.recall('join:tok')).toEqual({ value: { groupName: 'Goa' }, at: time.now() - 40_000 });
    t.data.saveNow();
    expect(saved.text).not.toContain('join:tok');

    // One already kept that's as new stays; an older one gives way.
    t.data.adopt('join:tok', { groupName: 'Older' }, time.now() - 50_000);
    expect(t.data.recall<{ groupName: string }>('join:tok')?.value.groupName).toBe('Goa');
    t.data.adopt('join:tok', { groupName: 'Newer' }, time.now() - 1000);
    expect(t.data.recall<{ groupName: string }>('join:tok')?.value.groupName).toBe('Newer');
  });

  it('drops everything read about a group the user is no longer in, and nothing else', async () => {
    const t = await synced();
    track(t.data);
    for (const key of ['history', 'link', 'upi-link', 'ledger']) {
      t.data.remember(`${key}:g-goa`, key);
      t.data.remember(`${key}:g-flat`, key);
    }
    t.data.remember('upi-payee:g-goa:m-om', { upiId: 'om@okaxis' });
    t.data.remember('upi-payee:g-flat:m-yash', { upiId: 'yash@oksbi' });
    t.data.remember('wallet', { connected: false }, true);
    t.data.remember('upi', { upiId: null }, true);
    t.data.remember('join:tok', { groupName: 'Goa' });
    t.data.remember('group-page:tok', { groupName: 'Goa' });

    // Riya left Goa on another phone.
    const next = t.data.sync();
    t.syncs[1]!.resolve(answer(world([flat()])));
    await next;

    for (const key of ['history', 'link', 'upi-link', 'ledger']) {
      expect([key, t.data.recall(`${key}:g-goa`)]).toEqual([key, undefined]);
      expect(t.data.recall(`${key}:g-flat`)?.value).toBe(key);
    }
    expect(t.data.recall('upi-payee:g-goa:m-om')).toBeUndefined();
    expect(t.data.recall('upi-payee:g-flat:m-yash')?.value).toEqual({ upiId: 'yash@oksbi' });
    expect(t.data.recall('wallet')?.value).toEqual({ connected: false });
    expect(t.data.recall('upi')?.value).toEqual({ upiId: null });
    expect(t.data.recall('join:tok')?.value).toEqual({ groupName: 'Goa' });
    expect(t.data.recall('group-page:tok')?.value).toEqual({ groupName: 'Goa' });
  });
});

describe('tokenFingerprint', () => {
  it('names a token the same way every time, and two tokens differently', () => {
    expect(tokenFingerprint('t-abc')).toBe(tokenFingerprint('t-abc'));
    expect(tokenFingerprint('t-abc')).not.toBe(tokenFingerprint('t-abd'));
    expect(tokenFingerprint('t-abc')).not.toContain('abc');
  });
});

describe('a group made a moment ago, known only from the write that made it', () => {
  const pair = (expenses: Expense[] = []): GroupSnapshot => ({
    group: { ...group('g-pair', 'Riya & Om', ['p-riya', 'p-om']), createdAt: '2026-12-01T00:00:00.000Z' },
    members: [member('p-riya', 'g-pair', 'Riya', riya.id), member('p-om', 'g-pair', 'Om', 'u-om')],
    expenses,
    settlements: [],
    pendingJoins: [],
    log: [],
    changes: [],
  });
  const chai: ExpenseInput = { groupId: 'g-pair', description: 'Chai', amount: 200, paidByMemberId: 'p-riya', splitMode: 'equal', parts: [{ memberId: 'p-riya' }, { memberId: 'p-om' }] };
  const put = (v: SyncView, s: GroupSnapshot): SyncView => (v.groups.some((g) => g.group.id === s.group.id) ? v : { ...v, groups: [s, ...v.groups] });

  for (const [name, fail, state] of [
    ['couldn’t get there', new SattleError('network', 'Lost.'), 'retry'],
    ['the server refused', new SattleError('invalid_expense', 'No.'), 'refused'],
  ] as const) {
    it(`keeps an add there that ${name}, through a sync that left before the group was made`, async () => {
      const t = await synced();
      track(t.data);
      const stale = t.data.sync();
      t.data.known((v) => put(v, pair()), 'g-pair');
      t.data.addExpense(chai);
      expect(expensesOf(t.data, 'g-pair').map((e) => e.description)).toEqual(['Chai']);
      await settle();
      t.writes[0]!.reject(fail);
      await settle();
      t.syncs[1]!.resolve({ version: t.syncs[1]!.version!, unchanged: true });
      expect(await stale).toBe(true);
      expect(t.data.getChanges()).toMatchObject([{ kind: 'add', state: 'failed', error: { retry: state === 'retry' } }]);
    });
  }
});

describe('a field of the view that is not a group', () => {
  it('survives the next changed answer, and changes when it is all that did', async () => {
    const t = await synced({ ...world(), defaultGroupId: 'g-goa' });
    track(t.data);
    const next = t.data.sync();
    t.syncs[1]!.resolve({ ...answer(world([goa([expense('Cab', 'g-goa', 200, 'm-om', ['m-riya', 'm-om'])]), flat()])), defaultGroupId: 'g-goa' } as SyncAnswer);
    await next;
    expect(t.data.getView()!.defaultGroupId).toBe('g-goa');
    const again = t.data.sync();
    t.syncs[2]!.resolve({ ...answer(world([goa([expense('Cab', 'g-goa', 200, 'm-om', ['m-riya', 'm-om'])]), flat()])), defaultGroupId: 'g-flat' } as SyncAnswer);
    await again;
    expect(t.data.getView()!.defaultGroupId).toBe('g-flat');
  });
});

describe('a copy kept by the build before `friends`', () => {
  it('is opened on at once, and read whole again: that build dropped the field and kept the version that has it', async () => {
    const saved = memoryStore();
    const t = await synced(world(), { saved, owner: 'me' });
    t.data.saveNow();
    t.data.dispose();
    saved.parts.copy = JSON.stringify({ ...JSON.parse(saved.parts.copy!), v: 3 });

    const next = fakeClient();
    const updated = track(new AppData(next.client, { saved, owner: 'me' }));
    expect(updated.getView()!.groups.map((g) => g.group.name)).toEqual(['Goa', 'Flat']);
    const first = updated.sync();
    // Asked with that version, the server would say nothing has changed.
    expect(next.syncs[0]!.version).toBeUndefined();
    const friends = { people: [['m-om', 'm-yash']], kept: [], hidden: [] };
    next.syncs[0]!.resolve({ ...answer(world()), friends } as SyncAnswer);
    await first;
    expect(updated.getView()!.friends).toEqual(friends);
  });
});

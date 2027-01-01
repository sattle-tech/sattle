/**
 * The screens' way into AppData. Each hook reads one thing and redraws only
 * when that thing changes (useSyncExternalStore).
 */

import { useCallback, useEffect, useRef, useSyncExternalStore, type DependencyList } from 'react';

import type { GroupSnapshot, SyncView } from '@sattle/core';
import { useAppDataContext, useClient } from '../react/SattleProvider';
import type { AppData, Notice, SyncStatus } from './AppData';
import type { Change } from './changes';
import { warm, type Read } from './reads';
import { snapshotOf } from './views';

/** How often a screen that shows balances checks for someone else's changes, as the screens did before. */
export const KEEP_CURRENT_MS = 4000;

/**
 * How often one that shows them all does, or a friend's page. Asking for every
 * group costs the server most of the work of answering even when nothing changed.
 */
export const ALL_CURRENT_MS = 15_000;

export function useAppData(): AppData {
  return useAppDataContext();
}

/** The server's last answer with this device's changes over it; null until the first one. */
export function useView(): SyncView | null {
  const data = useAppData();
  return useSyncExternalStore(data.subscribe, data.getView);
}

export function useChanges(): readonly Change[] {
  const data = useAppData();
  return useSyncExternalStore(data.subscribe, data.getChanges);
}

export function useSyncStatus(): SyncStatus {
  const data = useAppData();
  return useSyncExternalStore(data.subscribe, data.getStatus);
}

export function useNotices(): readonly Notice[] {
  const data = useAppData();
  return useSyncExternalStore(data.subscribe, data.getNotices);
}

/** One part of the view, e.g. `(v) => v?.user`. Redraws only when that part is another object. */
export function useViewPart<T>(select: (view: SyncView | null) => T): T {
  const data = useAppData();
  const pick = useRef(select);
  pick.current = select;
  const get = useCallback(() => pick.current(data.getView()), [data]);
  return useSyncExternalStore(data.subscribe, get);
}

/** One group as the screens show it, or undefined while it isn't known. Redraws only when it changes. */
export function useGroupSnapshot(groupId: string): GroupSnapshot | undefined {
  const data = useAppData();
  const get = useCallback(() => snapshotOf(data.getView(), groupId), [data, groupId]);
  return useSyncExternalStore(data.subscribe, get);
}

/** This device's changes still to be confirmed in one group. The same array until one of them changes. */
export function useGroupChanges(groupId: string): readonly Change[] {
  const data = useAppData();
  const last = useRef<readonly Change[]>([]);
  const get = useCallback(() => {
    const now = data.getChanges().filter((c) => c.groupId === groupId);
    const was = last.current;
    if (now.length === was.length && now.every((c, i) => c === was[i])) return was;
    last.current = now;
    return now;
  }, [data, groupId]);
  return useSyncExternalStore(data.subscribe, get);
}

/**
 * While the screen is up, the server is checked every `ms` (in front only),
 * for one group or everything, and once at once if what's known of it is
 * older than a couple of seconds: opening a screen shows what's saved and
 * catches up behind it.
 */
export function useKeepCurrent(ms = KEEP_CURRENT_MS, groupId?: string) {
  const data = useAppData();
  useEffect(() => {
    if (!data.isFresh(2000, groupId)) void data.sync(groupId ? [groupId] : undefined);
    return data.keepCurrent(ms, groupId);
  }, [data, ms, groupId]);
}

/**
 * The same for a friend's page: the groups the two of them share as often as
 * a group's own page asks for its own, and everything as it opens and now and
 * then after, since the friend may start something new with them while it's up.
 */
export function useKeepGroupsCurrent(groupIds: readonly string[]) {
  const data = useAppData();
  useKeepCurrent(ALL_CURRENT_MS);
  const key = groupIds.join(' ');
  useEffect(() => {
    if (!key) return;
    const stops = key.split(' ').map((id) => data.keepCurrent(KEEP_CURRENT_MS, id));
    return () => stops.forEach((stop) => stop());
  }, [data, key]);
}

/**
 * How long a screen has been up before it reads ahead for the ones it leads
 * to: its own first draw, and what it asks the server for itself, go first.
 */
export const AHEAD_MS = 300;

/** Asks for a read (reads.ts) ahead of the screen that shows it, unless it was answered within `fresh` ms. */
export type WarmRead = <T>(read: Read<T>, fresh?: number) => Promise<T | undefined>;

/**
 * Reads ahead for the screens this one leads to: `ahead` runs a moment after
 * the screen is up, and again when `deps` change, and is handed the way to
 * ask (AppData.warm). A screen gone before the moment is up asks nothing.
 *
 * Only for reads: nothing here may change anything on the server, and nothing
 * the person hasn't asked for is put on screen by it.
 */
export function useReadAhead(ahead: (warm: WarmRead) => void, deps: DependencyList, delayMs = AHEAD_MS): void {
  const data = useAppData();
  const client = useClient();
  const run = useRef(ahead);
  run.current = ahead;
  useEffect(() => {
    const t = setTimeout(() => run.current((read, fresh) => warm(data, client, read, fresh)), delayMs);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, client, delayMs, ...deps]);
}

type FirstLoad = { waiting: boolean; error: SyncStatus['error'] };

/**
 * For a screen built from the view: whether it's still waiting for the first
 * answer, or that failed with nothing saved to show instead. Once there is
 * something to show, the syncs behind it don't redraw the screen.
 */
export function useFirstLoad(): FirstLoad & { retry: () => void } {
  const data = useAppData();
  const last = useRef<FirstLoad>({ waiting: true, error: null });
  const get = useCallback(() => {
    const view = data.getView();
    const status = data.getStatus();
    const now: FirstLoad = { waiting: view === null && !status.error, error: view === null ? status.error : null };
    const was = last.current;
    if (now.waiting === was.waiting && now.error === was.error) return was;
    last.current = now;
    return now;
  }, [data]);
  const first = useSyncExternalStore(data.subscribe, get);
  const idle = useSyncExternalStore(
    data.subscribe,
    useCallback(() => data.getView() === null && !data.getStatus().syncing && !data.getStatus().error, [data])
  );
  useEffect(() => {
    // Nothing to show and nothing on its way: ask.
    if (idle) void data.sync();
  }, [data, idle]);
  const retry = useCallback(() => void data.sync(), [data]);
  return { ...first, retry };
}

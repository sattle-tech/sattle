/**
 * The tips the app shows once on a device, the first time someone reaches
 * what they explain, and which of them this device has seen.
 *
 *   friendsTour  as the app opens, once there's a friend to show: the
 *                Friends tab, and adding a spend with one of them.
 *   splitTour    on Add expense: who paid, leaving someone out, and the
 *                other ways to split, in turn.
 *   scanCamera   on a group kept in rupees, on a phone that can scan: that the
 *                camera there makes an expense of a bill (GroupDetailScreen).
 *   scanBill     before the first scan of a bill: that it's new, and gets
 *                things wrong (bill/useBillScan.tsx).
 *   statsButton  on a group with something to compare: that its stats are
 *                there (GroupDetailScreen).
 *   statsTour    on the stats themselves: what there is to tap (StatsScreen).
 *   donate, reportBug, contactUs
 *                on Account, in turn: where each of those is (AccountScreen).
 *
 * Each is kept by itself, and goes by nothing else a device has been shown, so
 * the tip about something new comes up for people who've had the app all along.
 *
 * Seen means dealt with, for the split's tour, the camera's tip and the one
 * before a scan: Skip or Got it, or anything else that ends it once it's up,
 * and Continue on the last. The camera's is seen too once the camera's been
 * used, tip or no tip. Someone who closes the app halfway through gets it
 * again, as with the tour at first launch. The rest come up one time and no
 * more: they're seen as soon as they're on the screen, all of a tour's steps
 * with the first (useOnce). So are the stats once they've been opened, and
 * whatever on Account has been.
 *
 * The device keeps them under one key (tipsStore), as an object with each
 * tip seen set to true, in name order, so a device that has seen them all
 * keeps the same text as any other. They're read once, as the app starts,
 * so a screen knows straight away whether to show its tip, and before the
 * keyboard comes up rather than after. A device that can't say shows them
 * all: seeing a tip twice costs less than never seeing it. One seen while it
 * can't be kept stays seen until the app closes.
 *
 * Nothing here imports React Native, so it runs under vitest; `tips` is the
 * app's instance.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';

import { readTips, writeTips } from './tipsStore';

export type Tip = 'friendsTour' | 'splitTour' | 'scanCamera' | 'scanBill' | 'statsButton' | 'statsTour' | 'reportBug' | 'contactUs' | 'donate';

/**
 * Every tip the app has. A new one goes here, and in the browser tests' "seen" (packages/e2e-web/src/fixtures.ts)
 * if it shows in a browser by itself. The two about scanning don't: a browser has no scanner.
 */
export const TIPS: readonly Tip[] = [
  'friendsTour',
  'splitTour',
  'scanCamera',
  'scanBill',
  'statsButton',
  'statsTour',
  'reportBug',
  'contactUs',
  'donate',
];

/**
 * The names kept as seen, from what was stored. Anything unreadable is
 * nothing seen, so every tip shows. Names this version doesn't know are
 * kept, so a tip seen in a newer one isn't shown again after going back.
 * Older ones kept a second, splitIntro, which nothing asks about now.
 */
export function parseTips(raw: string | null): string[] {
  if (!raw) return [];
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return [];
  return Object.entries(saved)
    .filter(([, on]) => on === true)
    .map(([tip]) => tip);
}

/** `{"scanBill":true,"splitTour":true}`: each one seen, in name order. */
export const serializeTips = (seen: Iterable<string>) =>
  JSON.stringify(Object.fromEntries([...new Set(seen)].sort().map((tip) => [tip, true])));

export interface TipStore {
  read: () => Promise<string | null>;
  write: (value: string) => Promise<void>;
}

/** The tips seen, read from `store` once, as this is made. */
export function createTips(store: TipStore) {
  let seen: ReadonlySet<string> | undefined;
  const listeners = new Set<() => void>();
  const apply = (next: ReadonlySet<string>) => {
    seen = next;
    listeners.forEach((l) => l());
  };
  // Whatever is marked seen before the device answers stays seen.
  const read = Promise.resolve()
    .then(() => store.read())
    .then(parseTips, (): string[] => [])
    .then((saved) => apply(new Set([...saved, ...(seen ?? [])])));

  return {
    /** Undefined until the device has said; then whether this tip has been seen on it. */
    seen: (tip: Tip): boolean | undefined => (seen === undefined ? undefined : seen.has(tip)),
    /** They've been seen: from now on, and from the next launch if the device can keep it. */
    markSeen(...marked: Tip[]) {
      if (seen && marked.every((tip) => seen!.has(tip))) return;
      apply(new Set([...(seen ?? []), ...marked]));
      // After the read, so what was saved before is written back with these rather than over.
      void read.then(() => store.write(serializeTips(seen!))).catch(() => {});
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Settles once the device has answered, either way. */
    read,
  };
}

export const tips = createTips({ read: readTips, write: writeTips });

/** Whether this device has seen the tip: undefined for the moment until it has said. */
export function useTipSeen(tip: Tip): boolean | undefined {
  return useSyncExternalStore(tips.subscribe, () => tips.seen(tip));
}

export const markTipSeen = (...marked: Tip[]) => tips.markSeen(...marked);

/**
 * A tip that comes up one time and no more. It's `up` from when it's `ready`, if this device hasn't
 * seen it, until `end`. `shown` goes with its first moment on the screen, which is what counts as
 * seen: however it ends, by a tap elsewhere or with the app closed, it isn't back.
 */
export function useOnce(tip: Tip, ready: boolean) {
  const due = useTipSeen(tip) === false && ready;
  const [stage, setStage] = useState<'waiting' | 'up' | 'over'>('waiting');
  const start = due && stage === 'waiting';
  useEffect(() => {
    if (start) setStage('up');
  }, [start]);
  return { up: stage === 'up', shown: () => markTipSeen(tip), end: () => setStage('over') };
}

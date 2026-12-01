/**
 * Carrying one read across a page load, on the web.
 *
 * A screen reads ahead for the one it leads to (AppData.warm), and that
 * works while the app stays loaded. In a browser, Join group on the group's
 * page is a real link (GroupGuestScreen says why), so the browser loads the
 * app afresh on /join/ and whatever was read ahead in memory is gone: the
 * join page would start on a loading state for something the page before it
 * already had. So that one read is kept for the tab, in sessionStorage, the
 * way upiReturn.ts keeps its note, and the app takes it in as it starts
 * (AppData.adopt).
 *
 * It is a head start like any other read ahead: the join page still asks the
 * server as it opens, and shows what that says. Only the last read carried
 * is kept, and only for the tab.
 *
 * Only on the web. In the installed app nothing is reloaded between screens,
 * and there is no sessionStorage: every call here does nothing.
 */

const KEY = 'sattle.read-ahead';

/** Past this, what was carried isn't taken in: the page it was read for was left long ago. */
export const CARRIED_FRESH_MS = 5 * 60_000;

export interface Carried {
  key: string;
  value: unknown;
  /** When it was read, by the device's clock. */
  at: number;
}

/** What `raw` holds, if it is a read carried not long ago. Null for anything else: nothing kept, too old, from the future, or not ours. */
export function readCarried(raw: string | null | undefined, now: number): Carried | null {
  if (!raw) return null;
  try {
    const kept = JSON.parse(raw) as { key?: unknown; value?: unknown; at?: unknown };
    if (typeof kept.key !== 'string' || typeof kept.at !== 'number' || kept.value === undefined) return null;
    const age = now - kept.at;
    return age >= 0 && age <= CARRIED_FRESH_MS ? { key: kept.key, value: kept.value, at: kept.at } : null;
  } catch {
    return null;
  }
}

/** Keeps a read for the page this one leads to. `at` is when it was read. */
export function carryRead(key: string, value: unknown, at: number): void {
  try {
    globalThis.sessionStorage?.setItem(KEY, JSON.stringify({ key, value, at }));
  } catch {
    // Storage blocked or full: the next page asks for itself, as it did before this existed.
  }
}

/** The read the page before this one carried over, if there is one and it isn't old. */
export function carriedRead(now = Date.now()): Carried | null {
  try {
    return readCarried(globalThis.sessionStorage?.getItem(KEY), now);
  } catch {
    return null;
  }
}

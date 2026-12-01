/**
 * The phone's UPI apps, asked for before the sheet that lists them is open.
 *
 * Listing them takes a moment: Android reads each app's name and icon, and
 * an iPhone looks every app up and fetches its icon from Apple, which can
 * take seconds. Asked only when Pay by UPI is tapped, that moment is spent
 * with the button spinning. So the screens before ask ahead (`warm`), and the
 * sheet opens on what the phone last said (`recent`).
 *
 * What's kept is a head start, like every read ahead (AppData.warm): the
 * sheet asks again behind it (`ask`), since an app can be installed or removed
 * between the two. The list is the phone's, not an account's, so it's kept
 * here rather than in AppData, and only in memory.
 */

import { upiLauncher } from './launchUpi';
import type { UpiApp } from './upiApps';

/** What the phone said: its UPI apps, or null where it can't list them (see UpiLauncher.apps). */
export interface KnownApps {
  apps: UpiApp[] | null;
  at: number;
}

export interface UpiAppsCache {
  /**
   * Asks the phone now, and keeps what it says. One asking at a time: asked
   * again meanwhile, this waits on that one. Undefined when the phone couldn't
   * be asked, which isn't kept: the next asking may work.
   */
  ask(): Promise<KnownApps | undefined>;
  /** What the phone said within the last `maxAge` ms, if it has. */
  recent(maxAge: number): KnownApps | undefined;
  /** Asks ahead, unless the phone answered within `fresh` ms. Never fails out loud. */
  warm(fresh: number): Promise<KnownApps | undefined>;
}

/** `list` is the launcher's `apps`. With none (a browser, an old build), there's nothing to ask and nothing known. */
export function createUpiAppsCache(list: (() => Promise<UpiApp[] | null>) | null, now: () => number = () => Date.now()): UpiAppsCache {
  let known: KnownApps | undefined;
  let asking: Promise<KnownApps | undefined> | null = null;

  const ask = (): Promise<KnownApps | undefined> => {
    if (!list) return Promise.resolve(undefined);
    if (asking) return asking;
    let listed: Promise<UpiApp[] | null>;
    try {
      listed = list();
    } catch (e) {
      listed = Promise.reject(e);
    }
    const run: Promise<KnownApps | undefined> = listed
      .then(
        (apps) => (known = { apps, at: now() }),
        () => undefined
      )
      .finally(() => {
        if (asking === run) asking = null;
      });
    asking = run;
    return run;
  };

  const recent = (maxAge: number) => (known && now() - known.at < maxAge ? known : undefined);

  return {
    ask,
    recent,
    warm: (fresh) => {
      const kept = recent(fresh);
      return kept ? Promise.resolve(kept) : ask();
    },
  };
}

const launcher = upiLauncher;
/** This phone's. */
export const upiApps = createUpiAppsCache(launcher ? () => launcher.apps() : null);

/** Whether two answers list the same apps, each paid the same way: nothing for the sheet to draw again. */
export function sameApps(a: UpiApp[] | null, b: UpiApp[] | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.length === b.length &&
    a.every((app, i) => {
      const other = b[i]!;
      return app.packageName === other.packageName && app.name === other.name && app.takesLink === other.takesLink && app.icon === other.icon;
    })
  );
}

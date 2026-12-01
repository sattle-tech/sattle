/**
 * Whether Pay by UPI can open at once on what was read ahead, or has to wait
 * for the server as it did before anything was.
 *
 * Who to pay and the phone's UPI apps are asked for before the step that
 * shows them (useSettleFlow, the group's screen). When both were read not
 * long ago, the step opens on them, and nothing is asked again behind it. A
 * UPI ID changed within UPI_HEAD_MS can be the one shown.
 */

import type { UpiPayee } from '@sattle/core';

import type { KnownApps } from './knownApps';
import type { UpiApp } from './upiApps';

/** How old who to pay may be for Pay by UPI to open on it. Past it, the step waits for a fresh answer. */
export const UPI_HEAD_MS = 60_000;
/** The phone's own apps change far less often than a UPI ID might. */
export const UPI_APPS_HEAD_MS = 5 * 60_000;

export type UpiOpening =
  /** Open on these. */
  | { open: true; payee: UpiPayee; apps: UpiApp[] | null }
  /** Nothing to open on: ask now, and open when it's answered. */
  | { open: false };

export function upiOpening({
  payee,
  apps,
  listsApps,
  now,
}: {
  /** Who to pay, as last read, and when. */
  payee: { value: UpiPayee; at: number } | undefined;
  /** What the phone last said of its UPI apps. */
  apps: KnownApps | undefined;
  /** Whether the app lists the phone's UPI apps: false in a browser, which shows a QR code and a link. */
  listsApps: boolean;
  now: number;
}): UpiOpening {
  if (!payee || now - payee.at >= UPI_HEAD_MS) return { open: false };
  if (!listsApps) return { open: true, payee: payee.value, apps: null };
  if (!apps || now - apps.at >= UPI_APPS_HEAD_MS) return { open: false };
  return { open: true, payee: payee.value, apps: apps.apps };
}

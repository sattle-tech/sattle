/**
 * Whether Pay by UPI can open at once on what was read ahead, or has to wait
 * for the server as it did before anything was.
 *
 * Who to pay and the phone's UPI apps are asked for before the step that
 * shows them (useSettleFlow, the group's screen). That answer is a head
 * start: the step opens on it, and the server and the phone are asked again
 * behind it. Money must never follow a UPI ID the server hasn't just
 * confirmed, so the head start is only taken where the payment can be held
 * until that second answer is in: where the app opens the UPI app itself. A
 * browser shows a QR code and a link, paid from outside the page with nothing
 * to hold them, so there only an answer as good as asked now will do.
 */

import type { UpiPayee } from '@sattle/core';

import type { KnownApps } from './knownApps';
import type { UpiApp } from './upiApps';

/**
 * How old what was read ahead may be for Pay by UPI to open on it. Past it,
 * the step waits for a fresh answer.
 */
export const UPI_HEAD_MS = 60_000;
/** The phone's own apps change far less often than a UPI ID might. */
export const UPI_APPS_HEAD_MS = 5 * 60_000;
/** An answer this new is as good as asked now: nothing is asked again behind it. */
export const UPI_CURRENT_MS = 2000;

export type UpiOpening =
  /** Open on these. `check`: ask the server and the phone again behind it, and hold any payment until they've answered. */
  | { open: true; payee: UpiPayee; apps: UpiApp[] | null; check: boolean }
  /** Nothing to open on: ask now, and open when it's answered. */
  | { open: false };

export function upiOpening({
  payee,
  apps,
  holdsPayment,
  now,
}: {
  /** Who to pay, as last read, and when. */
  payee: { value: UpiPayee; at: number } | undefined;
  /** What the phone last said of its UPI apps. */
  apps: KnownApps | undefined;
  /** Whether the app opens the UPI app itself, and so can hold a payment back: false in a browser. */
  holdsPayment: boolean;
  now: number;
}): UpiOpening {
  if (!payee) return { open: false };
  const payeeAge = now - payee.at;
  if (!holdsPayment) {
    // Nothing lists apps here either: the one button, or a QR code.
    return payeeAge < UPI_CURRENT_MS ? { open: true, payee: payee.value, apps: null, check: false } : { open: false };
  }
  if (payeeAge >= UPI_HEAD_MS || !apps || now - apps.at >= UPI_APPS_HEAD_MS) return { open: false };
  return {
    open: true,
    payee: payee.value,
    apps: apps.apps,
    check: payeeAge >= UPI_CURRENT_MS || now - apps.at >= UPI_CURRENT_MS,
  };
}

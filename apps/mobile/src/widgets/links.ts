/**
 * What the app is opened for from outside it, as a link that says what. The
 * home screen widgets each have one: "Add expense" is for a new expense, and
 * "Scan bill" for the camera. And a photo or a PDF of a bill can be shared with
 * the app from another one, and is read.
 *
 * The widgets are drawn outside the app, by ios-widgets on an iPhone and
 * modules/home-widgets on Android. They hold nothing of anyone's, so they can't
 * say which group it's for, and nor can what's shared: the app asks
 * (ui/WidgetAsk.tsx). A message from the admin site, which goes to everyone,
 * can't say either, so one whose button opens a screen that's in a group asks
 * the same way.
 *
 * The phone isn't told that the app takes these links, so no web page can open
 * it with one. Another app on an Android phone could, by naming the app's own
 * screen. It would get what a tap on the widget does and no more: none of them
 * saves anything.
 *
 * Nothing here imports React Native, so it runs under vitest.
 */

import type { GroupSnapshot } from '@sattle/core';

/** `sharedBill` is a file that's waiting to be read (BillScanner.receive). From `group` on, a group's own screens, which only a message opens. */
export type Ask = 'addExpense' | 'scanBill' | 'sharedBill' | 'group' | 'history' | 'stats' | 'groupSettings';

/** Whether it's for a bill, which needs a group kept in rupees and a phone that can read one. */
export const isBill = (ask: Ask): ask is 'scanBill' | 'sharedBill' => ask === 'scanBill' || ask === 'sharedBill';

/** As each widget has them written, and modules/bill-scanner for what's shared on Android. */
const LINKS: ReadonlyMap<string, Ask> = new Map([
  ['sattle://add-expense', 'addExpense'],
  ['sattle://scan-bill', 'scanBill'],
  ['sattle://shared-bill', 'sharedBill'],
]);

/**
 * What a link that opened the app asks for, or null for one that doesn't: a group's link opens the app too. An
 * iPhone has none for a file it's given, only where that file is. The phone's side has taken it by then.
 */
export function askedBy(url: string | null | undefined): Ask | null {
  const link = url?.trim() ?? '';
  return link.startsWith('file:') ? 'sharedBill' : (LINKS.get(link.replace(/\/$/, '')) ?? null);
}

/**
 * The groups it could be for, the one used last first: that's most likely the one they're out
 * with. A bill can be scanned only in a group kept in rupees, as on the group's own screen. What
 * two friends share (Group.pair) is never shown as a group, so it isn't one of them.
 */
export function groupsFor(ask: Ask, groups: readonly GroupSnapshot[]): GroupSnapshot[] {
  // A group's expenses come oldest first. One with none yet was last used when it was made.
  const used = ({ group, expenses }: GroupSnapshot) => expenses[expenses.length - 1]?.createdAt ?? group.createdAt;
  return groups
    .filter(({ group }) => !group.pair && (!isBill(ask) || group.currency === 'INR'))
    .sort((a, b) => Date.parse(used(b)) - Date.parse(used(a)));
}

/**
 * The reads a screen makes that the sync doesn't carry, each named once.
 *
 * A screen that shows one of these asks for it when it opens (useRead). The
 * screen before it asks ahead (AppData.warm), so the next one opens on an
 * answer instead of a loading state. Both go by the entry here, so the one
 * that reads ahead and the one that opens on it can't disagree about what the
 * answer is called, how it's read, or whether it may be kept on the device.
 *
 * Kept on the device (`save`) only when it is the account's own setting and
 * opens nothing. Never when it works as a key (a group's link, its backup
 * key, anything named by a link's token), and never when it is someone else's
 * to give out (where to pay them by UPI): those live in memory, for as long
 * as the app is open.
 *
 * A name that starts `<kind>:<groupId>` goes when the user leaves the group
 * (GROUP_READ in AppData.ts): add a new kind there too.
 */

import type {
  Group,
  GroupGuestView,
  GroupLink,
  HistoryEntry,
  JoinView,
  LedgerBackup,
  ReceiveAddress,
  UpiOnGroupLink,
  UpiPayee,
  UpiProfile,
  WalletConnection,
} from '@sattle/core';
import type { SattleClient } from '../client/SattleClient';
import type { AppData } from './AppData';

export interface Read<T> {
  /** What the answer is kept under (AppData.remember). */
  key: string;
  /** Kept on the device too, across launches. */
  save?: boolean;
  read: (client: SattleClient) => Promise<T>;
}

/**
 * How long what was read by a link's token is opened on by the screen it was
 * read ahead for. Who the link offers to join as, and whether the user is in
 * its group: the join screen asks again as it opens and again as someone
 * joins, so a head start a few minutes old only costs it a redraw. The
 * group's page shows what is owed, and is read moments before it's shown.
 */
export const JOIN_HEAD_MS = 5 * 60_000;
export const GROUP_PAGE_HEAD_MS = 60_000;

/** The start of the name a join view is kept under: the only read a page carries over a page load. */
export const JOIN_VIEW_KEY = 'join:';

export const reads = {
  // -- a group's, for someone in it -------------------------------------------

  /** Everything that has happened in the group. */
  history: (groupId: string): Read<HistoryEntry[]> => ({
    key: `history:${groupId}`,
    save: true,
    read: (c) => c.getHistory(groupId),
  }),
  /** The group's link, or null when it has none. A key to the group: memory only. */
  groupLink: (groupId: string): Read<GroupLink | null> => ({
    key: `link:${groupId}`,
    read: (c) => c.getGroupLink(groupId),
  }),
  /** Whether the user's UPI ID shows on this group's link. Their own setting. */
  upiOnGroupLink: (groupId: string): Read<UpiOnGroupLink> => ({
    key: `upi-link:${groupId}`,
    save: true,
    read: (c) => c.getUpiOnGroupLink(groupId),
  }),
  /** The group's ledger on Nostr, with the key that reads it back: memory only. */
  ledgerBackup: (groupId: string): Read<LedgerBackup> => ({
    key: `ledger:${groupId}`,
    read: (c) => c.getLedgerBackup(groupId),
  }),
  /** Where to pay a member by UPI, for someone who owes them. Their UPI ID, not the user's: memory only. */
  upiPayee: (groupId: string, memberId: string): Read<UpiPayee> => ({
    key: `upi-payee:${groupId}:${memberId}`,
    read: (c) => c.getUpiPayee(groupId, memberId),
  }),

  // -- by a link's token: all of it memory only --------------------------------

  /** Who the group's link offers to join as. */
  joinView: (token: string): Read<JoinView> => ({
    key: `${JOIN_VIEW_KEY}${token}`,
    read: (c) => c.getJoinView(token),
  }),
  /** What the group's page shows to anyone holding its link. */
  groupPage: (token: string): Read<GroupGuestView> => ({
    key: `group-page:${token}`,
    read: (c) => c.getGroupGuestView(token),
  }),
  /** The link's group, when the signed-in user is already in it; null when they aren't. */
  joinedGroup: (token: string): Read<Group | null> => ({
    key: `joined:${token}`,
    read: (c) => c.getJoinedGroup(token),
  }),

  // -- the account's own ways to be paid ---------------------------------------

  wallet: (): Read<WalletConnection> => ({ key: 'wallet', save: true, read: (c) => c.getWalletConnection() }),
  receiveAddress: (): Read<ReceiveAddress> => ({ key: 'receive-address', save: true, read: (c) => c.getReceiveAddress() }),
  upiId: (): Read<UpiProfile> => ({ key: 'upi', save: true, read: (c) => c.getUpiId() }),
};

/**
 * Whether `value` is a JoinView, as far as a screen drawing one needs. What a
 * page carries across a page load (carriedRead.ts) comes back out of storage,
 * where an older version of the app may have put something else: only what
 * passes this is taken in.
 */
export function isJoinView(value: unknown): value is JoinView {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.groupName === 'string' &&
    typeof v.currency === 'string' &&
    typeof v.approveJoins === 'boolean' &&
    Array.isArray(v.members) &&
    v.members.every(
      (m: unknown) =>
        typeof m === 'object' &&
        m !== null &&
        typeof (m as Record<string, unknown>).ref === 'string' &&
        typeof (m as Record<string, unknown>).name === 'string'
    )
  );
}

/**
 * Reads `read` ahead for the screen that will show it (AppData.warm): asked
 * now unless an answer was kept within `fresh` ms, and kept for that screen
 * to open on. Resolves with the answer, or undefined when there's none.
 */
export function warm<T>(appData: AppData, client: SattleClient, read: Read<T>, fresh?: number): Promise<T | undefined> {
  return appData.warm(read.key, () => read.read(client), { fresh, save: read.save });
}

/** What's kept of `read` when it was read within `maxAge` ms; undefined when nothing is, or it's older. */
export function recent<T>(appData: AppData, read: Read<T>, maxAge: number, now = Date.now()): { value: T; at: number } | undefined {
  const kept = appData.recall<T>(read.key);
  return kept && now - kept.at < maxAge ? kept : undefined;
}

/**
 * Asks for `read` now, for a screen that needs the answer before it can go
 * on. One already on its way is waited for instead of asked twice. The answer
 * is kept, and a failure is thrown for the screen to show.
 */
export function readNow<T>(appData: AppData, client: SattleClient, read: Read<T>): Promise<T> {
  return appData.read(read.key, () => read.read(client), read.save ?? false);
}

/**
 * Siri, which is iPhone only, from iOS 27 (siri.ios.ts). Elsewhere there is
 * nothing to hand over or publish, and nothing for Siri to open.
 */

import type { Debt, GroupSnapshot, SyncView } from '@sattle/core';

/** Whether Siri can be asked things of Sattle on this device. */
export const siriAvailable: boolean = false;

/** The account was opened with this sign-in key: Siri's intents may use it. */
export function siriSignedIn(_token: string): void {}

/** Signed out, or the account deleted: Siri forgets the key, and the groups and people it could pick from. */
export function siriSignedOut(): void {}

export interface SiriOpens {
  /** Siri asked to open a group. */
  openGroup: (groupId: string) => void;
  /** Siri asked to pay someone: what the user owes them, in the group it's in. */
  pay: (snapshot: GroupSnapshot, debt: Debt) => void;
  /**
   * The account as the server has it now. What Siri did a moment ago (a
   * spend, a payment) was done there, not in the app, so what the app last
   * saw may be behind it.
   */
  latest: () => Promise<SyncView | null>;
}

/** Keeps what Siri can pick from in step with `view`, and opens what Siri asks the app to open. */
export function useSiri(_view: SyncView | null | undefined, _opens: SiriOpens): void {}

import type { User } from '@sattle/core';

import type { Db } from './db';
import type { FeedbackStore } from './feedbackStore';
import type { NostrLedger } from './nostrLedger';
import type { LnurlClient } from './lnurl';
import type { NwcApi } from './nwc';
import type { PaymentBackend } from './payments';
import type { Repo } from './repo';
import type { WalletStore } from './walletStore';

export type AppEnv = {
  Variables: {
    user: User;
    /** Signed in with a sign-in key that has since been replaced. Only a replay of that replacement may answer. */
    replacedKey?: boolean;
  };
};

/** What every route module gets. */
export interface Ctx {
  /** sattle.db. */
  db: Db;
  /** analytics.db: how the app is used. Never part of a transaction on `db`, which is another file. */
  analyticsDb: Db;
  /** feedback.db: what people have reported, and the replies. Another file too, so never part of a transaction on `db`. */
  feedback: FeedbackStore;
  repo: Repo;
  payments: PaymentBackend;
  wallets: WalletStore;
  /** The group ledger mirrored to Nostr. */
  ledger: NostrLedger;
  /** Opens an NWC connection. A fake in tests. */
  nwc: (uri: string) => NwcApi;
  /** Checks a receive address answers before it's saved. Absent when payments are simulated. */
  lnurl?: Pick<LnurlClient, 'payParams'>;
}

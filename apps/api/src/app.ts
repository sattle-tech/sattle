/**
 * App assembly. The contract is apps/mobile/src/client/ApiClient.ts — one
 * method there, one route in routes/, same shapes.
 *
 * Route modules are split by owner so two people can work in parallel:
 *   routes/accounts.ts     device accounts: a name in, a token out
 *   routes/groups.ts       groups, members, expenses, debts
 *   routes/settlements.ts  direct and manual settlement
 *   routes/payLinks.ts     the public /s/:token: a pay link for one debt, handed out by the group's page
 *   routes/joining.ts      joining with the group link: the public /join/:token, /links/:token/group, POST /join, join requests; and PUT /groups/:id/me, for someone who joined as the wrong person
 *   routes/friends.ts      who the user says is who, what two friends share outside every group, and settling with one of them everywhere at once
 *   routes/groupLinks.ts   /groups/:id/link and the public /g/:token
 *   routes/wallet.ts       the payee's NWC connection
 *   routes/events.ts       server-sent events for payment status
 *   routes/ledger.ts       the group's backup key for its ledger on Nostr
 *   routes/history.ts      what has happened in a group: expenses added, changed and removed, and debts settled
 *   routes/upi.ts          a UPI ID on the account, and paying a debt over UPI
 *   routes/analytics.ts    what the app reports of how it is used, kept in analytics.db for the admin site
 *   routes/sync.ts         GET /sync: everything the main screens show, in one answer the app keeps a copy of
 *   routes/messages.ts     the public GET /messages, and the admin site's /admin/messages, in messages.db
 *   routes/feedback.ts     bugs and feedback from the app (/me/feedback), and the admin site's side (/admin/feedback), in feedback.db
 *   routes/assistant.ts    what Siri asks (/assistant/*, called from the app's Swift intents), and the default group
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';

import { ANALYTICS_HEADERS, SattleError } from '@sattle/core';

import type { AppEnv, Ctx } from './context';
import { openDb, type Db } from './db';
import { createFxService, type FxService } from './fx';
import { STATUS } from './http';
import { feedbackStore } from './feedbackStore';
import { messageStore } from './messageStore';
import { adminOnly, auth, requestLog } from './middleware';
import { NostrLedger } from './nostrLedger';
import { NwcClient, type NwcApi } from './nwc';
import type { PaymentBackend } from './payments';
import { createRepo, type Repo } from './repo';
import { accountRoutes } from './routes/accounts';
import { analyticsRoutes } from './routes/analytics';
import { assistantRoutes } from './routes/assistant';
import type { LnurlClient } from './lnurl';
import { eventRoutes, type EventOptions } from './routes/events';
import { feedbackRoutes, type PictureBytes } from './routes/feedback';
import { friendRoutes } from './routes/friends';
import { groupRoutes } from './routes/groups';
import { groupLinkRoutes } from './routes/groupLinks';
import { historyRoutes } from './routes/history';
import { messageRoutes } from './routes/messages';
import { joinRoutes } from './routes/joining';
import { ledgerRoutes } from './routes/ledger';
import { payLinkRoutes } from './routes/payLinks';
import { rateRoutes } from './routes/rates';
import { settlementRoutes } from './routes/settlements';
import { upiRoutes } from './routes/upi';
import { syncRoutes } from './routes/sync';
import { walletRoutes } from './routes/wallet';
import { createWalletStore, type WalletStore } from './walletStore';

export interface AppDeps {
  /** sattle.db: accounts, groups, expenses, payments. */
  db: Db;
  /** analytics.db. A database of its own in memory unless given: tests that don't look at it needn't make one. */
  analyticsDb?: Db;
  /** messages.db. The same. */
  messagesDb?: Db;
  /** feedback.db. The same. */
  feedbackDb?: Db;
  /** What the admin site sends to every /admin/ route. Without it those routes aren't there. */
  adminToken?: string;
  payments: (repo: Repo, wallets: WalletStore) => PaymentBackend;
  /** Checks a receive address answers before it's saved; without it, any well-formed address is kept. */
  lnurl?: Pick<LnurlClient, 'payParams'>;
  /** Exchange rates, for an expense paid in another currency. Defaults to the real ones, fetched when first asked for. */
  fx?: FxService;
  /** Defaults to a real NwcClient over the URI's relays. */
  nwc?: (uri: string) => NwcApi;
  /** Mirrors the ledger to Nostr. Defaults to one that signs entries but publishes nowhere. */
  ledger?: NostrLedger;
  /** Stream timings; tests shorten them. */
  events?: EventOptions;
  /** Acts as this user when no bearer token is sent. Dev only — unset in production. */
  demoUserId?: string;
  corsOrigin?: string | string[];
  /** What POST /analytics/events keeps in a day, in bytes, in all and from one address; tests lower them. */
  analyticsDailyBytes?: number;
  analyticsAddressDailyBytes?: number;
  /** The most bytes of screenshots taken in and kept (FEEDBACK_PICTURE_BYTES); tests lower them. */
  feedbackPictureBytes?: Partial<PictureBytes>;
  /**
   * Keep a row in analytics_events for each request the server answers
   * (requestLog in middleware.ts). Off unless asked for (REQUEST_LOG=true):
   * every route is then a write, to analytics.db, and its limits aren't
   * settled yet. What the app reports of itself is kept either way.
   */
  requestLog?: boolean;
}

export function createApp(deps: AppDeps) {
  const repo = createRepo(deps.db);
  const wallets = createWalletStore(deps.db);
  const nwc = deps.nwc ?? ((uri: string) => new NwcClient(uri));
  const ledger = deps.ledger ?? new NostrLedger({ db: deps.db, relays: [] });
  const analyticsDb = deps.analyticsDb ?? openDb(':memory:', 'analytics');
  const messagesDb = deps.messagesDb ?? openDb(':memory:', 'messages');
  const ctx: Ctx = {
    db: deps.db,
    analyticsDb,
    feedback: feedbackStore(deps.feedbackDb ?? openDb(':memory:', 'feedback')),
    repo,
    wallets,
    nwc,
    ledger,
    lnurl: deps.lnurl,
    payments: deps.payments(repo, wallets),
  };
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    if (err instanceof SattleError) {
      return c.json({ code: err.code, message: err.message }, STATUS[err.code] ?? 400);
    }
    if (err instanceof SyntaxError) {
      return c.json({ code: 'invalid_input', message: 'Request body isn’t valid JSON.' }, 400);
    }
    console.error(err);
    return c.json({ code: 'internal', message: 'Something went wrong on our side.' }, 500);
  });

  app.notFound((c) => c.json({ code: 'not_found', message: 'No such route.' }, 404));

  app.use(
    '*',
    cors({
      origin: deps.corsOrigin ?? '*',
      // if-none-match: GET /sync asks with the version it has, and is answered 304 when nothing changed.
      allowHeaders: [
        'authorization',
        'content-type',
        'idempotency-key',
        'if-none-match',
        ANALYTICS_HEADERS.device,
        ANALYTICS_HEADERS.session,
      ],
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      exposeHeaders: ['etag'],
      // The app's own headers make every request from the web one a browser asks about first.
      // Ten minutes of the answer saves asking before each.
      maxAge: 600,
    })
  );
  // Before auth, so a request turned away is a row too. Who asked is read once the answer is back.
  if (deps.requestLog) app.use('*', requestLog(analyticsDb, repo));
  app.use('*', auth(repo, deps.demoUserId));
  // Ahead of every route, so none under /admin/ can be added without it: auth lets them all by.
  app.use('/admin/*', adminOnly(deps.adminToken));

  // Public, so the app knows who it can offer to pay before anyone signs in.
  app.get('/health', (c) => c.json({ ok: true, payments: ctx.payments.mode ?? 'simulated' }));
  app.route('/', accountRoutes(ctx));
  app.route('/', groupRoutes(ctx));
  app.route('/', rateRoutes(deps.fx ?? createFxService()));
  app.route('/', settlementRoutes(ctx));
  app.route('/', payLinkRoutes(ctx));
  app.route('/', joinRoutes(ctx));
  app.route('/', friendRoutes(ctx));
  app.route('/', groupLinkRoutes(ctx));
  app.route('/', walletRoutes(ctx));
  app.route('/', eventRoutes(ctx, deps.events));
  app.route('/', ledgerRoutes(ctx));
  app.route('/', historyRoutes(ctx));
  app.route('/', upiRoutes(ctx));
  app.route('/', analyticsRoutes(ctx, { dailyBytes: deps.analyticsDailyBytes, addressDailyBytes: deps.analyticsAddressDailyBytes }));
  app.route('/', syncRoutes(ctx));
  app.route('/', assistantRoutes(ctx));
  app.route('/', messageRoutes(ctx, messageStore(messagesDb)));
  app.route('/', feedbackRoutes(ctx, { pictureBytes: deps.feedbackPictureBytes }));

  return app;
}

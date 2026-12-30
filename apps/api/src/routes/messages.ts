/**
 * Messages to everyone using the app (messages.ts in @sattle/core).
 *
 * GET /messages is public, as there's nothing in a message for anyone to
 * keep from anyone: the app asks for it at every open. It answers with the
 * live messages for the platform and version the app says it is, inside
 * their times (showsFor); how often each shows, and only once someone is in
 * the app, is the app's business. Someone signed in is also sent what they've
 * been answered to something they reported and haven't closed yet
 * (feedback.ts), which nobody else is. The link for the app's Donate row
 * (donate.ts in @sattle/core) comes with them, to the apps that show it.
 *
 * /admin/messages is the admin site's: list, make, change and delete them.
 * So is /admin/donate, which reads and sets the donate link. They need
 * ADMIN_TOKEN (adminOnly in middleware.ts).
 */

import { Hono } from 'hono';
import { z } from 'zod';

import {
  APP_SCREENS,
  MESSAGE_FREQUENCIES,
  MESSAGE_LIMITS,
  MESSAGE_PLATFORMS,
  MESSAGE_STYLES,
  SattleError,
  compareVersions,
  donateUrlFor,
  parseVersion,
  replyMessage,
  showsFor,
  toMessageView,
  type DonateLink,
  type MessageAction,
  type MessageInput,
} from '@sattle/core';

import type { AppEnv, Ctx } from '../context';
import { parse } from '../http';
import type { MessageStore } from '../messageStore';

const text = (max: number) => z.string().trim().min(1).max(max);
const version = z
  .string()
  .trim()
  .max(MESSAGE_LIMITS.version)
  .refine((v) => parseVersion(v) !== null, 'expected a version like 1.4.0');
const time = z.string().refine((t) => Number.isFinite(Date.parse(t)), 'expected a date and time').transform((t) => new Date(t).toISOString());

/** What a button's link may be: a web page, a store listing, an email or a call. Never a script. */
const LINK_SCHEMES = ['https:', 'http:', 'market:', 'itms-apps:', 'mailto:', 'tel:'];
const link = z
  .string()
  .trim()
  .max(MESSAGE_LIMITS.url)
  .refine((u) => {
    try {
      return LINK_SCHEMES.includes(new URL(u).protocol);
    } catch {
      return false;
    }
  }, `expected a link starting with ${LINK_SCHEMES.join(', ')}`);
const action = z
  .object({ label: text(MESSAGE_LIMITS.label), url: link.optional(), screen: z.enum(APP_SCREENS, 'pick one of the app’s screens').optional() })
  .refine((a) => (a.url === undefined) !== (a.screen === undefined), 'needs a link or a screen to open, and not both')
  .transform(({ label, url, screen }): MessageAction => (screen ? { label, screen } : { label, url: url! }));
const image = z
  .string()
  .trim()
  .max(MESSAGE_LIMITS.url)
  .refine((u) => u.startsWith('https://') && URL.canParse(u), 'expected an https:// link to an image');

export const MessageBody = z
  .object({
    name: text(MESSAGE_LIMITS.name),
    style: z.enum(MESSAGE_STYLES),
    title: text(MESSAGE_LIMITS.title),
    body: z.string().trim().max(MESSAGE_LIMITS.body).default(''),
    imageUrl: image.optional(),
    action: action.optional(),
    dismissible: z.boolean(),
    dismissLabel: text(MESSAGE_LIMITS.label).optional(),
    platforms: z.array(z.enum(MESSAGE_PLATFORMS)).min(1, 'pick at least one platform').transform((p) => [...new Set(p)]),
    versionFrom: version.optional(),
    versionBelow: version.optional(),
    versions: z.array(version).max(MESSAGE_LIMITS.versions).optional(),
    frequency: z.enum(MESSAGE_FREQUENCIES),
    intervalHours: z.number().int().min(1).max(MESSAGE_LIMITS.maxIntervalHours).optional(),
    startsAt: time.optional(),
    endsAt: time.optional(),
    priority: z.number().int().min(-MESSAGE_LIMITS.priority).max(MESSAGE_LIMITS.priority).default(0),
    live: z.boolean().default(true),
  })
  // A popup nobody can close has to lead somewhere, or the app is stuck behind it.
  .refine((m) => m.dismissible || m.action, { path: ['action'], message: 'a message that can’t be closed needs a button that leads somewhere' })
  // A banner nobody can close would sit over the top of every screen for good.
  .refine((m) => m.style !== 'banner' || m.dismissible, { path: ['dismissible'], message: 'a banner has to be closable' })
  .refine((m) => m.frequency !== 'interval' || m.intervalHours !== undefined, {
    path: ['intervalHours'],
    message: 'say how many hours apart',
  })
  .refine((m) => !m.versionFrom || !m.versionBelow || compareVersions(m.versionFrom, m.versionBelow) < 0, {
    path: ['versionBelow'],
    message: 'has to be after the version it starts from',
  })
  .refine((m) => !m.startsAt || !m.endsAt || m.startsAt < m.endsAt, { path: ['endsAt'], message: 'has to be after it starts' })
  // What isn't used is left out, so what's kept says only what it does.
  .transform(({ intervalHours, versions, ...m }): MessageInput => ({
    ...m,
    ...(m.frequency === 'interval' ? { intervalHours } : {}),
    ...(versions?.length ? { versions } : {}),
  }));

/**
 * The donate link: a web page, or empty for none. https only, since it's where people pay. Shown by no app at
 * all is fine too: it's kept for later.
 */
const DonateBody = z.object({
  url: z
    .string()
    .trim()
    .max(MESSAGE_LIMITS.url, `a link can be ${MESSAGE_LIMITS.url} characters at most`)
    .refine((u) => u === '' || (/^https:\/\//i.test(u) && URL.canParse(u)), 'expected a link starting with https://'),
  platforms: z.array(z.enum(MESSAGE_PLATFORMS)).transform((p) => [...new Set(p)]),
}) satisfies z.ZodType<DonateLink>;

const Audience = z.object({
  platform: z.enum(MESSAGE_PLATFORMS),
  version: z.string().trim().max(MESSAGE_LIMITS.version).optional(),
  /** "groups,upi,…". A newer app may name some this server doesn't know. */
  screens: z.string().max(2000).transform((s) => s.split(',')).optional(),
});

export function messageRoutes({ repo, feedback }: Pick<Ctx, 'repo' | 'feedback'>, messages: MessageStore) {
  const r = new Hono<AppEnv>();

  /**
   * Public. `{ messages, donateUrl? }`: the live ones for this platform and version now, newest first. With a
   * bearer token for a live account, the replies waiting for that account come before them. A token
   * the server doesn't know gets what anyone does. One whose button opens a screen the app doesn't
   * say it has (`screens`) is left out. `donateUrl` is there only when this platform's app
   * has a donate link to show.
   */
  r.get('/messages', (c) => {
    const audience = parse(Audience, {
      platform: c.req.query('platform'),
      version: c.req.query('version') || undefined,
      screens: c.req.query('screens') || undefined,
    });
    const now = Date.now();
    const shown = messages.all().filter((m) => showsFor(m, { ...audience, now }));
    c.header('Cache-Control', 'no-store');
    // Auth doesn't look on a public route.
    const header = c.req.header('authorization');
    const user = header?.startsWith('Bearer ') ? repo.userByToken(header.slice(7)) : undefined;
    const replies = user ? feedback.unseen(user.id).map(({ report, reply }) => replyMessage(report, reply)) : [];
    const donateUrl = donateUrlFor(messages.donate(), audience.platform);
    return c.json({ messages: [...replies, ...shown.map(toMessageView)], ...(donateUrl ? { donateUrl } : {}) });
  });

  /** Every message, newest first, live or not. */
  r.get('/admin/messages', (c) => c.json(messages.all()));

  r.post('/admin/messages', async (c) => c.json(messages.insert(parse(MessageBody, await c.req.json())), 201));

  /** Replaces it whole: send everything it should say. */
  r.put('/admin/messages/:id', async (c) => {
    const changed = messages.update(c.req.param('id'), parse(MessageBody, await c.req.json()));
    if (!changed) throw new SattleError('not_found', 'That message doesn’t exist.');
    return c.json(changed);
  });

  r.delete('/admin/messages/:id', (c) => {
    if (!messages.remove(c.req.param('id'))) throw new SattleError('not_found', 'That message doesn’t exist.');
    return c.json({ ok: true });
  });

  /** The link for the app's Donate row, and which apps show it. */
  r.get('/admin/donate', (c) => c.json(messages.donate()));

  /** Sets both. An empty `url` takes the row away everywhere. */
  r.put('/admin/donate', async (c) => c.json(messages.setDonate(parse(DonateBody, await c.req.json()))));

  return r;
}

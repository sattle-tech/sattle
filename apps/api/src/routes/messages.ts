/**
 * Messages to everyone using the app (messages.ts in @sattle/core).
 *
 * GET /messages is public: the app asks for it at every open, signed in or
 * not, so an update can reach someone still on the welcome screen. It
 * answers with the live messages for the platform and version the app says
 * it is, inside their times (showsFor); how often each shows is the device's
 * business.
 *
 * /admin/messages is the admin site's: list, make, change and delete them.
 * It needs ADMIN_TOKEN (AppDeps.adminToken), sent as a bearer token by the
 * site's server, never by a browser. Without one set, the routes aren't
 * there at all (404): a server that hasn't been given a token can't have one
 * guessed.
 */

import { timingSafeEqual } from 'node:crypto';

import { Hono } from 'hono';
import { z } from 'zod';

import {
  MESSAGE_FREQUENCIES,
  MESSAGE_LIMITS,
  MESSAGE_PLATFORMS,
  MESSAGE_STYLES,
  SattleError,
  compareVersions,
  parseVersion,
  showsFor,
  toMessageView,
  type MessageInput,
} from '@sattle/core';

import type { AppEnv } from '../context';
import { parse } from '../http';
import type { MessageStore } from '../messageStore';

const text = (max: number) => z.string().trim().min(1).max(max);
const version = z
  .string()
  .trim()
  .max(MESSAGE_LIMITS.version)
  .refine((v) => parseVersion(v) !== null, 'expected a version like 1.4.0');
const time = z.string().refine((t) => Number.isFinite(Date.parse(t)), 'expected a date and time').transform((t) => new Date(t).toISOString());

/** What a button may open: a web page, a store listing, an email or a call. Never a script. */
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
    action: z.object({ label: text(MESSAGE_LIMITS.label), url: link }).optional(),
    dismissible: z.boolean(),
    dismissLabel: text(MESSAGE_LIMITS.label).optional(),
    accent: z.string().regex(/^#[0-9a-f]{6}$/i, 'expected a colour like #0B57D0').optional(),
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

const Audience = z.object({
  platform: z.enum(MESSAGE_PLATFORMS),
  version: z.string().trim().max(MESSAGE_LIMITS.version).optional(),
});

/** Whether `given` is the admin token, without the time it takes saying how much of it was right. */
function sameToken(given: string, token: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function messageRoutes(messages: MessageStore, { adminToken }: { adminToken?: string }) {
  const r = new Hono<AppEnv>();

  /** Public. `{ messages }`: the live ones for this platform and version now, newest first. */
  r.get('/messages', (c) => {
    const audience = parse(Audience, { platform: c.req.query('platform'), version: c.req.query('version') || undefined });
    const now = Date.now();
    const shown = messages.all().filter((m) => showsFor(m, { ...audience, now }));
    c.header('Cache-Control', 'no-store');
    return c.json({ messages: shown.map(toMessageView) });
  });

  r.use('/admin/*', async (c, next) => {
    if (!adminToken) throw new SattleError('not_found', 'Not found.');
    const header = c.req.header('authorization') ?? '';
    if (!header.startsWith('Bearer ') || !sameToken(header.slice(7), adminToken)) {
      throw new SattleError('unauthorized', 'That isn’t the admin token.');
    }
    await next();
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

  return r;
}

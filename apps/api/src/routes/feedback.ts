/**
 * Bugs and feedback (feedback.ts in @sattle/core), kept in feedback.db.
 *
 * /me/feedback is the app's, for whoever is signed in: send a report, then
 * its screenshots one by one, and read back what they've sent with what it
 * was answered. The text goes first, so a report whose screenshots can't be
 * got through on a bad connection still arrives.
 *
 * /admin/feedback is the admin site's, behind the admin token (adminOnly, on
 * every /admin/ route in app.ts): read them, answer, mark them done, delete
 * them. An answer reaches the app in GET /messages (routes/messages.ts),
 * which the app asks at each open.
 */

import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import {
  ANALYTICS_HEADERS,
  ANALYTICS_LIMITS,
  FEEDBACK_KINDS,
  FEEDBACK_LIMITS,
  MESSAGE_LIMITS,
  MESSAGE_PLATFORMS,
  SattleError,
  type FeedbackReport,
} from '@sattle/core';

import type { AppEnv, Ctx } from '../context';
import type { StoredReport } from '../feedbackStore';
import { parse } from '../http';
import { idempotency } from '../middleware';

const DAY_MS = 86_400_000;

const MB = 1024 * 1024;

/**
 * Bytes of screenshots, so they can't fill the disk, which the payments are
 * on too. Anyone can make an account, so a limit for each isn't enough.
 */
export const FEEDBACK_PICTURE_BYTES = {
  /** From one account in 24 hours: a day of reports with four ordinary screenshots each, and no more of everyone's share. */
  accountDay: 15 * MB,
  /** From everyone in 24 hours. */
  day: 100 * MB,
  /** Kept in all. Past it, the oldest on reports marked done make room (FeedbackStore.makeRoom). */
  total: 1024 * MB,
};
export type PictureBytes = typeof FEEDBACK_PICTURE_BYTES;

/** How long after it's sent a report still takes screenshots: long enough to try again, not to change it later. */
const PICTURES_FOR_MS = DAY_MS;

const ReportBody = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  text: z.string().trim().min(1).max(FEEDBACK_LIMITS.text),
  platform: z.enum(MESSAGE_PLATFORMS).optional(),
  appVersion: z.string().trim().min(1).max(MESSAGE_LIMITS.version).optional(),
});
const PictureBody = z.object({ jpeg: z.base64() });
const ReplyBody = z.object({ text: z.string().trim().min(1).max(FEEDBACK_LIMITS.reply) });
const DoneBody = z.object({ done: z.boolean() });
const ListQuery = z.object({ done: z.stringbool({ truthy: ['true'], falsy: ['false'] }).optional() });

/** The bytes every JPEG starts with. What the admin site is given is shown as a picture, so nothing else is taken. */
const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

export function feedbackRoutes(
  { db, repo, feedback }: Ctx,
  { pictureBytes }: { pictureBytes?: Partial<PictureBytes> } = {}
) {
  const most = { ...FEEDBACK_PICTURE_BYTES, ...pictureBytes };
  const r = new Hono<AppEnv>();
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const gone = () => new SattleError('not_found', 'That report doesn’t exist.');
  const id = (v: string | undefined) => (v?.trim() && v.length <= ANALYTICS_LIMITS.id ? v.trim() : undefined);

  /**
   * Sends one: `{ id }`, which is where its screenshots go. Only the id, since the answer to an
   * idempotent request is kept in sattle.db, and what they wrote belongs in feedback.db alone.
   *   over FEEDBACK_LIMITS.perDay from this account in 24 hours → 429 conflict
   */
  r.post('/me/feedback', idempotency(db), async (c) => {
    const input = parse(ReportBody, await c.req.json());
    const user = c.get('user');
    if (feedback.sentSince(user.id, ago(DAY_MS)) >= FEEDBACK_LIMITS.perDay) {
      return c.json({ code: 'conflict', message: 'That’s a lot for one day. Try again tomorrow.' }, 429);
    }
    const from = { deviceId: id(c.req.header(ANALYTICS_HEADERS.device)), sessionId: id(c.req.header(ANALYTICS_HEADERS.session)) };
    return c.json({ id: feedback.insert(user.id, input, from) }, 201);
  });

  const sized = bodyLimit({
    // Base64 is four characters for three bytes, and there's a little JSON around it.
    maxSize: Math.ceil((FEEDBACK_LIMITS.pictureBytes * 4) / 3) + 1024,
    onError: (c) => c.json({ code: 'invalid_input', message: 'That screenshot is too big.' }, 413),
  });

  /**
   * One of its screenshots, by where it comes: 0 to 3. Sending the same one
   * again replaces it, so a retry after a lost answer adds nothing.
   *   past FEEDBACK_PICTURE_BYTES for the day, this account's or everyone's → 429 conflict
   *   no room left, and nothing on a report marked done to make some → 429 conflict
   */
  r.put('/me/feedback/:id/pictures/:n{[0-9]}', sized, async (c) => {
    const report = feedback.get(c.req.param('id'));
    if (!report || report.userId !== c.get('user').id) throw gone();
    const n = Number(c.req.param('n'));
    if (n >= FEEDBACK_LIMITS.pictures) throw new SattleError('invalid_input', `A report takes ${FEEDBACK_LIMITS.pictures} screenshots.`);
    if (report.createdAt < ago(PICTURES_FOR_MS)) throw new SattleError('conflict', 'That report was sent too long ago to add to.');
    const jpeg = Buffer.from(parse(PictureBody, await c.req.json()).jpeg, 'base64');
    if (!isJpeg(jpeg)) throw new SattleError('invalid_input', 'That screenshot isn’t a JPEG.');
    const today = feedback.pictureBytesSince(ago(DAY_MS));
    const theirs = feedback.pictureBytesSince(ago(DAY_MS), report.userId);
    if (theirs + jpeg.byteLength > most.accountDay || today + jpeg.byteLength > most.day) {
      return c.json({ code: 'conflict', message: 'No more screenshots can be taken today.' }, 429);
    }
    if (!feedback.makeRoom(jpeg.byteLength, most.total)) {
      return c.json({ code: 'conflict', message: 'No more screenshots can be taken right now.' }, 429);
    }
    feedback.putPicture(report.id, n, jpeg);
    return c.json({ ok: true });
  });

  /** What they've sent, newest first, with what each was answered. */
  r.get('/me/feedback', (c) => c.json(feedback.ofUser(c.get('user').id)));

  /** They've read a reply to them, so it isn't put up again. */
  r.post('/me/feedback/replies/:id/seen', (c) => {
    if (!feedback.see(c.req.param('id'), c.get('user').id)) throw new SattleError('not_found', 'That reply doesn’t exist.');
    return c.json({ ok: true });
  });

  const forAdmin = ({ userId, ...report }: StoredReport): FeedbackReport => ({
    ...report,
    user: { id: userId, displayName: repo.userById(userId)?.displayName ?? '' },
  });
  const found = (reportId: string) => {
    const report = feedback.get(reportId);
    if (!report) throw gone();
    return report;
  };

  /** Everyone's, the newest 500: all of them, those marked done (`?done=true`), or those not (`?done=false`). */
  r.get('/admin/feedback', (c) => c.json(feedback.all(parse(ListQuery, { done: c.req.query('done') }).done).map(forAdmin)));

  r.get('/admin/feedback/:id', (c) => c.json(forAdmin(found(c.req.param('id')))));

  /** One of its screenshots, from 0. */
  r.get('/admin/feedback/:id/pictures/:n{[0-9]}', (c) => {
    const jpeg = feedback.picture(c.req.param('id'), Number(c.req.param('n')));
    if (!jpeg) throw new SattleError('not_found', 'That screenshot doesn’t exist.');
    return c.body(new Uint8Array(jpeg), 200, {
      'content-type': 'image/jpeg',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    });
  });

  /** Answers it: `{ text }`. The person sees it the next time their app opens. */
  r.post('/admin/feedback/:id/replies', async (c) => {
    const { id: reportId } = found(c.req.param('id'));
    feedback.reply(reportId, parse(ReplyBody, await c.req.json()).text);
    return c.json(forAdmin(found(reportId)), 201);
  });

  /** Marks it dealt with, or not after all: `{ done }`. The person isn't told. */
  r.put('/admin/feedback/:id', async (c) => {
    const { id: reportId } = found(c.req.param('id'));
    feedback.setDone(reportId, parse(DoneBody, await c.req.json()).done);
    return c.json(forAdmin(found(reportId)));
  });

  r.delete('/admin/feedback/:id', (c) => {
    if (!feedback.remove(c.req.param('id'))) throw gone();
    return c.json({ ok: true });
  });

  return r;
}

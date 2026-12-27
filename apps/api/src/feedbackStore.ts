/**
 * Bugs and feedback, in feedback.db (see db.ts): the reports, their
 * screenshots, and the admin site's replies. A file of its own because the
 * screenshots are far bigger than anything in sattle.db, which is copied
 * whole before every deploy and every day.
 */

import type { Feedback, FeedbackInput, FeedbackKind, FeedbackReply, FeedbackReport, MessagePlatform } from '@sattle/core';

import type { Db } from './db';
import { newId, nowIso } from './repo';

type ReportRow = {
  id: string;
  user_id: string;
  kind: string;
  text: string;
  platform: string | null;
  app_version: string | null;
  device_id: string | null;
  session_id: string | null;
  created_at: string;
  done_at: string | null;
  pictures: number;
};
type ReplyRow = { id: string; text: string; created_at: string; seen_at: string | null };

/** A report as it's kept: whose it is by id, without their name, which is sattle.db's. */
export type StoredReport = Omit<FeedbackReport, 'user'> & { userId: string };

export type FeedbackStore = ReturnType<typeof feedbackStore>;

const toReply = (r: ReplyRow): FeedbackReply => ({
  id: r.id,
  text: r.text,
  createdAt: r.created_at,
  ...(r.seen_at ? { seenAt: r.seen_at } : {}),
});

/** How many reports a list gives, newest first. */
const LISTED = { mine: 50, all: 500 };

export function feedbackStore(db: Db) {
  const report = `SELECT r.*, (SELECT COUNT(*) FROM pictures p WHERE p.report_id = r.id) AS pictures FROM reports r`;
  const q = {
    insert: db.prepare(
      `INSERT INTO reports (id, user_id, kind, text, platform, app_version, device_id, session_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    byId: db.prepare(`${report} WHERE r.id = ?`),
    all: db.prepare(`${report} ORDER BY r.created_at DESC LIMIT ${LISTED.all}`),
    ofUser: db.prepare(`${report} WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT ${LISTED.mine}`),
    sentSince: db.prepare('SELECT COUNT(*) AS n FROM reports WHERE user_id = ? AND created_at > ?'),
    setDone: db.prepare('UPDATE reports SET done_at = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM reports WHERE id = ?'),
    removeOfUser: db.prepare('DELETE FROM reports WHERE user_id = ?'),
    putPicture: db.prepare(
      `INSERT INTO pictures (report_id, position, bytes, created_at, jpeg) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (report_id, position) DO UPDATE SET bytes = excluded.bytes, created_at = excluded.created_at, jpeg = excluded.jpeg`
    ),
    picture: db.prepare('SELECT jpeg FROM pictures WHERE report_id = ? ORDER BY position LIMIT 1 OFFSET ?'),
    pictureBytes: db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM pictures WHERE created_at > ?'),
    replies: db.prepare('SELECT * FROM replies WHERE report_id = ? ORDER BY created_at'),
    insertReply: db.prepare('INSERT INTO replies (id, report_id, text, created_at) VALUES (?, ?, ?, ?)'),
    unseen: db.prepare(
      `SELECT p.*, r.id AS report, r.kind FROM replies p JOIN reports r ON r.id = p.report_id
       WHERE r.user_id = ? AND p.seen_at IS NULL ORDER BY p.created_at DESC`
    ),
    // The first time it was seen stands.
    see: db.prepare(
      `UPDATE replies SET seen_at = COALESCE(seen_at, ?)
       WHERE id = ? AND report_id IN (SELECT id FROM reports WHERE user_id = ?)`
    ),
  };

  const toReport = (r: ReportRow): StoredReport => ({
    id: r.id,
    userId: r.user_id,
    kind: r.kind as FeedbackKind,
    text: r.text,
    pictures: r.pictures,
    createdAt: r.created_at,
    replies: (q.replies.all(r.id) as ReplyRow[]).map(toReply),
    ...(r.platform ? { platform: r.platform as MessagePlatform } : {}),
    ...(r.app_version ? { appVersion: r.app_version } : {}),
    ...(r.device_id ? { deviceId: r.device_id } : {}),
    ...(r.session_id ? { sessionId: r.session_id } : {}),
    ...(r.done_at ? { doneAt: r.done_at } : {}),
  });

  return {
    insert(userId: string, input: FeedbackInput, from: { deviceId?: string; sessionId?: string }): string {
      const id = newId('fb');
      q.insert.run(
        id, userId, input.kind, input.text, input.platform ?? null, input.appVersion ?? null,
        from.deviceId ?? null, from.sessionId ?? null, nowIso()
      );
      return id;
    },
    get(id: string): StoredReport | undefined {
      const r = q.byId.get(id) as ReportRow | undefined;
      return r && toReport(r);
    },
    /** Newest first, with what each was answered. */
    all: () => (q.all.all() as ReportRow[]).map(toReport),
    /** One person's own, newest first, without what only the admin site needs. */
    ofUser: (userId: string): Feedback[] =>
      (q.ofUser.all(userId) as ReportRow[]).map(toReport).map(({ id, kind, text, pictures, createdAt, replies }) => ({
        id, kind, text, pictures, createdAt, replies,
      })),
    sentSince: (userId: string, since: string) => (q.sentSince.get(userId, since) as { n: number }).n,
    setDone(id: string, done: boolean) {
      q.setDone.run(done ? nowIso() : null, id);
    },
    /** The report, its screenshots and its replies. Whether there was one. */
    remove: (id: string) => Number(q.remove.run(id).changes) > 0,
    /** Everything an account ever sent. For when the account is deleted. */
    forgetUser(userId: string) {
      q.removeOfUser.run(userId);
    },

    putPicture(reportId: string, position: number, jpeg: Uint8Array) {
      q.putPicture.run(reportId, position, jpeg.byteLength, nowIso(), jpeg);
    },
    /** The nth screenshot it has, from 0: one that never arrived leaves no gap. */
    picture: (reportId: string, n: number) => (q.picture.get(reportId, n) as { jpeg: Uint8Array } | undefined)?.jpeg,
    /** Bytes of screenshots taken in since then, from everyone. */
    pictureBytesSince: (since: string) => (q.pictureBytes.get(since) as { n: number }).n,

    reply(reportId: string, text: string) {
      q.insertReply.run(newId('re'), reportId, text, nowIso());
    },
    /** What this person has been answered and hasn't closed yet, newest first, with the report each is to. */
    unseen: (userId: string) =>
      (q.unseen.all(userId) as (ReplyRow & { report: string; kind: string })[]).map((r) => ({
        report: { id: r.report, kind: r.kind as FeedbackKind },
        reply: toReply(r),
      })),
    /** Whether it's a reply to them. */
    see: (replyId: string, userId: string) => Number(q.see.run(nowIso(), replyId, userId).changes) > 0,
  };
}

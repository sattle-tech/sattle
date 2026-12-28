import { describe, expect, it, vi } from 'vitest';

import { FEEDBACK_LIMITS, type AppMessageView, type Feedback, type FeedbackReport } from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import { SimulatedPayments } from './payments';
import type { PictureBytes } from './routes/feedback';

const ADMIN = 'a'.repeat(64);

/** The start of a JPEG, and then `size` bytes of nothing. */
const jpeg = (size = 40, fill = 0) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, fill)]).toString('base64');

async function setup({ adminToken = ADMIN as string | undefined, feedbackPictureBytes = {} as Partial<PictureBytes> } = {}) {
  const db = openDb(':memory:');
  const feedbackDb = openDb(':memory:', 'feedback');
  const app = createApp({
    db,
    feedbackDb,
    adminToken,
    feedbackPictureBytes,
    payments: (repo) => new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  const raw = (method: string, path: string, body?: unknown, token: string | null = ADMIN, more: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...more },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  async function call<T = unknown>(...args: Parameters<typeof raw>) {
    const res = await raw(...args);
    return { status: res.status, body: (await res.json()) as T };
  }
  const account = async (displayName: string) => {
    const { body } = await call<{ user: { id: string }; token: string }>('POST', '/accounts', { displayName }, null);
    return { id: body.user.id, token: body.token };
  };
  const send = async (token: string, over: object = {}, more: Record<string, string> = {}) =>
    call<{ id: string }>('POST', '/me/feedback', { kind: 'bug', text: 'Save does nothing', platform: 'android', appVersion: '1.1.0', ...over }, token, more);
  const messages = async (token: string | null) =>
    (await call<{ messages: AppMessageView[] }>('GET', '/messages?platform=android&version=1.1.0', undefined, token)).body.messages;
  const riya = await account('Riya');
  return { db, feedbackDb, raw, call, account, send, messages, riya };
}

describe('sending a report', () => {
  it('reaches the admin site with who sent it, from what, and its screenshots', async () => {
    const { call, raw, send, riya } = await setup();
    const sent = await send(riya.token, { text: '  Save does nothing\nTwice.  ' }, { 'x-sattle-device': 'd-1', 'x-sattle-session': 's-1' });
    expect(sent.status).toBe(201);
    expect(sent.body).toEqual({ id: expect.stringMatching(/^fb-/) });
    const { id } = sent.body;
    for (const n of [0, 1]) expect((await call('PUT', `/me/feedback/${id}/pictures/${n}`, { jpeg: jpeg(40, n) }, riya.token)).status).toBe(200);

    const [report] = (await call<FeedbackReport[]>('GET', '/admin/feedback')).body;
    expect(report).toEqual({
      id, kind: 'bug', text: 'Save does nothing\nTwice.', pictures: 2, createdAt: expect.any(String), replies: [],
      user: { id: riya.id, displayName: 'Riya' }, platform: 'android', appVersion: '1.1.0', deviceId: 'd-1', sessionId: 's-1',
    });
    expect((await call('GET', `/admin/feedback/${id}`)).body).toEqual(report);

    const picture = await raw('GET', `/admin/feedback/${id}/pictures/1`);
    expect(picture.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await picture.arrayBuffer()).toString('base64')).toBe(jpeg(40, 1));
    expect((await call('GET', `/admin/feedback/${id}/pictures/2`)).status).toBe(404);
  });

  it('sent again after a lost answer is one report with the same screenshots', async () => {
    const { call, send, riya, db } = await setup();
    const key = { 'idempotency-key': 'k-1' };
    const first = await send(riya.token, {}, key);
    await call('PUT', `/me/feedback/${first.body.id}/pictures/0`, { jpeg: jpeg() }, riya.token);
    const again = await send(riya.token, {}, key);
    expect(again.body).toEqual(first.body);
    await call('PUT', `/me/feedback/${first.body.id}/pictures/0`, { jpeg: jpeg() }, riya.token);
    expect((await call<Feedback[]>('GET', '/me/feedback', undefined, riya.token)).body).toMatchObject([{ id: first.body.id, pictures: 1 }]);
    // The answer kept for the retry is in sattle.db, which is backed up: nothing they wrote is in it.
    expect(JSON.stringify(db.prepare('SELECT * FROM idempotency_keys').all())).not.toContain('Save does nothing');
  });

  it('needs an account, something written, and a kind it knows', async () => {
    const { call, send, riya } = await setup();
    expect((await call('POST', '/me/feedback', { kind: 'bug', text: 'Hi' }, null)).status).toBe(401);
    for (const over of [{ text: '   ' }, { text: 'x'.repeat(FEEDBACK_LIMITS.text + 1) }, { kind: 'praise' }]) {
      expect((await send(riya.token, over)).status).toBe(400);
    }
  });

  it('takes four screenshots, each a JPEG of a size, on their own report, within a day of it', async () => {
    const { call, send, riya, account } = await setup();
    const { id } = (await send(riya.token)).body;
    const put = (n: number, body: unknown, token = riya.token) => call('PUT', `/me/feedback/${id}/pictures/${n}`, body, token);
    expect((await put(3, { jpeg: jpeg() })).status).toBe(200);
    expect((await put(4, { jpeg: jpeg() })).status).toBe(400);
    expect((await put(0, { jpeg: Buffer.from('<svg onload="alert(1)"/>').toString('base64') })).status).toBe(400);
    expect((await put(0, { jpeg: 'not base64!' })).status).toBe(400);
    expect((await put(0, { jpeg: jpeg(FEEDBACK_LIMITS.pictureBytes - 4) })).status).toBe(200);
    expect((await put(0, { jpeg: jpeg(FEEDBACK_LIMITS.pictureBytes + 4096) })).status).toBe(413);
    const other = await account('Aman');
    expect((await put(0, { jpeg: jpeg() }, other.token)).status).toBe(404);

    vi.useFakeTimers({ now: Date.now() + 25 * 3_600_000, toFake: ['Date'] });
    try {
      expect((await put(1, { jpeg: jpeg() })).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops at a day’s worth from one account, and a day’s worth of screenshots from everyone', async () => {
    const { call, send, riya, account } = await setup({ feedbackPictureBytes: { day: 100 } });
    let last = '';
    for (let i = 0; i < FEEDBACK_LIMITS.perDay; i++) last = (await send(riya.token)).body.id;
    expect((await send(riya.token)).status).toBe(429);
    const aman = await account('Aman');
    const theirs = await send(aman.token);
    expect(theirs.status).toBe(201);
    expect((await call('PUT', `/me/feedback/${last}/pictures/0`, { jpeg: jpeg(60) }, riya.token)).status).toBe(200);
    expect((await call('PUT', `/me/feedback/${theirs.body.id}/pictures/0`, { jpeg: jpeg(60) }, aman.token)).status).toBe(429);
  });

  it('gives one account a share of the day’s screenshots, and leaves the rest to others', async () => {
    const { call, send, riya, account } = await setup({ feedbackPictureBytes: { accountDay: 100 } });
    const put = async (token: string) => (await call('PUT', `/me/feedback/${(await send(token)).body.id}/pictures/0`, { jpeg: jpeg(60) }, token)).status;
    expect(await put(riya.token)).toBe(200);
    expect(await put(riya.token)).toBe(429);
    expect(await put((await account('Aman')).token)).toBe(200);
  });

  it('when there’s no room left, takes the oldest screenshots off reports marked done, and never off an open one', async () => {
    // Each is 64 bytes, so three fit.
    const { call, send, riya } = await setup({ feedbackPictureBytes: { total: 200 } });
    const put = async (id: string, n = 0) => (await call('PUT', `/me/feedback/${id}/pictures/${n}`, { jpeg: jpeg(60) }, riya.token)).status;
    const report = async (text: string) => (await send(riya.token, { text })).body.id;
    const kept = async () =>
      Object.fromEntries((await call<FeedbackReport[]>('GET', '/admin/feedback')).body.map((r) => [r.text, r.pictures]));
    const [open, done] = [await report('open'), await report('done')];
    expect([await put(open), await put(done, 0), await put(done, 1)]).toEqual([200, 200, 200]);

    // Nothing is done yet, so there's nothing to make room with. The words still arrive.
    const next = await report('next');
    expect(await put(next)).toBe(429);
    expect(await kept()).toEqual({ open: 1, done: 2, next: 0 });

    await call('POST', `/admin/feedback/${done}/replies`, { text: 'Fixed' });
    await call('PUT', `/admin/feedback/${done}`, { done: true });
    expect(await put(next)).toBe(200);
    expect(await kept()).toEqual({ open: 1, done: 1, next: 1 });
    expect(await put(next, 1)).toBe(200);
    expect(await kept()).toEqual({ open: 1, done: 0, next: 2 });
    expect(await put(next, 2)).toBe(429);
    expect(await kept()).toEqual({ open: 1, done: 0, next: 2 });
    expect((await call<FeedbackReport>('GET', `/admin/feedback/${done}`)).body).toMatchObject({ text: 'done', replies: [{ text: 'Fixed' }] });
  });
});

describe('answering one', () => {
  it('goes to the person who sent it and nobody else, until they close it', async () => {
    const { call, send, messages, riya, account } = await setup();
    const aman = await account('Aman');
    const { id } = (await send(riya.token)).body;
    const answered = await call<FeedbackReport>('POST', `/admin/feedback/${id}/replies`, { text: 'Fixed in 1.2. Thank you!' });
    expect(answered.status).toBe(201);
    const reply = answered.body.replies[0]!;

    expect(await messages(aman.token)).toEqual([]);
    expect(await messages(null)).toEqual([]);
    expect(await messages('no-such-token')).toEqual([]);
    expect(await messages(riya.token)).toMatchObject([
      { id: reply.id, replyTo: id, style: 'popup', title: 'About the bug you reported', body: 'Fixed in 1.2. Thank you!', dismissible: true },
    ]);

    expect((await call('POST', `/me/feedback/replies/${reply.id}/seen`, undefined, aman.token)).status).toBe(404);
    expect((await messages(riya.token)).length).toBe(1);
    expect((await call('POST', `/me/feedback/replies/${reply.id}/seen`, undefined, riya.token)).status).toBe(200);
    expect(await messages(riya.token)).toEqual([]);

    // Still under what they sent, and the admin site can tell when they saw it.
    const mine = (await call<Feedback[]>('GET', '/me/feedback', undefined, riya.token)).body;
    expect(mine).toMatchObject([{ id, replies: [{ text: 'Fixed in 1.2. Thank you!', seenAt: expect.any(String) }] }]);
    expect(Object.keys(mine[0]!)).not.toContain('deviceId');
    const seenAt = mine[0]!.replies[0]!.seenAt;
    await call('POST', `/me/feedback/replies/${reply.id}/seen`, undefined, riya.token);
    expect((await call<FeedbackReport>('GET', `/admin/feedback/${id}`)).body.replies[0]!.seenAt).toBe(seenAt);
    expect((await call('GET', '/me/feedback', undefined, aman.token)).body).toEqual([]);
  });

  it('can be marked done and not done, and deleted with everything on it', async () => {
    const { call, send, riya, feedbackDb } = await setup();
    const { id } = (await send(riya.token)).body;
    await call('PUT', `/me/feedback/${id}/pictures/0`, { jpeg: jpeg() }, riya.token);
    await call('POST', `/admin/feedback/${id}/replies`, { text: 'Looking' });
    expect((await call<FeedbackReport>('PUT', `/admin/feedback/${id}`, { done: true })).body.doneAt).toEqual(expect.any(String));
    expect((await call<FeedbackReport>('PUT', `/admin/feedback/${id}`, { done: false })).body.doneAt).toBeUndefined();
    expect((await call('DELETE', `/admin/feedback/${id}`)).status).toBe(200);
    expect((await call('DELETE', `/admin/feedback/${id}`)).status).toBe(404);
    expect((await call('POST', `/admin/feedback/${id}/replies`, { text: 'Hi' })).status).toBe(404);
    for (const table of ['reports', 'pictures', 'replies']) {
      expect(feedbackDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });
});

describe('the admin site’s list', () => {
  it('is the newest 500 of what it asks for, so an old open report isn’t lost behind newer done ones', async () => {
    const { call, send, riya, feedbackDb } = await setup();
    const { id } = (await send(riya.token, { text: 'old and open' })).body;
    const insert = feedbackDb.prepare('INSERT INTO reports (id, user_id, kind, text, created_at, done_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (let n = 0; n < 501; n++) insert.run(`fb-done-${n}`, riya.id, 'bug', `done ${n}`, new Date(Date.now() + 1000 + n).toISOString(), new Date().toISOString());
    const list = async (query: string) => (await call<FeedbackReport[]>('GET', `/admin/feedback${query}`)).body;

    expect((await list('?done=false')).map((r) => r.id)).toEqual([id]);
    const done = await list('?done=true');
    expect(done).toHaveLength(500);
    expect(done[0]!.text).toBe('done 500');
    expect(done.every((r) => r.doneAt)).toBe(true);
    const all = await list('');
    expect(all).toHaveLength(500);
    expect(all.some((r) => r.id === id)).toBe(false);
    expect((await call('GET', '/admin/feedback?done=maybe')).status).toBe(400);
  });
});

describe('who can read them', () => {
  it('only the admin token, on every route, and none are there without one set', async () => {
    const { call, send, riya } = await setup();
    const { id } = (await send(riya.token)).body;
    await call('PUT', `/me/feedback/${id}/pictures/0`, { jpeg: jpeg() }, riya.token);
    const routes: [string, string, unknown?][] = [
      ['GET', '/admin/feedback'],
      ['GET', `/admin/feedback/${id}`],
      ['GET', `/admin/feedback/${id}/pictures/0`],
      ['POST', `/admin/feedback/${id}/replies`, { text: 'Hi' }],
      ['PUT', `/admin/feedback/${id}`, { done: true }],
      ['DELETE', `/admin/feedback/${id}`],
    ];
    const off = await setup({ adminToken: '' });
    for (const [method, path, body] of routes) {
      for (const token of [null, riya.token, 'b'.repeat(64)]) expect((await call(method, path, body, token)).status).toBe(401);
      expect((await off.call(method, path, body)).status).toBe(404);
    }
    expect((await call<FeedbackReport>('GET', `/admin/feedback/${id}`)).body).toMatchObject({ replies: [] });
  });

  it('nobody, once the account is deleted: it goes with it, and another’s stays', async () => {
    const { call, send, riya, account, feedbackDb } = await setup();
    const aman = await account('Aman');
    const { id } = (await send(riya.token)).body;
    await call('PUT', `/me/feedback/${id}/pictures/0`, { jpeg: jpeg() }, riya.token);
    await send(aman.token);
    expect((await call('DELETE', '/me', undefined, riya.token)).status).toBe(200);
    expect((await call<FeedbackReport[]>('GET', '/admin/feedback')).body.map((f) => f.user.displayName)).toEqual(['Aman']);
    expect(feedbackDb.prepare('SELECT COUNT(*) AS n FROM pictures').get()).toEqual({ n: 0 });
  });
});

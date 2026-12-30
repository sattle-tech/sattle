import { describe, expect, it } from 'vitest';

import type { AppMessage, AppMessageView, DonateLink, MessageInput } from '@sattle/core';

import { createApp } from './app';
import { openDb } from './db';
import { SimulatedPayments } from './payments';

const TOKEN = 'a'.repeat(64);

function setup({ adminToken = TOKEN as string | undefined } = {}) {
  const db = openDb(':memory:');
  const messagesDb = openDb(':memory:', 'messages');
  const app = createApp({
    db,
    messagesDb,
    adminToken,
    payments: (repo) => new SimulatedPayments(repo, { stepMs: 1, settleDelayMs: 1, rateFiatPerBtc: 9_000_000, alwaysFail: false }),
  });
  async function call<T = unknown>(method: string, path: string, body?: unknown, token: string | null = TOKEN) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T, headers: res.headers };
  }
  const make = async (over: Partial<MessageInput> = {}) => {
    const res = await call<AppMessage>('POST', '/admin/messages', { ...UPDATE, ...over });
    expect(res.status).toBe(201);
    return res.body;
  };
  const shown = async (query: string) => (await call<{ messages: AppMessageView[] }>('GET', `/messages?${query}`, undefined, null)).body;
  return { db, messagesDb, call, make, shown };
}

/** An update nobody on 1.3 or before can close: what the admin site would send for a forced update. */
const UPDATE: MessageInput = {
  name: 'Force 1.4',
  style: 'popup',
  title: 'Update Sattle',
  body: 'This version stops working soon.\nUpdate to keep settling up.',
  action: { label: 'Update', url: 'https://play.google.com/store/apps/details?id=com.chanakya.sattle' },
  dismissible: false,
  platforms: ['android'],
  versionBelow: '1.4.0',
  frequency: 'every_open',
  priority: 10,
  live: true,
};

describe('/admin/messages', () => {
  it('isn’t there without an admin token set, and turns away a wrong one', async () => {
    const off = setup({ adminToken: '' });
    expect((await off.call('GET', '/admin/messages')).status).toBe(404);
    const on = setup();
    expect((await on.call('GET', '/admin/messages', undefined, null)).status).toBe(401);
    expect((await on.call('GET', '/admin/messages', undefined, 'b'.repeat(64))).status).toBe(401);
    expect((await on.call('GET', '/admin/messages', undefined, TOKEN.slice(1))).status).toBe(401);
    // An account's token is no use here either.
    const account = await on.call<{ token: string }>('POST', '/accounts', { displayName: 'Riya' }, null);
    expect((await on.call('GET', '/admin/messages', undefined, account.body.token)).status).toBe(401);
  });

  it('makes, lists, changes and deletes a message, kept in messages.db', async () => {
    const { call, make, db, messagesDb } = setup();
    const made = await make();
    expect(made).toMatchObject({ ...UPDATE, id: expect.stringMatching(/^msg-/) });
    expect((await call<AppMessage[]>('GET', '/admin/messages')).body.map((m) => m.id)).toEqual([made.id]);

    const changed = await call<AppMessage>('PUT', `/admin/messages/${made.id}`, { ...UPDATE, title: 'Update now', live: false });
    expect(changed.body).toMatchObject({ id: made.id, title: 'Update now', live: false, createdAt: made.createdAt });
    expect(changed.body.updatedAt > made.updatedAt).toBe(true);

    expect((messagesDb.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBe(1);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'messages'`).get()).toBeUndefined();

    expect((await call('DELETE', `/admin/messages/${made.id}`)).status).toBe(200);
    expect((await call('DELETE', `/admin/messages/${made.id}`)).status).toBe(404);
    expect((await call('PUT', `/admin/messages/${made.id}`, UPDATE)).status).toBe(404);
    expect((await call<AppMessage[]>('GET', '/admin/messages')).body).toEqual([]);
  });

  it.each<[string, Partial<MessageInput> & Record<string, unknown>, string]>([
    ['a popup nobody can close with nowhere to go', { action: undefined }, 'action'],
    ['a banner nobody can close', { style: 'banner', dismissible: false }, 'dismissible'],
    ['an interval with no hours', { frequency: 'interval' }, 'intervalHours'],
    ['no platform', { platforms: [] }, 'platforms'],
    ['a version that isn’t one', { versionBelow: 'latest' }, 'versionBelow'],
    ['a range that ends before it starts', { versionFrom: '1.4.0', versionBelow: '1.2.0' }, 'versionBelow'],
    ['an end before the start', { startsAt: '2026-12-10T00:00:00Z', endsAt: '2026-12-01T00:00:00Z' }, 'endsAt'],
    ['a button that runs a script', { action: { label: 'Go', url: 'javascript:alert(1)' } }, 'action.url'],
    ['a button that opens nothing', { action: { label: 'Go' } as never }, 'action'],
    ['a button that opens a link and a screen', { action: { label: 'Go', url: 'https://example.com', screen: 'upi' } as never }, 'action'],
    ['a button for a screen the app doesn’t have', { action: { label: 'Go', screen: 'settings' } as never }, 'action.screen'],
    ['an image over plain http', { imageUrl: 'http://example.com/a.png' }, 'imageUrl'],
    ['no title', { title: '  ' }, 'title'],
  ])('refuses %s', async (_, over, path) => {
    const { call } = setup();
    const res = await call<{ code: string; message: string }>('POST', '/admin/messages', { ...UPDATE, ...over });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_input');
    expect(res.body.message.startsWith(`${path}:`)).toBe(true);
  });

  it('keeps only what applies: no hours unless it’s an interval, no empty version list', async () => {
    const { make } = setup();
    const made = await make({ frequency: 'once', intervalHours: 6, versions: [] });
    expect(made.intervalHours).toBeUndefined();
    expect(made.versions).toBeUndefined();
    expect((await make({ frequency: 'interval', intervalHours: 6 })).intervalHours).toBe(6);
  });
});

describe('GET /messages', () => {
  it('needs no account, and sends only what’s live for that platform and version, without the admin’s name for it', async () => {
    const { make, shown } = setup();
    const update = await make();
    await make({ name: 'Paused', live: false });
    await make({ name: 'iPhone', platforms: ['ios'] });
    const everyone = await make({ name: 'Notice', style: 'banner', dismissible: true, action: undefined, platforms: ['android', 'ios', 'web'], versionBelow: undefined, priority: 0 });

    const old = await shown('platform=android&version=1.3.2');
    expect(old.messages.map((m) => m.id).sort()).toEqual([update.id, everyone.id].sort());
    expect(old.messages.every((m) => !('name' in m))).toBe(true);
    expect((await shown('platform=android&version=1.4.0')).messages.map((m) => m.id)).toEqual([everyone.id]);
    expect((await shown('platform=web')).messages.map((m) => m.id)).toEqual([everyone.id]);
  });

  it('sends one only between its start and its end', async () => {
    const { make, shown } = setup();
    const hour = 3_600_000;
    await make({ name: 'Later', startsAt: new Date(Date.now() + hour).toISOString() });
    await make({ name: 'Over', endsAt: new Date(Date.now() - hour).toISOString() });
    const now = await make({ name: 'Now', startsAt: new Date(Date.now() - hour).toISOString(), endsAt: new Date(Date.now() + hour).toISOString() });
    expect((await shown('platform=android&version=1.0.0')).messages.map((m) => m.id)).toEqual([now.id]);
  });

  it('sends one whose button opens a screen only to an app that says it has that screen', async () => {
    const { make, shown } = setup();
    const scan = await make({ action: { label: 'Try it', screen: 'scanBill' }, versionBelow: undefined });
    expect(scan.action).toEqual({ label: 'Try it', screen: 'scanBill' });
    const sentTo = async (query: string) => (await shown(`platform=android&version=1.5.0${query}`)).messages.map((m) => m.id);
    // A newer app may have screens this server hasn't heard of.
    expect(await sentTo('&screens=groups,scanBill,later')).toEqual([scan.id]);
    expect(await sentTo('&screens=groups,upi')).toEqual([]);
    // An app from before a button could open a screen.
    expect(await sentTo('')).toEqual([]);
  });

  it('asks for a platform it knows, and isn’t kept by a cache', async () => {
    const { call } = setup();
    expect((await call('GET', '/messages', undefined, null)).status).toBe(400);
    expect((await call('GET', '/messages?platform=windows', undefined, null)).status).toBe(400);
    const res = await call('GET', '/messages?platform=ios&version=1.0.0', undefined, null);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('the donate link', () => {
  const LINK: DonateLink = { url: 'https://example.com/give', platforms: ['android', 'web'] };

  it('is the admin site’s to read and set, and there’s none until it does', async () => {
    const { call } = setup();
    expect((await call('GET', '/admin/donate')).body).toEqual({ url: '', platforms: ['android', 'web'] });
    const set = await call('PUT', '/admin/donate', LINK);
    expect(set).toMatchObject({ status: 200, body: LINK });
    expect((await call('GET', '/admin/donate')).body).toEqual(LINK);
    // Set again: the latest one, not a second.
    await call('PUT', '/admin/donate', { url: '  https://example.com/new ', platforms: ['ios', 'ios'] });
    expect((await call('GET', '/admin/donate')).body).toEqual({ url: 'https://example.com/new', platforms: ['ios'] });

    expect((await call('PUT', '/admin/donate', LINK, null)).status).toBe(401);
    expect((await call('GET', '/admin/donate', undefined, 'b'.repeat(64))).status).toBe(401);
    expect((await setup({ adminToken: '' }).call('GET', '/admin/donate')).status).toBe(404);
  });

  it('comes with the messages, on the platforms that show it, until it’s taken away', async () => {
    const { call, make, shown } = setup();
    // Not there at all, rather than empty, for an app that has none to show.
    expect(await shown('platform=android&version=1.0.0')).toEqual({ messages: [] });
    await call('PUT', '/admin/donate', LINK);
    const update = await make();
    const android = (await shown('platform=android&version=1.0.0')) as { messages: AppMessageView[]; donateUrl?: string };
    expect(android.donateUrl).toBe(LINK.url);
    expect(android.messages.map((m) => m.id)).toEqual([update.id]);
    expect(await shown('platform=web')).toEqual({ messages: [], donateUrl: LINK.url });
    expect(await shown('platform=ios&version=1.0.0')).toEqual({ messages: [] });

    await call('PUT', '/admin/donate', { ...LINK, platforms: [] });
    expect(await shown('platform=web')).toEqual({ messages: [] });
    await call('PUT', '/admin/donate', { ...LINK, url: '' });
    expect(await shown('platform=web')).toEqual({ messages: [] });
    // The platforms stay ticked for the next link.
    expect((await call('GET', '/admin/donate')).body).toEqual({ url: '', platforms: LINK.platforms });
  });

  it('is an https page, never anything else', async () => {
    const { call } = setup();
    for (const url of ['example.com/give', 'http://example.com/give', 'javascript:alert(1)', 'https://', 'upi://pay?pa=a@b', `https://example.com/${'a'.repeat(500)}`]) {
      expect((await call('PUT', '/admin/donate', { ...LINK, url })).status, url).toBe(400);
    }
    expect((await call('PUT', '/admin/donate', { ...LINK, platforms: ['windows'] })).status).toBe(400);
    expect((await call('PUT', '/admin/donate', { url: LINK.url })).status).toBe(400);
    expect((await call('GET', '/admin/donate')).body).toEqual({ url: '', platforms: ['android', 'web'] });
  });
});

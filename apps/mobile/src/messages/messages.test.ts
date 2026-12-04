import { describe, expect, it } from 'vitest';

import type { AppMessageView } from '@sattle/core';

import { MessageBook, fetchMessages, inkOn, parseSaved, serializeSaved } from './messages';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');

const message = (over: Partial<AppMessageView> = {}): AppMessageView => ({
  id: 'msg-update',
  style: 'popup',
  title: 'Update Sattle',
  body: '',
  action: { label: 'Update', url: 'https://play.google.com/store/apps/details?id=com.chanakya.sattle' },
  dismissible: true,
  platforms: ['android'],
  versionBelow: '1.4.0',
  frequency: 'once',
  priority: 0,
  live: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

/** A store in memory, as the device's would be. */
function memory(initial: string | null = null) {
  let text = initial;
  return { read: () => text, write: (t: string) => void (text = t), get text() { return text; } };
}

const offline = () => Promise.reject(new Error('offline'));

describe('MessageBook', () => {
  it('shows what the server sends that’s due, and once is once, across launches', async () => {
    const store = memory();
    const book = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    const first = await book.open(async () => [message()], NOW);
    expect(first.popup?.id).toBe('msg-update');
    book.shown('msg-update', NOW);

    // The next launch, a new book on the same store.
    const again = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    expect((await again.open(async () => [message()], NOW + 1000)).popup).toBeUndefined();
  });

  it('goes by the last list when the server can’t be asked, checked again against now and this version', async () => {
    const store = memory();
    await new MessageBook(store, { platform: 'android', version: '1.3.0' }).open(
      async () => [message({ frequency: 'every_open' }), message({ id: 'msg-ended', frequency: 'every_open', endsAt: new Date(NOW + 60_000).toISOString() })],
      NOW
    );
    const later = await new MessageBook(store, { platform: 'android', version: '1.3.0' }).open(offline, NOW + 120_000);
    expect(later.popup?.id).toBe('msg-update');

    // Updated, and offline: the update it has made isn't shown again from the old list.
    const updated = await new MessageBook(store, { platform: 'android', version: '1.4.0' }).open(offline, NOW + 180_000);
    expect(updated.popup).toBeUndefined();
  });

  it('keeps a tap, so one meant until tapped stops', async () => {
    const store = memory();
    const book = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    const list = async () => [message({ frequency: 'until_tapped' })];
    expect((await book.open(list, NOW)).popup).toBeDefined();
    book.shown('msg-update', NOW);
    expect((await book.open(list, NOW + 1)).popup).toBeDefined();
    book.tapped('msg-update', NOW + 2);
    expect((await book.open(list, NOW + 3)).popup).toBeUndefined();
    expect(book.seen('msg-update')).toMatchObject({ shows: 1, tappedAt: NOW + 2 });
  });

  it('starts over from a store that has nothing usable in it', async () => {
    const book = new MessageBook(memory('not json'), { platform: 'android', version: '1.3.0' });
    expect((await book.open(async () => [message()], NOW)).popup?.id).toBe('msg-update');
  });
});

describe('what is kept', () => {
  it('reads back what was written, and nothing from garbage', () => {
    const saved = { messages: [message()], seen: { 'msg-update': { shows: 1, versions: ['1.3.0'], lastShownAt: NOW } } };
    expect(parseSaved(serializeSaved(saved))).toEqual(saved);
    expect(parseSaved(null)).toEqual({ messages: [], seen: {} });
    expect(parseSaved('{"messages":"no"}')).toEqual({ messages: [], seen: {} });
  });

  it('keeps 200 records at most, the messages still sent first, then the most recently shown', () => {
    const seen = Object.fromEntries(
      Array.from({ length: 250 }, (_, i) => [`old-${i}`, { shows: 1, versions: [], lastShownAt: i }])
    );
    seen['msg-update'] = { shows: 1, versions: [], lastShownAt: 0 };
    const kept = parseSaved(serializeSaved({ messages: [message()], seen })).seen;
    expect(Object.keys(kept)).toHaveLength(200);
    expect(kept['msg-update']).toBeDefined();
    expect(kept['old-249']).toBeDefined();
    expect(kept['old-0']).toBeUndefined();
  });
});

describe('fetchMessages', () => {
  it('asks for this platform and version, and throws when the server says no', async () => {
    let asked = '';
    const ok = (async (url: string) => {
      asked = url;
      return new Response(JSON.stringify({ messages: [message()] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await fetchMessages('https://api.example', { platform: 'android', version: '1.3.0' }, ok)).toHaveLength(1);
    expect(asked).toBe('https://api.example/messages?platform=android&version=1.3.0');

    const down = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
    await expect(fetchMessages('https://api.example', { platform: 'web' }, down)).rejects.toThrow('503');
  });
});

describe('inkOn', () => {
  it('puts white on a dark colour and dark on a light one', () => {
    expect(inkOn('#0B57D0')).toBe('light');
    expect(inkOn('#111111')).toBe('light');
    expect(inkOn('#FFD600')).toBe('dark');
    expect(inkOn('#FFFFFF')).toBe('dark');
  });
});

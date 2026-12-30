import { describe, expect, it } from 'vitest';

import type { AppMessageView } from '@sattle/core';

import { MessageBook, fetchMessages, parseSaved, serializeSaved, type SentMessages } from './messages';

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

/** The server answering with these messages, and a donate link when there's one. */
const sends = (messages: AppMessageView[], donateUrl?: string) => async (): Promise<SentMessages> => ({ messages, donateUrl });

const offline = () => Promise.reject(new Error('offline'));

describe('MessageBook', () => {
  it('shows what the server sends that’s due, and once is once, across launches', async () => {
    const store = memory();
    const book = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    const first = await book.open(sends([message()]), NOW);
    expect(first.popup?.id).toBe('msg-update');
    book.shown('msg-update', NOW);

    // The next launch, a new book on the same store.
    const again = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    expect((await again.open(sends([message()]), NOW + 1000)).popup).toBeUndefined();
  });

  it('goes by the last list when the server can’t be asked, checked again against now and this version', async () => {
    const store = memory();
    await new MessageBook(store, { platform: 'android', version: '1.3.0' }).open(
      sends([message({ frequency: 'every_open' }), message({ id: 'msg-ended', frequency: 'every_open', endsAt: new Date(NOW + 60_000).toISOString() })]),
      NOW
    );
    const later = await new MessageBook(store, { platform: 'android', version: '1.3.0' }).open(offline, NOW + 120_000);
    expect(later.popup?.id).toBe('msg-update');

    // Updated, and offline: the update it has made isn't shown again from the old list.
    const updated = await new MessageBook(store, { platform: 'android', version: '1.4.0' }).open(offline, NOW + 180_000);
    expect(updated.popup).toBeUndefined();
  });

  it('puts a reply up until it’s closed, fresh from the server only, and never keeps it on the device', async () => {
    const store = memory();
    const book = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    const reply = message({ id: 're-1', replyTo: 'fb-1', title: 'About the bug you reported', body: 'Fixed, thank you', frequency: 'until_tapped', versionBelow: undefined });
    const list = sends([reply, message({ frequency: 'every_open', priority: -1 })]);
    expect((await book.open(list, NOW)).popup?.id).toBe('re-1');
    book.shown('re-1', NOW);
    expect(store.text).not.toContain('Fixed, thank you');
    // Not closed yet: up again at the next open, but not from memory when the server can't be asked.
    expect((await book.open(offline, NOW + 1)).popup?.id).toBe('msg-update');
    expect((await book.open(list, NOW + 2)).popup?.id).toBe('re-1');
    expect(book.closedReplies()).toEqual([]);
    book.tapped('re-1', NOW + 3);
    // Still sent, so the server never heard it was closed: it's told again, and it doesn't come up.
    expect((await book.open(list, NOW + 4)).popup?.id).toBe('msg-update');
    expect(book.closedReplies()).toEqual(['re-1']);
  });

  it('keeps a tap, so one meant until tapped stops', async () => {
    const store = memory();
    const book = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    const list = sends([message({ frequency: 'until_tapped' })]);
    expect((await book.open(list, NOW)).popup).toBeDefined();
    book.shown('msg-update', NOW);
    expect((await book.open(list, NOW + 1)).popup).toBeDefined();
    book.tapped('msg-update', NOW + 2);
    expect((await book.open(list, NOW + 3)).popup).toBeUndefined();
    expect(book.seen('msg-update')).toMatchObject({ shows: 1, tappedAt: NOW + 2 });
  });

  it('keeps what was shown and tapped while the list was being asked for', async () => {
    const store = memory();
    const book = new MessageBook(store, { platform: 'android', version: '1.3.0' });
    const banner = message({ id: 'msg-banner', style: 'banner', frequency: 'until_tapped' });
    await book.open(sends([banner]), NOW);
    book.shown('msg-banner', NOW);

    // The app is back after a while and asks again, on a slow connection; the banner is tapped before the answer.
    let answer!: (sent: SentMessages) => void;
    const asking = book.open(() => new Promise<SentMessages>((resolve) => (answer = resolve)), NOW + 1000);
    book.tapped('msg-banner', NOW + 2000);
    answer({ messages: [banner] });
    expect((await asking).banner).toBeUndefined();
    expect(book.seen('msg-banner')).toMatchObject({ shows: 1, tappedAt: NOW + 2000 });
    // And the next launch reads the same.
    expect(new MessageBook(store, { platform: 'android', version: '1.3.0' }).seen('msg-banner')?.tappedAt).toBe(NOW + 2000);
  });

  it('says whether one that’s on screen still should be, and in which words', async () => {
    const book = new MessageBook(memory(), { platform: 'android', version: '1.3.0' });
    const update = message({ dismissible: false, frequency: 'every_open' });
    await book.open(sends([update]), NOW);
    book.shown('msg-update', NOW);
    // Shown already, and once: still current. How often it shows isn't the question.
    expect(book.current('msg-update', NOW)).toEqual(update);

    // Changed on the admin site: the latest wording.
    const reworded = { ...update, title: 'Update Sattle today', dismissible: true };
    expect(await book.refresh(sends([reworded]))).toBe(true);
    expect(book.current('msg-update', NOW)).toEqual(reworded);

    // Its time runs out while it's up.
    await book.refresh(sends([{ ...update, endsAt: new Date(NOW + 60_000).toISOString() }]));
    expect(book.current('msg-update', NOW)).toBeDefined();
    expect(book.current('msg-update', NOW + 60_000)).toBeUndefined();

    // The server can't be asked: the last list stands, and so does what's up.
    await book.refresh(sends([update]));
    expect(await book.refresh(offline)).toBe(false);
    expect(book.current('msg-update', NOW)).toEqual(update);

    // Paused, deleted, or changed to be for other versions: the server stops sending it.
    await book.refresh(sends([]));
    expect(book.current('msg-update', NOW)).toBeUndefined();
  });

  it('starts over from a store that has nothing usable in it', async () => {
    const book = new MessageBook(memory('not json'), { platform: 'android', version: '1.3.0' });
    expect((await book.open(sends([message()]), NOW)).popup?.id).toBe('msg-update');
  });
});

describe('the donate link', () => {
  const phone = { platform: 'android', version: '1.3.0' } as const;

  it('is the last one sent, kept for the next launch and for offline, and gone once it’s no longer sent', async () => {
    const store = memory();
    const book = new MessageBook(store, phone);
    expect(book.donateUrl).toBeUndefined();
    await book.open(sends([], 'https://example.com/give'), NOW);
    expect(book.donateUrl).toBe('https://example.com/give');

    // The next launch has it before the server is asked, and when it can't be.
    const again = new MessageBook(store, phone);
    expect(again.donateUrl).toBe('https://example.com/give');
    await again.open(offline, NOW + 1);
    expect(again.donateUrl).toBe('https://example.com/give');

    await again.open(sends([]), NOW + 2);
    expect(again.donateUrl).toBeUndefined();
    expect(new MessageBook(store, phone).donateUrl).toBeUndefined();
  });

  it('isn’t lost to a message being shown or tapped', async () => {
    const store = memory();
    const book = new MessageBook(store, phone);
    await book.open(sends([message()], 'https://example.com/give'), NOW);
    book.shown('msg-update', NOW);
    book.tapped('msg-update', NOW);
    expect(new MessageBook(store, phone).donateUrl).toBe('https://example.com/give');
  });
});

describe('what is kept', () => {
  it('reads back what was written, and nothing from garbage', () => {
    const saved = { messages: [message()], seen: { 'msg-update': { shows: 1, versions: ['1.3.0'], lastShownAt: NOW } } };
    expect(parseSaved(serializeSaved(saved))).toEqual(saved);
    expect(parseSaved(serializeSaved({ ...saved, donateUrl: 'https://example.com/give' })).donateUrl).toBe('https://example.com/give');
    expect(parseSaved('{"messages":[],"seen":{},"donateUrl":7}').donateUrl).toBeUndefined();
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
    expect(await fetchMessages('https://api.example', { platform: 'android', version: '1.3.0' }, ok)).toEqual({ messages: [message()] });
    expect(asked).toBe('https://api.example/messages?platform=android&version=1.3.0');

    // And says which screens a button could open here.
    await fetchMessages('https://api.example', { platform: 'web', screens: ['groups', 'upi'] }, ok);
    expect(new URL(asked).searchParams.get('screens')).toBe('groups,upi');

    const donating = (async () => new Response('{"messages":[],"donateUrl":"https://example.com/give"}', { status: 200 })) as unknown as typeof fetch;
    expect(await fetchMessages('https://api.example', { platform: 'web' }, donating)).toEqual({ messages: [], donateUrl: 'https://example.com/give' });

    // Signed in, it says who's asking, for what's been answered to them. Signed out, it says nothing.
    const said: (HeadersInit | undefined)[] = [];
    const heard = (async (_url: string, init?: RequestInit) => {
      said.push(init?.headers);
      return new Response('{"messages":[]}', { status: 200 });
    }) as unknown as typeof fetch;
    await fetchMessages('https://api.example', { platform: 'web' }, heard, 'token-1');
    await fetchMessages('https://api.example', { platform: 'web' }, heard, null);
    expect(said).toEqual([{ authorization: 'Bearer token-1' }, undefined]);

    const down = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
    await expect(fetchMessages('https://api.example', { platform: 'web' }, down)).rejects.toThrow('503');
  });
});

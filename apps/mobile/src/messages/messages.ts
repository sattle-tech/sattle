/**
 * The admin site's messages, on this device: what to show at an open, and
 * what's been shown (messages.ts in @sattle/core has the rules).
 *
 * At each open the app asks the server for what's meant for it now
 * (GET /messages). Offline, or with the server down, it goes by the last
 * list it was sent, checked again here against its times and this version:
 * an app just updated isn't shown the update it has made. One that's on
 * screen is checked against the list too (`current`), so pausing, changing
 * or deleting it on the admin site reaches a phone already showing it. What
 * each message has done on this device stays here and never reaches the
 * server, beyond the usage record's "message shown", "message tapped" and
 * "message closed".
 *
 * Someone signed in is also sent the answers to what they've reported
 * (feedback.ts in @sattle/core), which are for them alone. Those are shown
 * only fresh from the server and never kept on the device, where the next
 * account to sign in would find them.
 *
 * The link for Account's Donate row (donate.ts in @sattle/core) comes with
 * the list and is kept with it, so the row is there offline too.
 *
 * Nothing here imports React Native, so it runs under vitest.
 */

import {
  noteShown,
  noteTapped,
  pickMessages,
  showsFor,
  type AppMessageView,
  type MessageAudience,
  type MessageSeen,
} from '@sattle/core';

/** What the server sends at an open. */
export interface SentMessages {
  messages: AppMessageView[];
  /** The link for Account's Donate row. Left out when this app has none to show. */
  donateUrl?: string;
}

/** What's kept between launches: the last the server sent, and what this device has made of it. */
export interface SavedMessages extends SentMessages {
  /** What each message, by id, has done on this device. */
  seen: Record<string, MessageSeen>;
}

const EMPTY: SavedMessages = { messages: [], seen: {} };

/** How many messages' records are kept. Those of messages long gone go first. */
const SEEN_KEPT = 200;

/** How long an open waits for the server before going by what it has. */
export const FETCH_TIMEOUT_MS = 5000;

const donateUrlIn = ({ donateUrl }: Partial<SentMessages>) => (typeof donateUrl === 'string' && donateUrl ? { donateUrl } : {});

export function parseSaved(raw: string | null): SavedMessages {
  if (!raw) return EMPTY;
  try {
    const saved = JSON.parse(raw) as Partial<SavedMessages>;
    return {
      messages: Array.isArray(saved.messages) ? saved.messages : [],
      seen: saved.seen && typeof saved.seen === 'object' ? saved.seen : {},
      ...donateUrlIn(saved),
    };
  } catch {
    return EMPTY;
  }
}

/** Keeps the records of the messages still sent, and of the most recently shown of the rest. */
export function serializeSaved({ messages, seen, donateUrl }: SavedMessages): string {
  const current = new Set(messages.map((m) => m.id));
  const forAnyone = messages.filter((m) => !m.replyTo);
  const kept = Object.entries(seen)
    .sort(([a, x], [b, y]) => Number(current.has(b)) - Number(current.has(a)) || (y.lastShownAt ?? 0) - (x.lastShownAt ?? 0))
    .slice(0, SEEN_KEPT);
  return JSON.stringify({ messages: forAnyone, seen: Object.fromEntries(kept), donateUrl });
}

/** What the server has for this app now, and with an account's token, for that account. Throws when it can't be asked. */
export async function fetchMessages(
  apiUrl: string,
  { platform, version, screens }: Omit<MessageAudience, 'now'>,
  fetchImpl: typeof fetch = fetch,
  token: string | null = null
): Promise<SentMessages> {
  const query = new URLSearchParams({ platform, ...(version ? { version } : {}), ...(screens ? { screens: screens.join() } : {}) });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${apiUrl}/messages?${query}`, {
      signal: controller.signal,
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });
    if (!res.ok) throw new Error(`messages: ${res.status}`);
    const body = (await res.json()) as Partial<SentMessages>;
    return { messages: Array.isArray(body.messages) ? body.messages : [], ...donateUrlIn(body) };
  } finally {
    clearTimeout(timer);
  }
}

/** Where the device keeps SavedMessages (messageStore.ts). */
export interface MessageStoreLike {
  read: () => string | null;
  write: (text: string) => void;
}

/**
 * One device's book of messages: asked at each open for what to show, and
 * told what was shown and tapped. Each change is written through at once.
 */
export class MessageBook {
  private saved: SavedMessages;

  constructor(
    private readonly store: MessageStoreLike,
    private readonly audience: Omit<MessageAudience, 'now'>
  ) {
    this.saved = parseSaved(store.read());
  }

  /**
   * Asks for the latest list and keeps it. False when the server couldn't be
   * asked (offline, or it's down): the last list stands, but for replies,
   * which may be another account's by now.
   */
  async refresh(fetchList: () => Promise<SentMessages>): Promise<boolean> {
    try {
      const { messages, donateUrl } = await fetchList();
      // Put together after the wait, not before: what was shown or tapped while it was out stays.
      this.saved = { ...this.saved, messages, donateUrl };
      this.write();
      return true;
    } catch {
      this.saved = { ...this.saved, messages: this.saved.messages.filter((m) => !m.replyTo) };
      return false;
    }
  }

  /** At an open: the latest list, if the server could be asked, and what's due from it. */
  async open(
    fetchList: () => Promise<SentMessages>,
    now = Date.now()
  ): Promise<{ popup?: AppMessageView; banner?: AppMessageView }> {
    // Whether or not it could be asked: the last list is checked against now and this version below.
    await this.refresh(fetchList);
    return pickMessages(this.saved.messages, this.saved.seen, { ...this.audience, now });
  }

  /**
   * One that's on screen, as the list has it now: its latest wording, or
   * nothing once it has been paused, deleted or changed to be for someone
   * else, or its time has run out. How often it shows isn't asked: it's up.
   */
  current(id: string, now = Date.now()): AppMessageView | undefined {
    const message = this.saved.messages.find((m) => m.id === id);
    return message && showsFor(message, { ...this.audience, now }) ? message : undefined;
  }

  /** The link for Account's Donate row, as last sent. */
  get donateUrl(): string | undefined {
    return this.saved.donateUrl;
  }

  /** It was put on screen. */
  shown(id: string, now = Date.now()) {
    this.note(id, noteShown(this.saved.seen[id], { version: this.audience.version, now }));
  }

  /** Its action button was tapped. */
  tapped(id: string, now = Date.now()) {
    this.note(id, noteTapped(this.saved.seen[id], now));
  }

  /** Replies closed here that the server still sends: it wasn't told, or didn't hear. */
  closedReplies(): string[] {
    return this.saved.messages.filter((m) => m.replyTo && this.saved.seen[m.id]?.tappedAt !== undefined).map((m) => m.id);
  }

  /** What it has done here, for tests and for a message's own screen. */
  seen(id: string): MessageSeen | undefined {
    return this.saved.seen[id];
  }

  private note(id: string, seen: MessageSeen) {
    this.saved = { ...this.saved, seen: { ...this.saved.seen, [id]: seen } };
    this.write();
  }

  private write() {
    this.store.write(serializeSaved(this.saved));
  }
}

/**
 * The admin site's messages, on this device: what to show at an open, and
 * what's been shown (messages.ts in @sattle/core has the rules).
 *
 * At each open the app asks the server for what's meant for it now
 * (GET /messages, public, so an update reaches someone still on the welcome
 * screen). Offline, or with the server down, it goes by the last list it was
 * sent, checked again here against its times and this version: an app just
 * updated isn't shown the update it has made. What each message has done on
 * this device stays here and never reaches the server, beyond the usage
 * record's "message shown" and "message tapped".
 *
 * Nothing here imports React Native, so it runs under vitest.
 */

import {
  noteShown,
  noteTapped,
  pickMessages,
  type AppMessageView,
  type MessageAudience,
  type MessageSeen,
} from '@sattle/core';

/** What's kept between launches. */
export interface SavedMessages {
  /** The last list the server sent. */
  messages: AppMessageView[];
  /** What each message, by id, has done on this device. */
  seen: Record<string, MessageSeen>;
}

const EMPTY: SavedMessages = { messages: [], seen: {} };

/** How many messages' records are kept. Those of messages long gone go first. */
const SEEN_KEPT = 200;

/** How long an open waits for the server before going by what it has. */
export const FETCH_TIMEOUT_MS = 5000;

export function parseSaved(raw: string | null): SavedMessages {
  if (!raw) return EMPTY;
  try {
    const saved = JSON.parse(raw) as Partial<SavedMessages>;
    return {
      messages: Array.isArray(saved.messages) ? saved.messages : [],
      seen: saved.seen && typeof saved.seen === 'object' ? saved.seen : {},
    };
  } catch {
    return EMPTY;
  }
}

/** Keeps the records of the messages still sent, and of the most recently shown of the rest. */
export function serializeSaved({ messages, seen }: SavedMessages): string {
  const current = new Set(messages.map((m) => m.id));
  const kept = Object.entries(seen)
    .sort(([a, x], [b, y]) => Number(current.has(b)) - Number(current.has(a)) || (y.lastShownAt ?? 0) - (x.lastShownAt ?? 0))
    .slice(0, SEEN_KEPT);
  return JSON.stringify({ messages, seen: Object.fromEntries(kept) });
}

/** What the server has for this app now. Throws when it can't be asked. */
export async function fetchMessages(
  apiUrl: string,
  { platform, version }: Pick<MessageAudience, 'platform' | 'version'>,
  fetchImpl: typeof fetch = fetch
): Promise<AppMessageView[]> {
  const query = new URLSearchParams({ platform, ...(version ? { version } : {}) });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${apiUrl}/messages?${query}`, { signal: controller.signal });
    if (!res.ok) throw new Error(`messages: ${res.status}`);
    const body = (await res.json()) as { messages?: AppMessageView[] };
    return Array.isArray(body.messages) ? body.messages : [];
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

  /** At an open: the latest list, if the server could be asked, and what's due from it. */
  async open(
    fetchList: () => Promise<AppMessageView[]>,
    now = Date.now()
  ): Promise<{ popup?: AppMessageView; banner?: AppMessageView }> {
    try {
      this.saved = { ...this.saved, messages: await fetchList() };
      this.write();
    } catch {
      // Offline, or the server is down: the last list, checked against now and this version below.
    }
    return pickMessages(this.saved.messages, this.saved.seen, { ...this.audience, now });
  }

  /** It was put on screen. */
  shown(id: string, now = Date.now()) {
    this.note(id, noteShown(this.saved.seen[id], { version: this.audience.version, now }));
  }

  /** Its action button was tapped. */
  tapped(id: string, now = Date.now()) {
    this.note(id, noteTapped(this.saved.seen[id], now));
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

/** Light or dark words, whichever reads on `hex` (#rrggbb): for an action button in the admin's colour. */
export function inkOn(hex: string): 'light' | 'dark' {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  // White on it reads at 4.5:1 or better below this; dark ink above.
  return luminance < 0.179 ? 'light' : 'dark';
}

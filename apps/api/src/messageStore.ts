/**
 * The admin site's messages to everyone using the app, in messages.db (see
 * db.ts). A message is kept whole, as the JSON of its MessageInput: there
 * are only ever a few, so the app's are picked out in code (showsFor in
 * @sattle/core), and a field added later needs no migration. Beside them,
 * the link for the app's Donate row (donate.ts in @sattle/core), which the
 * admin site sets too.
 */

import { NO_DONATE_LINK, type AppMessage, type DonateLink, type MessageInput } from '@sattle/core';

import type { Db } from './db';
import { newId, nowIso } from './repo';

type Row = { id: string; message: string; created_at: string; updated_at: string };

const toMessage = (r: Row): AppMessage => ({
  ...(JSON.parse(r.message) as MessageInput),
  id: r.id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export type MessageStore = ReturnType<typeof messageStore>;

export function messageStore(db: Db) {
  const q = {
    all: db.prepare('SELECT * FROM messages ORDER BY created_at DESC'),
    byId: db.prepare('SELECT * FROM messages WHERE id = ?'),
    insert: db.prepare('INSERT INTO messages (id, message, created_at, updated_at) VALUES (?, ?, ?, ?)'),
    update: db.prepare('UPDATE messages SET message = ?, updated_at = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM messages WHERE id = ?'),
    setting: db.prepare('SELECT value FROM settings WHERE name = ?'),
    set: db.prepare(
      `INSERT INTO settings (name, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ),
  };
  return {
    /** Newest first. */
    all: () => (q.all.all() as Row[]).map(toMessage),
    get: (id: string) => {
      const r = q.byId.get(id) as Row | undefined;
      return r && toMessage(r);
    },
    insert(input: MessageInput): AppMessage {
      const id = newId('msg');
      const now = nowIso();
      q.insert.run(id, JSON.stringify(input), now, now);
      return { ...input, id, createdAt: now, updatedAt: now };
    },
    /** Replaces what it says, whole. Undefined for one that doesn't exist. */
    update(id: string, input: MessageInput): AppMessage | undefined {
      if (Number(q.update.run(JSON.stringify(input), nowIso(), id).changes) === 0) return undefined;
      return this.get(id);
    },
    /** Whether there was one to remove. */
    remove: (id: string) => Number(q.remove.run(id).changes) > 0,
    /** The link for the app's Donate row, and which apps show it. */
    donate(): DonateLink {
      const r = q.setting.get('donate') as { value: string } | undefined;
      return r ? (JSON.parse(r.value) as DonateLink) : NO_DONATE_LINK;
    },
    setDonate(link: DonateLink): DonateLink {
      q.set.run('donate', JSON.stringify(link), nowIso());
      return link;
    },
  };
}

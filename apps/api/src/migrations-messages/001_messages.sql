-- What the admin site has to say to everyone using the app: an update to
-- install, a notice, an ad (MessageInput in @sattle/core). There are only
-- ever a few, so each is kept whole, as JSON, and picked out in code
-- (showsFor) rather than by query: a field added later needs no migration.

CREATE TABLE IF NOT EXISTS messages (
  id          TEXT PRIMARY KEY,
  message     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

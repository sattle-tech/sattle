-- How the app is used, one row per thing that happened: a screen opened, a
-- tap, a hand-off to another app, the app going to the background, an error
-- shown, and the server's own row for each request it answered. The app
-- posts its rows in batches (POST /analytics/events); the server adds
-- request rows itself (requestLog in middleware.ts). The admin site reads
-- it; the API never reads it back, except to prune it and to forget an
-- account that's deleted.
--
-- The same table that core migration 024 made in sattle.db, moved here by
-- core 030: user_id is who was signed in, when someone was, and nothing
-- here is a foreign key into the core, which is another file. device_id is
-- the app's own id for the install, session_id one launch of the app, and
-- seq its order within that, since phone clocks drift. props is JSON, written
-- whole and never queried into by the API.

CREATE TABLE IF NOT EXISTS analytics_events (
  id           TEXT PRIMARY KEY,
  user_id      TEXT,
  device_id    TEXT,
  session_id   TEXT,
  seq          INTEGER,
  kind         TEXT NOT NULL CHECK (kind IN ('screen', 'tap', 'action', 'app', 'error', 'request')),
  name         TEXT NOT NULL,
  screen       TEXT,
  props        TEXT,
  platform     TEXT,
  app_version  TEXT,
  -- When the app says it happened, by the device's clock.
  occurred_at  TEXT NOT NULL,
  -- When the server took it, by its own.
  received_at  TEXT NOT NULL
);
-- For the daily prune, which goes by when the server took a row (a device's
-- clock can say anything).
CREATE INDEX IF NOT EXISTS analytics_events_received ON analytics_events(received_at);

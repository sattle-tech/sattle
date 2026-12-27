-- Bugs and feedback people send from Account (feedback.ts in @sattle/core),
-- and what the admin site answers. user_id is an account in sattle.db, which
-- is another file, so nothing here can point at it: DELETE /me removes theirs.

CREATE TABLE reports (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,
  text         TEXT NOT NULL,
  platform     TEXT,
  app_version  TEXT,
  device_id    TEXT,
  session_id   TEXT,
  created_at   TEXT NOT NULL,
  done_at      TEXT
);
CREATE INDEX reports_by_user ON reports (user_id, created_at);

-- Screenshots, by where each comes in the report: 0 to 3. Sent again, one replaces itself.
CREATE TABLE pictures (
  report_id    TEXT NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,
  bytes        INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  jpeg         BLOB NOT NULL,
  PRIMARY KEY (report_id, position)
);
CREATE INDEX pictures_by_time ON pictures (created_at, bytes);

CREATE TABLE replies (
  id           TEXT PRIMARY KEY,
  report_id    TEXT NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  text         TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  seen_at      TEXT
);
CREATE INDEX replies_by_report ON replies (report_id, created_at);

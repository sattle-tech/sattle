-- What the admin site sets for the apps that isn't a message: the link
-- Account's Donate row opens (DonateLink in @sattle/core), under 'donate'.
-- One row for each thing set, kept as JSON.

CREATE TABLE IF NOT EXISTS settings (
  name        TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Each group's expense changes are part of GET /sync now, read for every
-- group on every sync, which the app asks for every few seconds while a group
-- is open. Without this they were found by reading the whole table.

CREATE INDEX IF NOT EXISTS expense_changes_by_group ON expense_changes (group_id, id);

-- The group a spend goes to when nothing said picks one: "add a spend for
-- dinner, split with everyone" to Siri, and the app's own setting. NULL for
-- none. A group the account has since left or that was deleted counts as none
-- (repo.defaultGroupOf), so nothing has to clear it.
ALTER TABLE users ADD COLUMN default_group_id TEXT;

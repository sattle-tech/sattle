-- How the app is used has its own database now (analytics.db, see db.ts):
-- a row for nearly every request is no company for the payments. What was
-- kept here goes, not copied across: it is a log, and the new file starts
-- empty. Nothing else in this database refers to it.
--
-- The rows' pages go back to SQLite's free list, which later writes reuse.
-- The file only gets smaller with a VACUUM, run by hand with the API
-- stopped (README, "Backups").

DROP TABLE IF EXISTS analytics_events;

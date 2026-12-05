-- Saying a debt was paid settles it at once, and a payment settled on
-- someone's word can be undone.
--
-- via_link: said on a shared link, the group's or a pay link, by someone who
-- didn't sign in. 0 for everything settled before this, which was in the app
-- or confirmed in it.
--
-- undone_by_member_id, undone_at: who undid it and when, with status
-- 'undone'. Only a settlement settled on someone's word can be (canUndo).
-- Like the history's other "who"s (019), not a foreign key: having undone a
-- payment doesn't stop that member being deleted.
--
-- The claims these replace go in 032, once the ones still waiting have been
-- carried over (carryOverClaims.ts).

ALTER TABLE settlements ADD COLUMN via_link INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settlements ADD COLUMN undone_by_member_id TEXT;
ALTER TABLE settlements ADD COLUMN undone_at TEXT;

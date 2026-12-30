-- A debt marked settled that was paid in another currency than the group's.
-- `amount` stays what it settled, in the group's currency. This is what was
-- paid and the rate, as JSON (ForeignAmount), as it is for an expense
-- (034_foreign_amounts). NULL for one paid in the group's own currency, or
-- where nobody said, which is every settlement before this.

ALTER TABLE settlements ADD COLUMN original TEXT;

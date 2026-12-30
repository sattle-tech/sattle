-- An expense paid in another currency than the group's. `amount` stays what
-- everyone owes, in the group's currency. This is what was paid and the rate it
-- was converted at, as JSON (ForeignAmount). NULL for one paid in the group's
-- own currency, which is every expense before this.

ALTER TABLE expenses ADD COLUMN original TEXT;

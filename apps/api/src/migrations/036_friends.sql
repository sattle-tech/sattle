-- Friends (packages/core/src/friends.ts): the people in someone's groups, each
-- shown once however many groups they share, and what two people share outside
-- every group.

-- A group that is only between two friends (Group.pair). To the ledger it is
-- like any other. An app from before this shows it as a group named after the
-- two of them.
ALTER TABLE expense_groups ADD COLUMN pair INTEGER NOT NULL DEFAULT 0;

-- For someone in such a group: who they are in an ordinary one, that both are
-- in. Someone who joined that one under the wrong name comes off here too when
-- they put it right (PUT /groups/:id/me). NULL for anyone else. Not a
-- reference: that group can be deleted while this one goes on.
ALTER TABLE members ADD COLUMN made_from_member_id TEXT;
CREATE INDEX members_made_from ON members(made_from_member_id) WHERE made_from_member_id IS NOT NULL;

-- What someone has said about who is who in their groups (FriendPrefs.people).
-- Members with the same number are one person, and members with different
-- numbers are different people. Nobody else is shown it. It goes with whoever
-- it is about by itself, here and in hidden_pairs, so that a server from
-- before this, put back over it, can still delete a group, a member or an
-- account.
CREATE TABLE friend_members (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  person    INTEGER NOT NULL,
  kept      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, member_id)
);
CREATE INDEX friend_members_member ON friend_members(member_id);

-- Two-person groups someone has put out of their sight (FriendPrefs.hidden).
CREATE TABLE hidden_pairs (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES expense_groups(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, group_id)
);
CREATE INDEX hidden_pairs_group ON hidden_pairs(group_id);

-- Debts in several groups settled as one payment have the same one
-- (Settlement.batchId), and undoing one of them undoes them all. batch_of is
-- how many there were (Settlement.batchOf).
ALTER TABLE settlements ADD COLUMN batch_id TEXT;
ALTER TABLE settlements ADD COLUMN batch_of INTEGER;
CREATE INDEX settlements_batch ON settlements(batch_id) WHERE batch_id IS NOT NULL;

/**
 * Row ↔ domain mapping. Everything that leaves this file is a domain type
 * from @sattle/core, so routes never see snake_case or NULLs.
 */

import { randomUUID } from 'node:crypto';

import { npubEncode } from 'nostr-tools/nip19';

import {
  LEDGER_STATUSES,
  SattleError,
  TERMINAL_STATUSES,
  isHeldBy,
  type Expense,
  type ExpenseChange,
  type Debt,
  type FriendPrefs,
  type Group,
  type GroupChange,
  type GroupLink,
  type GroupLogEntry,
  type JoinRequest,
  type Member,
  type PayLink,
  type Settlement,
  type User,
} from '@sattle/core';

import type { Db } from './db';

type Row = Record<string, unknown>;

/** NULL → undefined, so optional fields are absent from JSON, like the mock. */
const opt = <T>(v: unknown) => (v === null || v === undefined ? undefined : (v as T));

export const newId = (prefix: string) => `${prefix}-${randomUUID()}`;
// Each call is later than the last, even within a millisecond: rules such as
// settledOutsideLink order rows by these times, and a tie can't be ordered.
let lastNow = 0;
export const nowIso = () => {
  lastNow = Math.max(Date.now(), lastNow + 1);
  return new Date(lastNow).toISOString();
};

const toUser = (r: Row): User => ({
  id: r.id as string,
  displayName: r.display_name as string,
  ...(r.nostr_pubkey ? { npub: npubEncode(r.nostr_pubkey as string) } : {}),
});

const toMember = (r: Row): Member => {
  const alsoHeldBy = r.also_held_by ? (JSON.parse(r.also_held_by as string) as string[]) : [];
  return {
    id: r.id as string,
    groupId: r.group_id as string,
    displayName: r.display_name as string,
    status: r.status as Member['status'],
    claimedByUserId: opt(r.claimed_by_user_id),
    ...(alsoHeldBy.length ? { alsoHeldBy } : {}),
    lightningAddress: opt(r.lightning_address),
  };
};

/** Members, each with the accounts that joined as them after the first, oldest first (Member.alsoHeldBy). */
const MEMBERS = `SELECT members.*, (
    SELECT json_group_array(user_id) FROM (
      SELECT a.user_id FROM member_accounts a WHERE a.member_id = members.id ORDER BY a.joined_at, a.rowid
    )
  ) AS also_held_by
  FROM members`;

/** The members a user is, as the first to join as them or on another device since. Binds the user id twice. */
const HELD_BY = `(members.claimed_by_user_id = ? OR members.id IN (SELECT member_id FROM member_accounts WHERE user_id = ?))`;
/** Members of a group a user (bound twice) is in. */
const WITH_USER = `(EXISTS (SELECT 1 FROM members me WHERE me.group_id = members.group_id AND me.claimed_by_user_id = ?)
           OR EXISTS (SELECT 1 FROM member_accounts a WHERE a.group_id = members.group_id AND a.user_id = ?))`;

const toExpense = (r: Row): Expense => ({
  id: r.id as string,
  groupId: r.group_id as string,
  description: r.description as string,
  amount: r.amount as number,
  paidByMemberId: r.paid_by_member_id as string,
  splitMode: r.split_mode as Expense['splitMode'],
  parts: JSON.parse(r.parts as string),
  createdAt: r.created_at as string,
  addedByMemberId: opt(r.added_by_member_id),
  ...(r.original ? { original: JSON.parse(r.original as string) } : {}),
});

const toExpenseChange = (r: Row): ExpenseChange => ({
  id: String(r.id),
  expenseId: r.expense_id as string,
  before: r.expense_before ? JSON.parse(r.expense_before as string) : undefined,
  after: r.expense ? JSON.parse(r.expense as string) : undefined,
  byMemberId: opt(r.by_member_id),
  at: r.created_at as string,
});

const toLogEntry = (r: Row): GroupLogEntry => ({
  id: String(r.id),
  groupId: r.group_id as string,
  at: r.created_at as string,
  byMemberId: opt(r.by_member_id),
  change: JSON.parse(r.change as string) as GroupChange,
});

const toSettlement = (r: Row): Settlement => ({
  id: r.id as string,
  groupId: r.group_id as string,
  fromMemberId: r.from_member_id as string,
  toMemberId: r.to_member_id as string,
  amount: r.amount as number,
  currency: r.currency as string,
  rail: r.rail as Settlement['rail'],
  status: r.status as Settlement['status'],
  quote: r.quote ? JSON.parse(r.quote as string) : undefined,
  destination: opt(r.destination),
  preimage: opt(r.preimage),
  note: opt(r.note),
  ...(r.original ? { original: JSON.parse(r.original as string) } : {}),
  failureReason: opt(r.failure_reason),
  recordedByMemberId: opt(r.recorded_by_member_id),
  ...(r.via_link ? { viaLink: true as const } : {}),
  upi: r.upi_receipt ? JSON.parse(r.upi_receipt as string) : undefined,
  ...(r.undone_at ? { undone: { byMemberId: r.undone_by_member_id as string, at: r.undone_at as string } } : {}),
  ...(r.batch_id ? { batchId: r.batch_id as string, batchOf: r.batch_of as number } : {}),
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const toPayLink = (r: Row): PayLink => ({
  token: r.token as string,
  groupId: r.group_id as string,
  fromMemberId: r.from_member_id as string,
  toMemberId: r.to_member_id as string,
  amount: r.amount as number,
  createdAt: r.created_at as string,
});

const toGroupLink = (r: Row): GroupLink => ({
  token: r.token as string,
  groupId: r.group_id as string,
  createdAt: r.created_at as string,
});

/** A request to join, with what only the server needs: who asked, and which member they'd be. */
export interface StoredJoinRequest extends Omit<JoinRequest, 'groupName' | 'name'> {
  groupId: string;
  userId: string;
  memberId?: string;
  displayName: string;
}

const toJoinRequest = (r: Row): StoredJoinRequest => ({
  id: r.id as string,
  groupId: r.group_id as string,
  userId: r.user_id as string,
  memberId: opt(r.member_id),
  displayName: r.display_name as string,
  code: r.code as string,
  status: r.status as JoinRequest['status'],
  createdAt: r.created_at as string,
});

/** How long a replaced sign-in key can still fetch the answer it missed. Long enough for a retry, no longer. */
export const PREVIOUS_TOKEN_MS = 10 * 60_000;

export function createRepo(db: Db) {
  const q = {
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    userByToken: db.prepare('SELECT * FROM users WHERE token = ?'),
    userByNostr: db.prepare('SELECT * FROM users WHERE nostr_pubkey = ?'),
    tokenOf: db.prepare('SELECT token FROM users WHERE id = ?'),
    setNostr: db.prepare('UPDATE users SET nostr_pubkey = ? WHERE id = ?'),
    defaultGroupOf: db.prepare('SELECT default_group_id FROM users WHERE id = ?'),
    setDefaultGroup: db.prepare('UPDATE users SET default_group_id = ? WHERE id = ?'),
    insertChallenge: db.prepare('INSERT INTO nostr_challenges (challenge, expires_at) VALUES (?, ?)'),
    takeChallenge: db.prepare('DELETE FROM nostr_challenges WHERE challenge = ? AND expires_at > ?'),
    purgeChallenges: db.prepare('DELETE FROM nostr_challenges WHERE expires_at <= ?'),
    liveChallenges: db.prepare('SELECT COUNT(*) AS n FROM nostr_challenges'),
    userByPreviousToken: db.prepare('SELECT * FROM users WHERE previous_token = ? AND previous_token_until > ?'),
    replaceToken: db.prepare(
      'UPDATE users SET previous_token = token, previous_token_until = ?, token = ? WHERE id = ?'
    ),
    insertUser: db.prepare('INSERT INTO users (id, display_name, token) VALUES (?, ?, ?)'),
    renameUser: db.prepare('UPDATE users SET display_name = ? WHERE id = ?'),
    groupsForUser: db.prepare(
      `SELECT g.* FROM expense_groups g
       WHERE EXISTS (SELECT 1 FROM members m WHERE m.group_id = g.id AND m.claimed_by_user_id = ?)
          OR EXISTS (SELECT 1 FROM member_accounts a WHERE a.group_id = g.id AND a.user_id = ?)
       ORDER BY g.created_at DESC`
    ),
    groupById: db.prepare('SELECT * FROM expense_groups WHERE id = ?'),
    renameGroup: db.prepare('UPDATE expense_groups SET name = ? WHERE id = ?'),
    setSimplifyDebts: db.prepare('UPDATE expense_groups SET simplify_debts = ? WHERE id = ?'),
    setApproveJoins: db.prepare('UPDATE expense_groups SET approve_joins = ? WHERE id = ?'),
    insertGroup: db.prepare(
      'INSERT INTO expense_groups (id, name, currency, created_at, simplify_debts, created_by_member_id, pair) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ),
    // Whoever made the group stops being its creator once they're a ghost again (Group.createdByMemberId).
    forgetCreator: db.prepare('UPDATE expense_groups SET created_by_member_id = NULL WHERE created_by_member_id = ?'),
    memberForUser: db.prepare(`${MEMBERS} WHERE members.group_id = ? AND ${HELD_BY}`),
    membersOfGroup: db.prepare(`${MEMBERS} WHERE members.group_id = ? ORDER BY members.position`),
    memberById: db.prepare(`${MEMBERS} WHERE members.id = ?`),
    membersHeldBy: db.prepare(`SELECT members.id FROM members WHERE ${HELD_BY}`),
    // group_id is bound twice: once for the row, once for the position subquery.
    appendMember: db.prepare(
      `INSERT INTO members (id, group_id, position, display_name, status, claimed_by_user_id)
       VALUES (?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM members WHERE group_id = ?), ?, ?, ?)`
    ),
    renameMember: db.prepare('UPDATE members SET display_name = ? WHERE id = ?'),
    setMadeFrom: db.prepare('UPDATE members SET made_from_member_id = ? WHERE id = ?'),
    madeFrom: db.prepare('SELECT made_from_member_id AS id FROM members WHERE id = ?'),
    membersMadeFrom: db.prepare(`${MEMBERS} WHERE members.made_from_member_id = ?`),
    membersMadeAlone: db.prepare(
      `${MEMBERS} JOIN expense_groups g ON g.created_by_member_id = members.id AND g.pair = 1
       WHERE members.made_from_member_id IS NULL AND members.claimed_by_user_id = ?`
    ),
    setAddress: db.prepare('UPDATE members SET lightning_address = ? WHERE id = ?'),
    // Only ever claims a ghost: the WHERE keeps a second account from becoming the first. That one
    // joins as another device instead (addAccount).
    // The address a groupmate typed for the ghost goes: a joined member only
    // ever has an address they set themselves (see payout-address).
    claimMember: db.prepare(
      `UPDATE members SET claimed_by_user_id = ?, status = ?, lightning_address = NULL
       WHERE id = ? AND claimed_by_user_id IS NULL`
    ),
    // What they chose about this group's shared link (upi_on_link), and where they were paid, was theirs, so it goes with them.
    unclaimMember: db.prepare(
      `UPDATE members SET claimed_by_user_id = NULL, status = 'ghost', upi_on_link = NULL, lightning_address = NULL WHERE id = ?`
    ),
    forgetTheirs: db.prepare(
      `UPDATE members SET lightning_address = NULL, upi_on_link = CASE WHEN upi_on_link = 1 THEN NULL ELSE upi_on_link END WHERE id = ?`
    ),
    addAccount: db.prepare('INSERT INTO member_accounts (member_id, group_id, user_id, joined_at) VALUES (?, ?, ?, ?)'),
    removeAccount: db.prepare('DELETE FROM member_accounts WHERE member_id = ? AND user_id = ?'),
    removeAccountsOf: db.prepare('DELETE FROM member_accounts WHERE member_id = ?'),
    nextAccount: db.prepare('SELECT user_id FROM member_accounts WHERE member_id = ? ORDER BY joined_at, rowid LIMIT 1'),
    setFirstAccount: db.prepare('UPDATE members SET claimed_by_user_id = ? WHERE id = ?'),
    // A member's pay links belong to its first account (see the pay-link route), so they go to the next one.
    handPayLinks: db.prepare('UPDATE pay_links SET created_by_user_id = ? WHERE to_member_id = ? AND created_by_user_id = ?'),
    setLinked: db.prepare(`UPDATE members SET status = 'nwc_linked' WHERE id = ?`),
    // nwc_linked while one of the accounts that are this member has a wallet connected.
    refreshLinked: db.prepare(
      `UPDATE members SET status = CASE WHEN EXISTS (
         SELECT 1 FROM wallet_connections w
         WHERE w.user_id = members.claimed_by_user_id
            OR w.user_id IN (SELECT a.user_id FROM member_accounts a WHERE a.member_id = members.id)
       ) THEN 'nwc_linked' ELSE 'joined' END
       WHERE id = ? AND claimed_by_user_id IS NOT NULL`
    ),
    accountCount: db.prepare(
      `SELECT (SELECT COUNT(*) FROM members WHERE group_id = ? AND claimed_by_user_id IS NOT NULL)
            + (SELECT COUNT(*) FROM member_accounts WHERE group_id = ?) AS n`
    ),
    deleteMember: db.prepare('DELETE FROM members WHERE id = ?'),
    // Rows that point at a member and so keep it from being deleted. The member id is bound
    // four times: a numbered ?1 is refused by node:sqlite on some of the Node versions we support.
    memberRefs: db.prepare(
      `SELECT (SELECT COUNT(*) FROM settlements WHERE from_member_id = ? OR to_member_id = ?)
            + (SELECT COUNT(*) FROM pay_links WHERE from_member_id = ? OR to_member_id = ?) AS n`
    ),
    expensesOfGroup: db.prepare('SELECT * FROM expenses WHERE group_id = ? ORDER BY created_at'),
    insertExpense: db.prepare(
      `INSERT INTO expenses (id, group_id, description, amount, paid_by_member_id, split_mode, parts, created_at,
                             added_by_member_id, original)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    expenseById: db.prepare('SELECT * FROM expenses WHERE id = ?'),
    updateExpense: db.prepare(
      `UPDATE expenses SET description = ?, amount = ?, paid_by_member_id = ?, split_mode = ?, parts = ?, original = ?
       WHERE id = ?`
    ),
    deleteExpense: db.prepare('DELETE FROM expenses WHERE id = ?'),
    insertExpenseChange: db.prepare(
      `INSERT INTO expense_changes (group_id, expense_id, expense, expense_before, by_member_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ),
    expenseChangesOfGroup: db.prepare('SELECT * FROM expense_changes WHERE group_id = ? ORDER BY id'),
    insertLogEntry: db.prepare('INSERT INTO group_log (group_id, by_member_id, change, created_at) VALUES (?, ?, ?, ?)'),
    logOfGroup: db.prepare('SELECT * FROM group_log WHERE group_id = ? ORDER BY id'),
    settlementsOfGroup: db.prepare('SELECT * FROM settlements WHERE group_id = ? ORDER BY created_at'),
    settlementById: db.prepare('SELECT * FROM settlements WHERE id = ?'),
    settlementByPaymentHash: db.prepare('SELECT * FROM settlements WHERE payment_hash = ?'),
    paymentHashOf: db.prepare('SELECT payment_hash, pay_link_token FROM settlements WHERE id = ?'),
    // Any open or closed-unpaid row: a proof can confirm an invoice we'd
    // already called expired, since it may have been paid late.
    confirmWithProof: db.prepare(
      `UPDATE settlements SET status = 'confirmed', preimage = ?, failure_reason = NULL, updated_at = ?
       WHERE id = ? AND status NOT IN ('confirmed', 'manually_confirmed')`
    ),
    // Finished payments are left out here, so a long history isn't loaded to answer "is anything open?".
    unfinishedToUser: db.prepare(
      `SELECT s.* FROM settlements s JOIN members ON members.id = s.to_member_id
       WHERE ${HELD_BY} AND s.status NOT IN (${TERMINAL_STATUSES.map((st) => `'${st}'`).join(', ')})`
    ),
    insertSettlement: db.prepare(
      `INSERT INTO settlements (id, group_id, from_member_id, to_member_id, amount, currency, rail, status,
                                note, recorded_by_member_id, via_link, upi_receipt, original, batch_id, batch_of, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    settlementsInBatch: db.prepare('SELECT * FROM settlements WHERE batch_id = ? ORDER BY created_at'),
    // Only one settled on someone's word, and only once: undoing it twice is the first undo.
    undoSettlement: db.prepare(
      `UPDATE settlements SET status = 'undone', undone_by_member_id = ?, undone_at = ?
       WHERE id = ? AND status = 'manually_confirmed'`
    ),
    payLinkByToken: db.prepare('SELECT * FROM pay_links WHERE token = ?'),
    insertPayLink: db.prepare(
      `INSERT INTO pay_links (token, group_id, from_member_id, to_member_id, amount, created_by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ),
    attachToPayLink: db.prepare('UPDATE settlements SET pay_link_token = ? WHERE id = ?'),
    latestForPayLink: db.prepare(
      'SELECT * FROM settlements WHERE pay_link_token = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'
    ),
    groupLinkByToken: db.prepare('SELECT * FROM group_links WHERE token = ?'),
    groupLinkByGroup: db.prepare('SELECT * FROM group_links WHERE group_id = ?'),
    insertGroupLink: db.prepare('INSERT INTO group_links (token, group_id, created_at) VALUES (?, ?, ?)'),
    deleteGroupLink: db.prepare('DELETE FROM group_links WHERE group_id = ?'),
    joinRequestById: db.prepare('SELECT * FROM join_requests WHERE id = ?'),
    joinRequestsOfGroup: db.prepare(
      `SELECT * FROM join_requests WHERE group_id = ? AND status = 'pending' ORDER BY created_at, rowid`
    ),
    joinRequestsOfUser: db.prepare('SELECT * FROM join_requests WHERE user_id = ? ORDER BY created_at, rowid'),
    pendingJoinCount: db.prepare(`SELECT COUNT(*) AS n FROM join_requests WHERE group_id = ? AND status = 'pending'`),
    // One per person per group: asking again replaces the last, whatever became of it.
    upsertJoinRequest: db.prepare(
      `INSERT INTO join_requests (id, group_id, user_id, member_id, display_name, code, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
       ON CONFLICT (group_id, user_id) DO UPDATE SET id = excluded.id, member_id = excluded.member_id,
         display_name = excluded.display_name, code = excluded.code, status = 'pending', created_at = excluded.created_at`
    ),
    setJoinRequestStatus: db.prepare('UPDATE join_requests SET status = ? WHERE id = ?'),
    deleteJoinRequest: db.prepare('DELETE FROM join_requests WHERE id = ?'),
    // Everyone asking to be a member who has just been removed can't be them now.
    declineJoinRequestsFor: db.prepare(`UPDATE join_requests SET status = 'declined', member_id = NULL WHERE member_id = ?`),
    // A link that has been paid is spent: opening it shows "Paid" for good and mints nothing.
    payLinkFor: db.prepare(
      `SELECT l.* FROM pay_links l
       WHERE l.group_id = ? AND l.from_member_id = ? AND l.to_member_id = ? AND l.amount = ?
         AND NOT EXISTS (
           SELECT 1 FROM settlements s
           WHERE s.pay_link_token = l.token AND s.status IN (${LEDGER_STATUSES.map((st) => `'${st}'`).join(', ')})
         )
       ORDER BY l.created_at DESC, l.rowid DESC LIMIT 1`
    ),
    // Only members of groups the user is still in, and never the user: someone they once said was a
    // friend can have turned out to be them (PUT /groups/:id/me).
    friendMembers: db.prepare(
      `SELECT f.member_id, f.person, f.kept FROM friend_members f JOIN members ON members.id = f.member_id
       WHERE f.user_id = ? AND COALESCE(${HELD_BY}, 0) = 0 AND ${WITH_USER}
       ORDER BY f.person, f.rowid`
    ),
    // Whoever they said was the same person as this member, in groups they aren't in now. They're shown nothing
    // of those, so they can't be saying anything new about them.
    moveUnseenFriends: db.prepare(
      `UPDATE friend_members SET person = ?
       WHERE user_id = ? AND person = (SELECT person FROM friend_members WHERE user_id = ? AND member_id = ?)
         AND NOT EXISTS (SELECT 1 FROM members WHERE members.id = friend_members.member_id AND ${WITH_USER})`
    ),
    saidWith: db.prepare(
      `SELECT o.user_id, o.member_id FROM friend_members f JOIN friend_members o ON o.user_id = f.user_id AND o.person = f.person
       WHERE f.member_id = ? ORDER BY o.rowid`
    ),
    nextPerson: db.prepare('SELECT COALESCE(MAX(person), 0) + 1 AS n FROM friend_members WHERE user_id = ?'),
    putFriendMember: db.prepare(
      `INSERT INTO friend_members (user_id, member_id, person, kept) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, member_id) DO UPDATE SET person = excluded.person, kept = excluded.kept`
    ),
    hiddenPairs: db.prepare(
      `SELECT h.group_id FROM hidden_pairs h
       WHERE h.user_id = ?
         AND (EXISTS (SELECT 1 FROM members me WHERE me.group_id = h.group_id AND me.claimed_by_user_id = ?)
           OR EXISTS (SELECT 1 FROM member_accounts a WHERE a.group_id = h.group_id AND a.user_id = ?))
       ORDER BY h.rowid`
    ),
    hidePair: db.prepare('INSERT INTO hidden_pairs (user_id, group_id) VALUES (?, ?) ON CONFLICT DO NOTHING'),
    showPair: db.prepare('DELETE FROM hidden_pairs WHERE user_id = ? AND group_id = ?'),
    forgetFriendMember: db.prepare('DELETE FROM friend_members WHERE member_id = ?'),
    firstAccountIn: db.prepare(
      'SELECT claimed_by_user_id AS id FROM members WHERE group_id = ? AND claimed_by_user_id IS NOT NULL ORDER BY position LIMIT 1'
    ),
  };

  // Everything a group owns, in an order the foreign keys allow.
  const dropGroup = [
    'DELETE FROM settlements WHERE group_id = ?',
    'DELETE FROM pay_links WHERE group_id = ?',
    'DELETE FROM group_links WHERE group_id = ?',
    'DELETE FROM join_requests WHERE group_id = ?',
    'DELETE FROM expenses WHERE group_id = ?',
    'DELETE FROM expense_changes WHERE group_id = ?',
    'DELETE FROM group_log WHERE group_id = ?',
    'DELETE FROM ledger_entries WHERE group_id = ?',
    'DELETE FROM friend_members WHERE member_id IN (SELECT id FROM members WHERE group_id = ?)',
    'DELETE FROM hidden_pairs WHERE group_id = ?',
    'DELETE FROM member_accounts WHERE group_id = ?',
    'DELETE FROM members WHERE group_id = ?',
    'DELETE FROM expense_groups WHERE id = ?',
  ].map((sql) => db.prepare(sql));

  // What an account leaves behind once its members have been handed back.
  const dropUser = [
    'UPDATE settlements SET pay_link_token = NULL WHERE pay_link_token IN (SELECT token FROM pay_links WHERE created_by_user_id = ?)',
    'DELETE FROM pay_links WHERE created_by_user_id = ?',
    'DELETE FROM join_requests WHERE user_id = ?',
    'DELETE FROM friend_members WHERE user_id = ?',
    'DELETE FROM hidden_pairs WHERE user_id = ?',
    'DELETE FROM idempotency_keys WHERE user_id = ?',
    // Its usage record is in analytics.db: forgetUser in middleware.ts, after this.
    'DELETE FROM users WHERE id = ?',
  ].map((sql) => db.prepare(sql));

  const repo = {
    userById: (id: string) => {
      const r = q.userById.get(id) as Row | undefined;
      return r && toUser(r);
    },
    userByToken: (token: string) => {
      const r = q.userByToken.get(token) as Row | undefined;
      return r && toUser(r);
    },
    /** The account whose sign-in key this was until it was replaced, in the last few minutes. Only good for replaying that replacement. */
    userByPreviousToken: (token: string) => {
      const r = q.userByPreviousToken.get(token, nowIso()) as Row | undefined;
      return r && toUser(r);
    },
    /** The account a Nostr key (hex) is linked to. */
    userByNostr: (pubkey: string) => {
      const r = q.userByNostr.get(pubkey) as Row | undefined;
      return r && toUser(r);
    },
    /** The account's sign-in key, for someone who has just proved they are it. */
    tokenOf: (userId: string) => (q.tokenOf.get(userId) as { token: string }).token,
    /** Links a Nostr key (hex) to the account, or unlinks it with null. */
    setNostr(userId: string, pubkey: string | null) {
      q.setNostr.run(pubkey, userId);
    },
    /**
     * The group the account's spends go to when nothing said picks one, if it
     * still has it. One it has left, or that was deleted, is none.
     */
    defaultGroupOf(userId: string): string | undefined {
      const id = (q.defaultGroupOf.get(userId) as { default_group_id: string | null } | undefined)?.default_group_id;
      return id && repo.memberForUser(id, userId) ? id : undefined;
    },
    setDefaultGroup(userId: string, groupId: string | null) {
      q.setDefaultGroup.run(groupId, userId);
    },
    /** A new one-time challenge, good until `expiresAt`. Expired ones are cleared first. Returns how many are live. */
    addChallenge(challenge: string, expiresAt: string): number {
      q.purgeChallenges.run(nowIso());
      q.insertChallenge.run(challenge, expiresAt);
      return (q.liveChallenges.get() as { n: number }).n;
    },
    /** Uses up a challenge. False if it was never handed out, was used already, or has expired. */
    takeChallenge: (challenge: string) => q.takeChallenge.run(challenge, nowIso()).changes === 1,
    insertUser(u: User, token: string): User {
      q.insertUser.run(u.id, u.displayName, token);
      return u;
    },
    /** What they're called in a group they make from here on. Their name in the groups they're in is each group's, and stays. */
    renameUser(id: string, displayName: string) {
      q.renameUser.run(displayName, id);
    },
    /** A new sign-in key. The old one stops working; it is kept a few minutes only so a lost answer can be replayed. */
    replaceToken(userId: string, token: string) {
      q.replaceToken.run(new Date(Date.now() + PREVIOUS_TOKEN_MS).toISOString(), token, userId);
    },
    /**
     * Removes the account and what only it could use: its pay links, its
     * requests to join, its saved replies, and its usage record. It must already be off every member
     * (unclaimAllOf) and its wallet connection removed (walletStore).
     */
    deleteUser(id: string) {
      for (const stmt of dropUser) stmt.run(id);
    },

    groupsForUser(userId: string): Group[] {
      return (q.groupsForUser.all(userId, userId) as Row[]).map((r) => repo.hydrateGroup(r));
    },

    hydrateGroup(r: Row): Group {
      const memberIds = repo.members(r.id as string).map((m) => m.id);
      return {
        id: r.id as string,
        name: r.name as string,
        currency: r.currency as string,
        memberIds,
        approveJoins: r.approve_joins === 1,
        createdAt: r.created_at as string,
        simplifyDebts: r.simplify_debts === 1,
        ...(r.created_by_member_id ? { createdByMemberId: r.created_by_member_id as string } : {}),
        ...(r.pair && memberIds.length === 2 ? { pair: true as const } : {}),
      };
    },

    /**
     * The group, if this user belongs to it. Non-members get not_found rather
     * than forbidden, so a guessed id reveals nothing.
     */
    groupForUser(groupId: string, userId: string): Group {
      const r = q.groupById.get(groupId) as Row | undefined;
      if (!r || !repo.memberForUser(groupId, userId)) {
        throw new SattleError('not_found', 'That group doesn’t exist.');
      }
      return repo.hydrateGroup(r);
    },

    /** No membership check. Only for public routes that reach a group through a token. */
    group: (id: string) => {
      const r = q.groupById.get(id) as Row | undefined;
      return r && repo.hydrateGroup(r);
    },

    /** A new group lets people in by its link without a yes, until someone in it says otherwise. */
    insertGroup(g: Omit<Group, 'memberIds' | 'approveJoins'>) {
      q.insertGroup.run(
        g.id, g.name, g.currency, g.createdAt, g.simplifyDebts ? 1 : 0, g.createdByMemberId ?? null, g.pair ? 1 : 0
      );
    },
    renameGroup(id: string, name: string) {
      q.renameGroup.run(name, id);
    },
    setSimplifyDebts(id: string, on: boolean) {
      q.setSimplifyDebts.run(on ? 1 : 0, id);
    },
    setApproveJoins(id: string, on: boolean) {
      q.setApproveJoins.run(on ? 1 : 0, id);
    },
    /** The group and everything in it. Its ledger key goes too, so what was mirrored can't be read back from here. */
    deleteGroup(id: string) {
      for (const stmt of dropGroup) stmt.run(id);
    },

    members: (groupId: string) => (q.membersOfGroup.all(groupId) as Row[]).map(toMember),
    /** Adds the member after everyone already in the group. */
    appendMember(m: Omit<Member, 'lightningAddress' | 'alsoHeldBy'>) {
      q.appendMember.run(m.id, m.groupId, m.groupId, m.displayName, m.status, m.claimedByUserId ?? null);
      return repo.member(m.id)!;
    },
    /** For someone in a pair who turned out to be somebody else. Anywhere else a name is the group's, and stays. */
    renameMember(id: string, displayName: string) {
      q.renameMember.run(displayName, id);
    },
    /** Who a member of a pair (Group.pair) is in a group both people are in: see membersMadeFrom. */
    setMadeFrom(id: string, memberId: string) {
      q.setMadeFrom.run(memberId, id);
    },
    madeFrom: (id: string) => (q.madeFrom.get(id) as { id: string | null } | undefined)?.id ?? undefined,
    /** Everyone in a pair who is there because they are this member, in a group both people are in. */
    membersMadeFrom: (memberId: string) => (q.membersMadeFrom.all(memberId) as Row[]).map(toMember),
    /** Who they are in the pairs with someone from none of their groups: nothing says that but the name they made it under. */
    membersMadeAlone: (userId: string) => (q.membersMadeAlone.all(userId) as Row[]).map(toMember),
    member: (id: string) => {
      const r = q.memberById.get(id) as Row | undefined;
      return r && toMember(r);
    },
    setMemberAddress(id: string, address: string) {
      q.setAddress.run(address, id);
      return repo.member(id)!;
    },
    /** The member this user is in the group, on whichever device, if they're in it. */
    memberForUser: (groupId: string, userId: string) => {
      const r = q.memberForUser.get(groupId, userId, userId) as Row | undefined;
      return r && toMember(r);
    },
    /** Hands a ghost to a user. False if someone already has it. */
    claimMember(id: string, userId: string, status: Exclude<Member['status'], 'ghost'>): boolean {
      return q.claimMember.run(userId, status, id).changes === 1;
    },
    /**
     * Makes the user this member too, on another device, alongside the
     * accounts that already are. For a member someone has joined as; a ghost
     * is claimed (claimMember). A wallet the new account has connected makes
     * the member nwc_linked.
     */
    addAccount(id: string, userId: string, status: Exclude<Member['status'], 'ghost'>) {
      q.addAccount.run(id, repo.member(id)!.groupId, userId, nowIso());
      if (status === 'nwc_linked') q.setLinked.run(id);
      return repo.member(id)!;
    },
    /**
     * Takes this account off the member. With other accounts still on it, the
     * member stays joined: the oldest of them becomes the first if this one
     * was, with the member's pay links, so they outlive this account, and it
     * is nwc_linked only while one of them has a wallet. With
     * none, it is a ghost again (unclaimMember).
     */
    removeAccount(id: string, userId: string) {
      const m = repo.member(id);
      if (!m || !isHeldBy(m, userId)) return;
      if (m.claimedByUserId !== userId) {
        q.removeAccount.run(id, userId);
      } else {
        const next = (q.nextAccount.get(id) as { user_id: string } | undefined)?.user_id;
        if (!next) return repo.unclaimMember(id);
        q.removeAccount.run(id, next);
        q.setFirstAccount.run(next, id);
        q.handPayLinks.run(next, id, userId);
      }
      q.refreshLinked.run(id);
    },
    /**
     * What an account that was never this person set as them, with others
     * still on the name: where they're paid, and showing a UPI ID on the
     * group's link. One turned off there stays off, whoever did it.
     */
    forgetTheirs(id: string) {
      q.forgetTheirs.run(id);
    },
    /**
     * The reverse of joining: the member is a ghost again, with its name, history and balance. The group's link can hand it back.
     * Having made the group isn't handed back with it: whoever picks the name next didn't make it.
     */
    unclaimMember(id: string) {
      q.removeAccountsOf.run(id);
      q.unclaimMember.run(id);
      q.forgetCreator.run(id);
    },
    /** Takes the user off every member they are, in every group (removeAccount). */
    unclaimAllOf(userId: string) {
      for (const { id } of q.membersHeldBy.all(userId, userId) as { id: string }[]) repo.removeAccount(id, userId);
    },
    /** How many accounts are in the group: one for each device anyone has joined from. */
    accountCount: (groupId: string) => (q.accountCount.get(groupId, groupId) as { n: number }).n,
    /** In an expense, a payment or a pay link. Such a member can't be deleted without rewriting the ledger. */
    memberHasHistory(groupId: string, memberId: string): boolean {
      if ((q.memberRefs.get(memberId, memberId, memberId, memberId) as { n: number }).n > 0) return true;
      return repo
        .expenses(groupId)
        .some((e) => e.paidByMemberId === memberId || e.parts.some((p) => p.memberId === memberId));
    },
    /** Only for a member with no history. */
    deleteMember(id: string) {
      q.declineJoinRequestsFor.run(id);
      q.forgetFriendMember.run(id);
      q.deleteMember.run(id);
    },

    /** What the user has said about their friends, and what's kept without them: GET /me/friends, and part of GET /sync. */
    friendPrefs(userId: string): FriendPrefs {
      const people = new Map<number, string[]>();
      const said = new Set<number>();
      for (const r of q.friendMembers.all(userId, userId, userId, userId, userId) as { member_id: string; person: number; kept: number }[]) {
        if (!r.kept) said.add(r.person);
        const ids = people.get(r.person);
        if (ids) ids.push(r.member_id);
        else people.set(r.person, [r.member_id]);
      }
      return {
        people: [...people].filter(([n]) => said.has(n)).map(([, ids]) => ids),
        kept: [...people].filter(([n]) => !said.has(n)).map(([, ids]) => ids),
        hidden: (q.hiddenPairs.all(userId, userId, userId) as { group_id: string }[]).map((r) => r.group_id),
      };
    },
    /**
     * These members are one person, to this user, and nobody else they've
     * said anything about is. Each comes out of whoever it was before, and
     * brings along who that was in groups the user has left, so they're still
     * one person if the user comes back. `kept`: nobody said so
     * (FriendPrefs.kept).
     */
    putFriend(userId: string, memberIds: string[], kept = false) {
      const { n } = q.nextPerson.get(userId) as { n: number };
      for (const id of memberIds) {
        q.moveUnseenFriends.run(n, userId, userId, id, userId, userId);
        q.putFriendMember.run(userId, id, n, kept ? 1 : 0);
      }
    },
    /** Everyone who has anything down about who this member is, said or kept, and who is down as the same person. */
    saidWith(memberId: string): { userId: string; ids: string[] }[] {
      const said = new Map<string, string[]>();
      for (const r of q.saidWith.all(memberId) as { user_id: string; member_id: string }[]) said.set(r.user_id, [...(said.get(r.user_id) ?? []), r.member_id]);
      return [...said].map(([userId, ids]) => ({ userId, ids }));
    },
    /** What anyone has said about who this member is. For someone who turned out not to be them. */
    forgetFriendMember(memberId: string) {
      q.forgetFriendMember.run(memberId);
    },
    /** Puts a pair out of this user's sight, or back in it. */
    setPairHidden(userId: string, groupId: string, hidden: boolean) {
      (hidden ? q.hidePair : q.showPair).run(userId, groupId);
    },

    expenses: (groupId: string) => (q.expensesOfGroup.all(groupId) as Row[]).map(toExpense),
    insertExpense(e: Expense) {
      q.insertExpense.run(
        e.id, e.groupId, e.description, e.amount, e.paidByMemberId, e.splitMode, JSON.stringify(e.parts), e.createdAt,
        e.addedByMemberId ?? null, e.original ? JSON.stringify(e.original) : null
      );
      return e;
    },
    expense: (id: string) => {
      const r = q.expenseById.get(id) as Row | undefined;
      return r && toExpense(r);
    },
    /**
     * Replaces what the expense says, and notes the change: for the ledger on
     * Nostr, and with how it read `before` and who changed it, for the
     * group's history.
     */
    updateExpense(e: Expense, before: Expense, byMemberId: string) {
      q.updateExpense.run(
        e.description, e.amount, e.paidByMemberId, e.splitMode, JSON.stringify(e.parts),
        e.original ? JSON.stringify(e.original) : null, e.id
      );
      q.insertExpenseChange.run(e.groupId, e.id, JSON.stringify(e), JSON.stringify(before), byMemberId, nowIso());
      return e;
    },
    /** Removes the expense, and notes that the same way. What it said goes with the note, since its row is gone. */
    deleteExpense(e: Expense, byMemberId: string) {
      q.deleteExpense.run(e.id);
      q.insertExpenseChange.run(e.groupId, e.id, null, JSON.stringify(e), byMemberId, nowIso());
    },
    /** Every edit and removal in the group, in the order they were made. */
    expenseChanges: (groupId: string) => (q.expenseChangesOfGroup.all(groupId) as Row[]).map(toExpenseChange),

    /** Notes a change to the group itself, and who made it, in its log. */
    noteGroupChange(groupId: string, byMemberId: string | undefined, change: GroupChange) {
      q.insertLogEntry.run(groupId, byMemberId ?? null, JSON.stringify(change), nowIso());
    },
    /** The group's log, oldest first (GET /groups/:id/log). */
    groupLog: (groupId: string) => (q.logOfGroup.all(groupId) as Row[]).map(toLogEntry),

    settlements: (groupId: string) => (q.settlementsOfGroup.all(groupId) as Row[]).map(toSettlement),
    settlement: (id: string) => {
      const r = q.settlementById.get(id) as Row | undefined;
      return r && toSettlement(r);
    },
    /**
     * Payments that haven't reached an end state, whose payee is a member this
     * user holds, in any group. Not all of them are still open: an invoice
     * whose quote has lapsed is in here too (isInProgress tells them apart).
     */
    unfinishedToUser: (userId: string) => (q.unfinishedToUser.all(userId, userId) as Row[]).map(toSettlement),
    insertSettlement(s: Settlement) {
      q.insertSettlement.run(
        s.id, s.groupId, s.fromMemberId, s.toMemberId, s.amount, s.currency, s.rail, s.status,
        s.note ?? null, s.recordedByMemberId ?? null, s.viaLink ? 1 : 0, s.upi ? JSON.stringify(s.upi) : null,
        s.original ? JSON.stringify(s.original) : null, s.batchId ?? null, s.batchOf ?? null, s.createdAt, s.updatedAt
      );
      return s;
    },
    /** Everything settled as one payment with this one (Settlement.batchId), itself included. */
    settlementsInBatch: (batchId: string) => (q.settlementsInBatch.all(batchId) as Row[]).map(toSettlement),
    /**
     * Marks a settlement settled on someone's word as undone by this member.
     * False when it isn't one, or has been undone already.
     */
    undoSettlement(id: string, byMemberId: string) {
      return q.undoSettlement.run(byMemberId, nowIso(), id).changes === 1;
    },

    updateSettlement(
      id: string,
      patch: Partial<Pick<Settlement, 'status' | 'quote' | 'destination' | 'preimage' | 'failureReason'>>
    ): Settlement {
      const cols: Record<string, unknown> = {};
      if (patch.status !== undefined) cols.status = patch.status;
      if (patch.quote !== undefined) cols.quote = JSON.stringify(patch.quote);
      if (patch.destination !== undefined) cols.destination = patch.destination;
      if (patch.preimage !== undefined) cols.preimage = patch.preimage;
      if (patch.failureReason !== undefined) cols.failure_reason = patch.failureReason;
      cols.updated_at = nowIso();
      const keys = Object.keys(cols);
      db.prepare(`UPDATE settlements SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
        ...(keys.map((k) => cols[k]) as (string | number | null)[]),
        id
      );
      return repo.settlement(id)!;
    },

    payLink: (token: string) => {
      const r = q.payLinkByToken.get(token) as Row | undefined;
      return r && toPayLink(r);
    },
    insertPayLink(link: PayLink, createdByUserId: string) {
      q.insertPayLink.run(
        link.token, link.groupId, link.fromMemberId, link.toMemberId, link.amount, createdByUserId, link.createdAt
      );
      return link;
    },
    /** Records that this settlement came from opening the link. */
    /** Server-side invoice details the Settlement type leaves out. */
    invoiceOf(id: string) {
      const r = q.paymentHashOf.get(id) as { payment_hash: string | null; pay_link_token: string | null } | undefined;
      return r && { paymentHash: opt<string>(r.payment_hash), payLinkToken: opt<string>(r.pay_link_token) };
    },
    settlementByPaymentHash: (hash: string) => {
      const r = q.settlementByPaymentHash.get(hash) as Row | undefined;
      return r && toSettlement(r);
    },
    /** Confirms with a checked preimage. False if it was already confirmed. */
    confirmWithProof(id: string, preimage: string) {
      return q.confirmWithProof.run(preimage, nowIso(), id).changes === 1;
    },

    attachToPayLink(settlementId: string, token: string) {
      q.attachToPayLink.run(token, settlementId);
    },
    /** The settlement the link opened most recently, whatever its status. */
    latestForPayLink: (token: string) => {
      const r = q.latestForPayLink.get(token) as Row | undefined;
      return r && toSettlement(r);
    },

    /**
     * The newest pay link for exactly this debt and amount that can still be
     * paid, whoever made it. One that was already paid doesn't count: the same
     * two people can owe the same amount again, and that is a new debt.
     */
    payLinkFor: (d: Pick<Debt, 'groupId' | 'fromMemberId' | 'toMemberId' | 'amount'>) => {
      const r = q.payLinkFor.get(d.groupId, d.fromMemberId, d.toMemberId, d.amount) as Row | undefined;
      return r && toPayLink(r);
    },

    groupLink: (token: string) => {
      const r = q.groupLinkByToken.get(token) as Row | undefined;
      return r && toGroupLink(r);
    },
    groupLinkFor: (groupId: string) => {
      const r = q.groupLinkByGroup.get(groupId) as Row | undefined;
      return r && toGroupLink(r);
    },
    /** A group has one link at a time: this one takes the place of any before it. */
    replaceGroupLink(link: GroupLink) {
      q.deleteGroupLink.run(link.groupId);
      q.insertGroupLink.run(link.token, link.groupId, link.createdAt);
      return link;
    },
    deleteGroupLink(groupId: string) {
      q.deleteGroupLink.run(groupId);
    },
    /** The account of the first member who has one. Every group has at least one. */
    firstAccountIn: (groupId: string) => (q.firstAccountIn.get(groupId) as { id: string } | undefined)?.id,

    joinRequest: (id: string) => {
      const r = q.joinRequestById.get(id) as Row | undefined;
      return r && toJoinRequest(r);
    },
    /** The requests waiting on someone in the group, oldest first. */
    pendingJoins: (groupId: string) => (q.joinRequestsOfGroup.all(groupId) as Row[]).map(toJoinRequest),
    pendingJoinCount: (groupId: string) => (q.pendingJoinCount.get(groupId) as { n: number }).n,
    /** Everything this user has asked to join, waiting or turned down. */
    joinRequestsOf: (userId: string) => (q.joinRequestsOfUser.all(userId) as Row[]).map(toJoinRequest),
    /** Takes the place of the user's last request for this group. */
    putJoinRequest(r: Omit<StoredJoinRequest, 'status'>) {
      q.upsertJoinRequest.run(
        r.id,
        r.groupId,
        r.userId,
        r.memberId ?? null,
        r.displayName,
        r.code,
        r.createdAt
      );
      return repo.joinRequest(r.id)!;
    },
    declineJoinRequest(id: string) {
      q.setJoinRequestStatus.run('declined', id);
    },
    deleteJoinRequest(id: string) {
      q.deleteJoinRequest.run(id);
    },
  };

  return repo;
}

export type Repo = ReturnType<typeof createRepo>;

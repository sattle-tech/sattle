/**
 * The only seam between the UI and the backend. Screens talk to this and
 * nothing else, so MockClient and ApiClient are interchangeable.
 *
 * Adding a method? Add it to MockClient in the same change, so the app keeps
 * running without the server.
 *
 * Writes take an optional `idempotencyKey`. Pass the same key when the user
 * retries the same action (ActionKeys does this), so a request that reached
 * the server before its response was lost isn't carried out twice. Without
 * one, each call gets a fresh key.
 */

import type {
  ConversionRate,
  CreateGroupInput,
  CreateSettlementInput,
  Debt,
  Expense,
  ExpenseInput,
  Feedback,
  FeedbackInput,
  FriendPrefs,
  Group,
  GroupGuestView,
  GroupLink,
  GuestView,
  HistoryEntry,
  JoinView,
  JoinAs,
  JoinRequest,
  LedgerBackup,
  LinkPayment,
  MarkSettledInput,
  Member,
  OpenPairInput,
  OpenedPair,
  PayLink,
  PendingJoin,
  ReceiveAddress,
  ReportUpiPaymentInput,
  Settlement,
  SettleTogetherInput,
  SyncAnswer,
  UpiOnGroupLink,
  UpiPayee,
  UpiProfile,
  User,
  WalletConnection,
  WhoIAm,
  PaymentMode,
} from '@sattle/core';

export interface SattleClient {
  /**
   * Everything the app's main screens show, in one answer: who the user is,
   * each of their groups whole (members, expenses, settlements, who is
   * waiting to join), their requests to join, and their UPI ID.
   * With `groups`, only those groups (any the user isn't in are left out).
   * Pass the `version` the last answer for the same groups had: if nothing
   * has changed since, the answer is only `{ version, unchanged: true }`.
   * AppData keeps the copy the screens are drawn from.
   */
  sync(version?: string, groups?: readonly string[]): Promise<SyncAnswer>;

  getCurrentUser(): Promise<User>;
  /**
   * What the user is called. Their own name, and no group's: the one they
   * have in each group they're in stays (beSomeoneElse changes who they are
   * in one).
   */
  setMyName(displayName: string): Promise<User>;
  /** Real money or a simulation. Decides who can be offered Pay; see canReceive. */
  getPaymentMode(): Promise<PaymentMode>;

  getGroups(): Promise<Group[]>;
  getGroup(groupId: string): Promise<Group>;
  /** The creator becomes a joined member; everyone in memberNames starts as a ghost. */
  createGroup(input: CreateGroupInput, idempotencyKey?: string): Promise<Group>;
  getMembers(groupId: string): Promise<Member[]>;
  /** Adds a ghost. */
  addMember(groupId: string, displayName: string, idempotencyKey?: string): Promise<Member>;

  getExpenses(groupId: string): Promise<Expense[]>;
  addExpense(input: ExpenseInput, idempotencyKey?: string): Promise<Expense>;
  /** What one `from` is worth now in the smallest unit of `to`, the group's currency: for an expense, or a debt, paid in another. */
  getConversionRate(from: string, to: string): Promise<ConversionRate>;

  /** What is owed, simplified or not as the group chose (groupDebts), counting only confirmed settlements. */
  getDebts(groupId: string): Promise<Debt[]>;

  getSettlements(groupId: string): Promise<Settlement[]>;
  getSettlement(settlementId: string): Promise<Settlement>;
  /**
   * Returns in a non-terminal state. Subscribe with onSettlementUpdate for
   * the rest. Throws `member_cannot_receive` for a recipient with nowhere to
   * receive — call resolveSettlementOptions first so that never happens.
   */
  createSettlement(input: CreateSettlementInput, idempotencyKey?: string): Promise<Settlement>;
  markSettledManually(
    input: MarkSettledInput,
    idempotencyKey?: string
  ): Promise<Settlement>;
  /**
   * Proof of payment: the preimage the payer's wallet handed back. Confirms
   * the payment if it's this invoice's, even one already called expired
   * (it may have been paid late). Sending it twice is fine. Throws
   * `invalid_input` for anything else.
   */
  submitProof(settlementId: string, preimage: string, idempotencyKey?: string): Promise<Settlement>;
  /**
   * Undoes a payment settled on someone's word (marked settled, paid by UPI,
   * or said on a shared link), for its payer, the person owed, or whoever
   * recorded it (canUndo). What it paid is owed again, and the history keeps
   * both it and its undoing. One settled together with others
   * (settleTogether) undoes them all, in each of their groups. Returns it,
   * `undone`. Undoing it again takes back any of those that still count, and
   * otherwise changes nothing. Throws `conflict` for a Lightning payment,
   * `invalid_input` for anyone else.
   */
  undoSettlement(settlementId: string, idempotencyKey?: string): Promise<Settlement>;
  /** Returns an unsubscribe function. */
  onSettlementUpdate(settlementId: string, cb: (s: Settlement) => void): () => void;

  /** Stores a payout address for a ghost. Their status stays `ghost`. */
  setMemberPayoutAddress(memberId: string, address: string): Promise<Member>;

  /** The group's ledger on Nostr, and the key that reads it back without this server. Members only. */
  getLedgerBackup(groupId: string): Promise<LedgerBackup>;

  /**
   * What has happened in the group, newest first: every expense added,
   * changed or removed, and every debt settled, each with when and, where
   * someone did it, who. A settlement comes whole, so a Lightning payment
   * has its proof on it. Payments that didn't finish aren't here. Members only.
   */
  getHistory(groupId: string): Promise<HistoryEntry[]>;

  // -- pay links ------------------------------------------------------------
  // One debt at /s/<token>, handed out by the group's page (payFromGroupLink).

  /**
   * Public. Call once when the guest page loads. The view says how the link
   * can be paid (`payable`, `upi`). With Lightning the only way, it mints a
   * fresh invoice unless one is already in progress. When it can also be paid
   * by UPI it mints nothing until the payer has chosen: call it again with
   * `'lightning'` for the invoice. Throws `link_expired` if the debt is gone.
   */
  openPayLink(token: string, rail?: 'lightning'): Promise<GuestView>;
  /** Public, read-only. */
  getGuestView(token: string): Promise<GuestView>;
  /**
   * Public. Proof of payment for any invoice this link opened; the view
   * shows the payment it proved. Throws `invalid_input` if it isn't one.
   */
  submitGuestProof(token: string, preimage: string, idempotencyKey?: string): Promise<GuestView>;
  /** Public. Returns an unsubscribe function. */
  onGuestViewUpdate(token: string, cb: (v: GuestView) => void): () => void;
  /**
   * Public. Where to pay the link's debt by UPI, when the view says `upi`.
   * Throws `member_cannot_receive` when it can't be, `link_expired` once the
   * link has been paid or the debt is gone.
   */
  getPayLinkUpi(token: string): Promise<UpiPayee>;
  /**
   * Public. Says the link's debt was paid by UPI. That settles it at once,
   * and the view it returns shows it paid. The person owed can undo it if it
   * never arrived, and the link can then be paid again.
   */
  payLinkPaidByUpi(token: string, idempotencyKey?: string): Promise<GuestView>;

  // -- joining -------------------------------------------------------------
  //
  // The group's link (below) is also how someone joins: with the same token,
  // they pick which of the group's people they are, someone who has joined
  // included, or give their own name, and are in (`join`). A group that
  // approves joins (Group.approveJoins, `setApproveJoins`) makes that a
  // request instead (`askToJoin`), which someone already in the group lets
  // in, so a forwarded link can't be used to become someone.

  /** Public. Who the group's link offers to join as, and whether picking one joins or asks. Throws `not_found` for a link that was replaced or turned off. */
  getJoinView(token: string): Promise<JoinView>;
  /**
   * The signed-in user joins the link's group, at once, and gets their Member.
   * With a `ref`, one of `getJoinView`'s `members`, they become that member;
   * with a `displayName`, they're added as a new one. Throws `conflict` when
   * the group approves joins (ask instead), or when the name is a member
   * still waiting to be picked or someone who has joined.
   */
  join(token: string, as: JoinAs, idempotencyKey?: string): Promise<Member>;
  /**
   * The group a link is for, when the signed-in user is already in it; null
   * when they aren't. The link is the one in the group's chat, so the people in
   * the group open it too, and the join page has nobody to offer them: the app
   * opens the group instead. Throws as `getJoinView` does for a link that can't be used.
   */
  getJoinedGroup(token: string): Promise<Group | null>;
  /**
   * The signed-in user asks to join the link's group, and is in once someone
   * there says yes: the way in to a group that approves joins. With a `ref`,
   * one of `getJoinView`'s, they ask to be that member, alongside anyone who
   * has joined as them.
   * With a `displayName`, they ask to be added as a new member; throws
   * `conflict` if that name is a member still waiting to be picked. Asking
   * again replaces their last request for the group.
   */
  askToJoin(token: string, as: JoinAs, idempotencyKey?: string): Promise<JoinRequest>;
  /** The user's own requests, waiting or turned down. One that was let in is gone, and the group is in getGroups. */
  getMyJoinRequests(): Promise<JoinRequest[]>;
  /** Takes back a request, or clears one that was turned down. */
  withdrawJoinRequest(requestId: string, idempotencyKey?: string): Promise<void>;
  /** Members only. Who is waiting to be let in, oldest first. */
  getPendingJoins(groupId: string): Promise<PendingJoin[]>;
  /**
   * Anyone in the group. They become the member they asked to be, or a new
   * one; anyone else asking to be that member is turned down. Throws
   * `conflict` if it was turned down already or someone joined as them since.
   */
  approveJoin(requestId: string, idempotencyKey?: string): Promise<Member>;
  /** Anyone in the group. The person asking sees it was turned down. */
  declineJoin(requestId: string, idempotencyKey?: string): Promise<void>;
  /**
   * For someone who joined as the wrong person: from here on they are the
   * member they say, another of the group's or a new one under their own
   * name. The name they had keeps its balance and history, for whoever it
   * belongs to. Returns who they are now. Throws `conflict` while a payment
   * that name is part of is under way, or for a new name the group already
   * has (pick them instead), and `invalid_input` for whoever made the group.
   */
  beSomeoneElse(groupId: string, who: WhoIAm, idempotencyKey?: string): Promise<Member>;

  // -- friends --------------------------------------------------------------
  //
  // The people in the user's groups, each one person however many they share.
  // The app works out who is who from what it already has (matchFriends).
  // What it can't tell, the user says, for themselves alone: FriendPrefs, in
  // SyncView.friends too, which an older server leaves out.

  /**
   * Each list is one person, as the members they are in the user's groups:
   * everyone in one list are the same person, and two lists are two people.
   * It replaces whatever was said about any of them before. Throws
   * `conflict` for two people in one group.
   */
  setFriends(people: string[][], idempotencyKey?: string): Promise<FriendPrefs>;
  /**
   * What the user and one friend share outside every group, in one currency
   * (Group.pair): the one there is, or a new one, whole. Ask for it as the
   * first spend in it is saved. A friend who has joined since it was made is
   * let into it. After that it's a group like any other to every call here.
   */
  openPair(input: OpenPairInput, idempotencyKey?: string): Promise<OpenedPair>;
  /** Puts one of those out of the user's sight, or back in it. The friend keeps it, and isn't told. */
  hidePair(groupId: string, hidden: boolean, idempotencyKey?: string): Promise<FriendPrefs>;
  /**
   * Settles what the user and one friend owe each other in several groups, in
   * one currency, as one payment of the difference: all of it or none. With
   * `upi` the user paid the difference by UPI. Undoing one undoes them all.
   * With `seen` too, the money has gone, so it's kept whatever is owed by now:
   * what was marked settled meanwhile is answered as it is, and not again.
   * Throws `conflict` when any of it has a Lightning payment under way or,
   * without `seen`, isn't owed any more.
   */
  settleTogether(input: SettleTogetherInput, idempotencyKey?: string): Promise<Settlement[]>;

  // -- group links ----------------------------------------------------------
  //
  // One link for the whole group, and the only one it has: whoever holds it
  // sees the spends and who owes whom, can pay a debt, and can join, or ask to.
  // It can't change anything.

  /** The group's link, or null when it has none. */
  getGroupLink(groupId: string): Promise<GroupLink | null>;
  /**
   * Makes the group's link; anyone in the group can. If there was one, it
   * stops working. Share `${APP_URL}${groupLinkPath(token)}`.
   */
  createGroupLink(groupId: string, idempotencyKey?: string): Promise<GroupLink>;
  /** Turns the group's link off. */
  removeGroupLink(groupId: string, idempotencyKey?: string): Promise<void>;
  /** Public. What the group page shows. Throws `not_found` for a link that was replaced or turned off. */
  getGroupGuestView(token: string): Promise<GroupGuestView>;
  /**
   * Public. Someone on the group page chose the debt `ref` to pay: all of it,
   * or the part `amount`. Returns the token of a pay link for that; open it
   * like any pay link. Throws `link_expired` if the debt is gone,
   * `member_cannot_receive` if the person owed has nowhere to receive,
   * `conflict` for more than is owed.
   */
  payFromGroupLink(token: string, ref: string, amount?: number, idempotencyKey?: string): Promise<{ token: string }>;
  /**
   * Public. Where to pay the debt `ref` by UPI, when the person owed allows it
   * from shared links (the debt's `upi` or `upiInRupees`). Throws
   * `member_cannot_receive` when they don't, `link_expired` if the debt is gone.
   */
  getGroupLinkUpi(token: string, ref: string): Promise<UpiPayee>;
  /**
   * Public. Says the debt `ref` was paid by UPI: all of it, or what `paid`
   * says, which has the rupees when the group isn't kept in them. That settles
   * it at once; the person owed can undo it if it never arrived. Throws
   * `conflict` for more than is owed.
   */
  groupLinkPaidByUpi(token: string, ref: string, paid?: LinkPayment, idempotencyKey?: string): Promise<void>;
  /**
   * Public. Marks the debt `ref` as paid another way, all of it or what `paid`
   * says: cash, or UPI to the person's phone number. Needs no UPI ID or
   * Lightning address, only the debt's `markable`, which says the person owed
   * has joined, so someone can undo it if it never arrived. It settles the
   * debt at once. Throws `conflict` when they haven't joined, for more than
   * is owed, or while a Lightning payment for it is under way, `link_expired`
   * if the debt is gone.
   */
  markPaidFromGroupLink(token: string, ref: string, paid?: LinkPayment, idempotencyKey?: string): Promise<void>;

  // -- changing and removing ------------------------------------------------
  //
  // Nobody can undo what someone else is owed: an expense is its payer's to
  // change (and whoever added it), a group goes only once it's settled, and a member who is part of
  // the ledger stays in it. What you can always do is take yourself out.

  /**
   * Replaces what an expense says. Only the person who paid may, once they've
   * joined, and whoever added it (`invalid_input` for anyone else); what a
   * ghost paid, anyone in the group may change. See canChangeExpense.
   */
  updateExpense(expenseId: string, input: ExpenseInput, idempotencyKey?: string): Promise<Expense>;
  /** Same rule as updateExpense. */
  deleteExpense(groupId: string, expenseId: string, idempotencyKey?: string): Promise<void>;

  renameGroup(groupId: string, name: string, idempotencyKey?: string): Promise<Group>;
  /**
   * Turns simplifying the group's debts on or off, for everyone in it
   * (Group.simplifyDebts). Throws `conflict` while a payment is under way or
   * a UPI payment hasn't been confirmed: the debt it's for could move.
   */
  setSimplifyDebts(groupId: string, on: boolean, idempotencyKey?: string): Promise<Group>;
  /** Anyone in the group: whether people join by its link at once (off) or have to be let in (on). Returns the Group. */
  setApproveJoins(groupId: string, on: boolean, idempotencyKey?: string): Promise<Group>;
  /** For everyone in it. Throws `conflict` while anything is owed or a payment is under way. */
  deleteGroup(groupId: string, idempotencyKey?: string): Promise<void>;
  /**
   * Removes a ghost that no expense or payment names. Throws `conflict` for
   * one that is part of the ledger, `invalid_input` for someone who has joined.
   */
  removeMember(groupId: string, memberId: string, idempotencyKey?: string): Promise<void>;
  /**
   * Your member becomes a ghost again, with its name and balance, and you
   * lose the group; its link brings you back. Throws `conflict` if you're
   * the only one with an account, or a payment to you is under way. What two
   * friends share (Group.pair) is left only by one of several devices on a
   * name, and otherwise throws `invalid_input`: it's hidden instead.
   */
  leaveGroup(groupId: string, idempotencyKey?: string): Promise<void>;

  // -- wallet connection ----------------------------------------------------

  /** Throws `invalid_wallet` unless the connection grants NWC_REQUIRED_METHODS. */
  connectWallet(nwcUri: string): Promise<WalletConnection>;
  getWalletConnection(): Promise<WalletConnection>;
  /** The server forgets the connection string. Throws `conflict` while a payment to you is under way. */
  disconnectWallet(): Promise<WalletConnection>;

  /**
   * The user's own Lightning address for receiving, for wallets that can't do
   * NWC. Covers every group they're in; their NWC connection, if any, is used
   * first.
   */
  getReceiveAddress(): Promise<ReceiveAddress>;
  /**
   * The server asks the address for its payment details before saving, so a
   * typo is caught here. Throws `invalid_address`, or `network` if it didn't answer.
   */
  setReceiveAddress(address: string): Promise<ReceiveAddress>;
  clearReceiveAddress(): Promise<ReceiveAddress>;

  // -- UPI ------------------------------------------------------------------
  //
  // Settling a rupee debt outside Lightning. Sattle can't see a UPI payment,
  // so the payer's side says it went through, which settles it, and the
  // person owed can undo it if it never arrived (undoSettlement).

  /** The user's own UPI ID, for every group they're in. */
  getUpiId(): Promise<UpiProfile>;
  /** Throws `invalid_input` when it isn't a UPI ID. */
  setUpiId(upiId: string): Promise<UpiProfile>;
  /**
   * Whether anyone holding one of the user's groups' shared links may be
   * shown their UPI ID to pay them, in every group they're in. It is on from
   * the start; this turns it off, or on again.
   */
  setUpiOnGroupLinks(on: boolean): Promise<UpiProfile>;
  /** The same for one group: what applies to its shared link, and whether the user chose that for it alone. */
  getUpiOnGroupLink(groupId: string): Promise<UpiOnGroupLink>;
  /**
   * Chooses for one group, which wins over the choice for all of them. `null`
   * goes back to following it.
   */
  setUpiOnGroupLink(groupId: string, on: boolean | null): Promise<UpiOnGroupLink>;
  clearUpiId(): Promise<UpiProfile>;

  // -- Siri -----------------------------------------------------------------

  /**
   * The group a spend told to Siri goes to when it doesn't name one, or when
   * the people named are in more than one group; null for none. In
   * SyncView.defaultGroupId too. Throws `not_found` for a group the user isn't in.
   */
  setDefaultGroup(groupId: string | null): Promise<{ groupId: string | null }>;
  /**
   * Where to pay a member over UPI. Only for someone who owes them: throws
   * `conflict` otherwise, and `member_cannot_receive` if they have no UPI ID.
   */
  getUpiPayee(groupId: string, memberId: string): Promise<UpiPayee>;
  /**
   * The payer's side says a UPI payment went through. On Android that is
   * their UPI app, with the ids it handed back. Where no app says anything,
   * it is the payer (`byPayer`), with the `reference` their UPI app showed
   * them if they have it. Either way it settles the debt straight away on
   * their word, keeping what was given, with nothing for the person owed to
   * confirm; they can undo it if it never arrived (undoSettlement). With
   * `seen`, it's kept whatever is owed by now, and if it was marked settled
   * meanwhile the answer can be that payment. Throws as
   * any payment does (not the payer, more than is owed, nothing owed),
   * `member_cannot_receive` when the person owed has no UPI ID, and
   * `invalid_input` for a reference that couldn't be one.
   */
  reportUpiPayment(input: ReportUpiPaymentInput, idempotencyKey?: string): Promise<Settlement>;

  // -- account --------------------------------------------------------------

  /**
   * Ends the signed-in account for good: you leave every group (one only you
   * could open is deleted), and the wallet connection and the links you sent
   * go. Throws `conflict` while a payment to you is under way.
   */
  deleteAccount(): Promise<void>;

  /**
   * A new sign-in key for this account, returned as the token. The old one
   * stops working at once, on every device signed in with it. Pass the same
   * `idempotencyKey` to retry: with the old token, a retry still gets the
   * answer it missed, for a few minutes.
   */
  replaceSignInKey(idempotencyKey?: string): Promise<string>;

  /**
   * Links a Nostr key to this account, with a proof the key signed (see
   * @sattle/core nostrAuth and ApiClient's nostrChallenge). Signing in with
   * it then opens the account anywhere. Answers the User, with its npub.
   * Throws `conflict` if another account has the key.
   */
  linkNostr(event: unknown): Promise<User>;
  /** Unlinks the account's Nostr key. Answers the User. */
  unlinkNostr(): Promise<User>;

  /** Sends a bug or feedback. Its id is where its screenshots go. */
  sendFeedback(input: FeedbackInput, idempotencyKey?: string): Promise<{ id: string }>;
  /** One of its screenshots, a JPEG in base64, by its place from 0. The same place again replaces it. */
  sendScreenshot(reportId: string, place: number, jpeg: string): Promise<void>;
  /** What this account has sent, newest first, with what each was answered. */
  getFeedback(): Promise<Feedback[]>;
  /** They've read a reply to them, so it isn't put up again. */
  sawReply(replyId: string): Promise<void>;
}

export function newIdempotencyKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * One idempotency key per user action. The same action with the same input
 * keeps its key until it succeeds, so retrying after a network error replays
 * the first attempt if it got through, instead of doing it twice.
 *
 * Keeping the key after any error is safe: the server only stores a key once
 * the request succeeds, so after a real failure the retry runs afresh.
 * Changing the input makes it a different action with a new key.
 *
 * Running the same action again while it's still in flight (a double tap)
 * joins that request instead of sending a second one, which the server
 * would refuse with "still being processed" even though the first worked.
 */
export class ActionKeys {
  private keys = new Map<string, string>();
  private inFlight = new Map<string, Promise<unknown>>();

  run<T>(action: string, input: unknown, fn: (key: string) => Promise<T>): Promise<T> {
    const id = `${action} ${JSON.stringify(input)}`;
    const running = this.inFlight.get(id);
    if (running) return running as Promise<T>;

    let key = this.keys.get(id);
    if (!key) this.keys.set(id, (key = newIdempotencyKey()));
    const k = key;
    const attempt = new Promise<T>((resolve) => resolve(fn(k)))
      .then((result) => {
        this.keys.delete(id);
        return result;
      })
      .finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, attempt);
    return attempt;
  }
}

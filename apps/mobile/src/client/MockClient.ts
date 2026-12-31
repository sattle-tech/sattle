/**
 * In-memory client with latency and failure injection.
 *
 * It enforces the same rules the server will: ghosts can't receive, and a
 * settlement walks created → awaiting_payment → in_flight → confirmed
 * asynchronously, so no screen can be built on the assumption that paying
 * is instant.
 */

import {
  LEDGER_STATUSES,
  NWC_REQUIRED_METHODS,
  SattleError,
  TERMINAL_STATUSES,
  UPI_CURRENCY,
  buildHistory,
  buildQuote,
  accountsOf,
  canChangeExpense,
  leftToRecord,
  whoCanChangeExpense,
  canDeleteGroup,
  isHeldBy,
  isSettledUp,
  canReceive,
  canUndo,
  currencyWord,
  demoConversionRate,
  demoRatePerBtc,
  foreignAmountProblem,
  foreignPaymentProblem,
  friendName,
  groupDebts,
  isInProgress,
  fixtures,
  matchFriends,
  pairFor,
  pairName,
  parseLightningAddress,
  parseUpiId,
  parseUpiReference,
  resolveParts,
  sameExpense,
  sameName,
  settledOutsideLink,
  toGuestSettlement,
  toGuestSettlementFromElsewhere,
  type ConversionRate,
  type CreateGroupInput,
  type CreateSettlementInput,
  type Debt,
  type DebtToSettle,
  type Expense,
  type ExpenseChange,
  type ExpenseInput,
  type Feedback,
  type FriendPrefs,
  type Group,
  type GroupGuestView,
  type GroupChange,
  type GroupLink,
  type GroupLogEntry,
  type GroupSnapshot,
  type GuestView,
  type JoinView,
  type JoinAs,
  type JoinRequest,
  type LedgerBackup,
  type LinkPayment,
  type MarkSettledInput,
  type Member,
  type OpenPairInput,
  type OpenedPair,
  type PayLink,
  type PendingJoin,
  type ReceiveAddress,
  type ReportUpiPaymentInput,
  type Settlement,
  type SettleTogetherInput,
  type SyncAnswer,
  type SyncView,
  type UpiOnGroupLink,
  type UpiPayee,
  type UpiProfile,
  type UpiReceipt,
  type User,
  type WalletConnection,
  type WhoIAm,
} from '@sattle/core';
import type { SattleClient } from './SattleClient';

export interface MockClientOptions {
  /** Delay applied to every call. Default 400ms. */
  latencyMs?: number;
  /**
   * 0..1 chance that any call throws a network error. Half of those happen
   * after a write was carried out, as if the response was lost, so retrying
   * with a new key does it twice.
   */
  failureRate?: number;
  /** Every settlement ends in `failed`. */
  alwaysFailSettlement?: boolean;
  /** How long a payment spends in flight. Default 2500ms. */
  settleDelayMs?: number;
  /** INR per BTC used for quotes. */
  rateFiatPerBtc?: number;
}

/** An encrypted ledger entry on nos.lol, published by sattle.axiosiiitl.dev. */
const DEMO_LEDGER_EVENT =
  'nevent1qvzqqqqj05pzpk822p272gytnv4f46k44a5cnzuhz0e2kr0zs3yakqrdvpfhdpekqyxhwumn8ghj7mn0wvhxcmmvqqsdzz0t8pwr7lmaf3yf5ma7pcwq5cdp0gw77l6antyuk6jfucvlwjc04y386';

export class MockClient implements SattleClient {
  private groups: Group[];
  private members: Member[];
  private expenses: Expense[];
  /** Every edit and removal, in the order they were made, as the server notes them. The history is read off these. */
  private expenseChanges: Array<ExpenseChange & { groupId: string }> = [];
  /** Each group's log, as the server keeps it (group_log). */
  private groupLog: GroupLogEntry[] = [];
  private settlements: Settlement[];
  private payLinks: PayLink[];
  /** token → the settlement that link last opened */
  private payLinkSettlements: Record<string, string>;
  private groupLinks: GroupLink[];
  private wallet: WalletConnection = { connected: false, methods: [], excessMethods: [] };
  private receiveAddress: string | null = null;
  /** user id → their UPI ID. Om has one, so the demo has someone to pay by UPI. */
  private upiIds: Record<string, string> = { 'u-om': 'om@okhdfcbank' };
  /** user id → whether shared group links may show their UPI ID, in every group they're in. On until they choose. */
  private upiOnLinks: Record<string, boolean> = {};
  /** The current user's default group (setDefaultGroup), or none. */
  private defaultGroupId: string | null = null;
  /** member id → what that person chose for that one group, which wins. Absent while the group follows the other. */
  private upiOnLinkChoices: Record<string, boolean> = {};
  /** What the user is called. Theirs from the fixtures, until they turn out to be somebody else (beSomeoneElse). */
  private myName = fixtures.currentUser.displayName;
  /** Who is one person, as the user has said (FriendPrefs.people) or as is kept without them (kept), and the pairs they've hidden. */
  private people: string[][] = [];
  private kept: string[][] = [];
  private hiddenPairs: string[] = [];
  /** A pair's member id → who they are in the group it was made from, as the server's made_from_member_id. */
  private madeFrom: Record<string, string> = {};
  /**
   * Requests to join, as the server keeps them. One is waiting in Goa trip,
   * from someone asking to be Aman, so the demo shows letting someone in.
   */
  private joinRequests: Array<{
    id: string;
    groupId: string;
    userId: string;
    memberId?: string;
    displayName: string;
    code: string;
    status: JoinRequest['status'];
    createdAt: string;
  }> = [
    {
      id: 'jr-demo-aman',
      groupId: 'g-goa',
      userId: 'u-aman',
      memberId: 'm-goa-aman',
      displayName: 'Aman',
      code: '4821',
      status: 'pending',
      createdAt: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
    },
  ];
  private listeners = new Map<string, Set<(s: Settlement) => void>>();
  /** idempotency key → the first reply, like the server's table. */
  private replies = new Map<string, unknown>();
  private seq = 0;
  private readonly opts: Required<MockClientOptions>;

  constructor(options: MockClientOptions = {}) {
    this.opts = {
      latencyMs: 400,
      failureRate: 0,
      alwaysFailSettlement: false,
      settleDelayMs: 2500,
      rateFiatPerBtc: 9_000_000,
      ...options,
    };
    // Deep copies so two clients never share state.
    this.groups = structuredClone(fixtures.groups);
    this.members = structuredClone(fixtures.members);
    this.expenses = structuredClone(fixtures.expenses);
    this.settlements = structuredClone(fixtures.settlements);
    this.payLinks = structuredClone(fixtures.payLinks);
    this.payLinkSettlements = { ...fixtures.payLinkSettlements };
    this.groupLinks = structuredClone(fixtures.groupLinks);
  }

  // -- plumbing -------------------------------------------------------------

  /** With a key, a repeat returns the first reply instead of running `fn` again. */
  private async call<T>(fn: () => T, idempotencyKey?: string): Promise<T> {
    if (this.opts.latencyMs > 0) await sleep(this.opts.latencyMs * (0.6 + Math.random() * 0.8));
    const lost = Math.random() < this.opts.failureRate;
    if (lost && Math.random() < 0.5) throw networkError();

    let reply: T;
    if (idempotencyKey && this.replies.has(idempotencyKey)) {
      reply = this.replies.get(idempotencyKey) as T;
    } else {
      reply = structuredClone(fn());
      if (idempotencyKey) this.replies.set(idempotencyKey, reply);
    }

    // The write happened; only the response goes missing.
    if (lost) throw networkError();
    return structuredClone(reply);
  }

  private id(prefix: string) {
    return `${prefix}-${Date.now().toString(36)}-${++this.seq}`;
  }

  private lastNow = 0;

  /** Each call is later than the last, as on the server (repo.ts nowIso). */
  private now() {
    this.lastNow = Math.max(Date.now(), this.lastNow + 1);
    return new Date(this.lastNow).toISOString();
  }

  private findGroup(groupId: string) {
    const g = this.groups.find((x) => x.id === groupId);
    if (!g) throw new SattleError('not_found', 'That group doesn’t exist.');
    return g;
  }

  /** The server's rules: only the payer pays (checkPayer); anyone in the group may mark a debt settled. */
  private checkCaller(input: { fromMemberId: string; toMemberId: string }, as: 'payer' | 'manual') {
    const me = fixtures.currentUser.id;
    const payer = this.members.find((m) => m.id === input.fromMemberId);
    const payee = this.members.find((m) => m.id === input.toMemberId);
    if (!payer || !payee) throw new SattleError('not_found', 'That member isn’t in this group.');
    if (as === 'payer' && !isHeldBy(payer, me)) {
      throw new SattleError('invalid_input', `Only ${payer.displayName} can pay this.`);
    }
  }

  private me(): User {
    return { ...fixtures.currentUser, displayName: this.myName };
  }

  /** The member the user is in the group, on whichever device. */
  private myMember(groupId: string) {
    return this.members.find((m) => m.groupId === groupId && isHeldBy(m, fixtures.currentUser.id));
  }

  private findSettlement(id: string) {
    const s = this.settlements.find((x) => x.id === id);
    if (!s) throw new SattleError('not_found', 'That payment doesn’t exist.');
    return s;
  }

  /**
   * The mock has no real invoices to hash, so any well-formed proof matches,
   * except 64 zeros, which stands in for a proof of some other payment so
   * that error can be seen.
   */
  private prove(s: Settlement, raw: string) {
    const preimage = raw.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(preimage)) {
      throw new SattleError('invalid_input', 'That isn’t a payment proof. It’s 64 characters of 0–9 and a–f, from your wallet’s payment details.');
    }
    if (!s.destination) throw new SattleError('invalid_input', 'This payment never had an invoice, so there’s nothing to prove.');
    if (/^0{64}$/.test(preimage)) throw new SattleError('invalid_input', 'That proof is for a different payment.');
    if (s.status !== 'confirmed' && s.status !== 'manually_confirmed') {
      this.update(s.id, { status: 'confirmed', preimage, failureReason: undefined });
    }
    return structuredClone(s);
  }

  private update(id: string, patch: Partial<Settlement>) {
    const s = this.findSettlement(id);
    Object.assign(s, patch, { updatedAt: this.now() });
    this.listeners.get(id)?.forEach((cb) => cb(structuredClone(s)));
  }

  // -- reads ----------------------------------------------------------------

  /** The reads below, all at once, in one wait: what GET /sync answers. */
  sync(version?: string, only?: readonly string[]) {
    return this.call((): SyncAnswer => {
      const view: SyncView = {
        user: this.me(),
        groups: this.groups
          .filter((g) => this.myMember(g.id) && (!only || only.includes(g.id)))
          .map((group) => this.snapshotOf(group)),
        joinRequests: this.myJoinRequests(),
        upiProfile: this.upiProfile(),
        defaultGroupId: this.liveDefaultGroup(),
        friends: this.friendPrefs(),
      };
      const now = versionOf(view);
      return now === version ? { version: now, unchanged: true } : { version: now, ...view };
    });
  }

  /** One group, whole, as sync has it. */
  private snapshotOf(group: Group): GroupSnapshot {
    return {
      group,
      members: this.membersOf(group.id),
      expenses: this.expenses.filter((e) => e.groupId === group.id),
      settlements: this.settlements.filter((st) => st.groupId === group.id),
      pendingJoins: this.pendingJoinsOf(group.id),
      log: this.groupLog.filter((l) => l.groupId === group.id),
      changes: this.expenseChanges.filter((c) => c.groupId === group.id).map(({ groupId: _, ...c }) => c),
    };
  }

  async getPaymentMode() {
    return 'simulated' as const;
  }

  getCurrentUser() {
    return this.call(() => this.me());
  }

  setMyName(displayName: string) {
    return this.call(() => {
      if (!displayName.trim()) throw new SattleError('invalid_input', 'Give a name.');
      this.myName = displayName.trim();
      return this.me();
    });
  }

  /** Only the groups the user is in, like the server: leaving one takes it off the list. */
  getGroups() {
    return this.call(() => this.groups.filter((g) => this.myMember(g.id)));
  }

  getGroup(groupId: string) {
    return this.call(() => this.findGroup(groupId));
  }

  createGroup(input: CreateGroupInput, idempotencyKey?: string) {
    return this.call(() => {
      const name = input.name.trim();
      if (!name) throw new SattleError('invalid_input', 'Give the group a name.');
      const currency = input.currency.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) {
        throw new SattleError('invalid_input', 'currency: expected a three-letter currency code like INR');
      }
      const group: Group = {
        id: this.id('g'),
        name,
        currency,
        memberIds: [],
        approveJoins: false,
        createdAt: this.now(),
        simplifyDebts: input.simplifyDebts ?? true,
      };
      const me = this.me();
      const add = (m: Omit<Member, 'id' | 'groupId'>) => {
        const member: Member = { id: this.id('m'), groupId: group.id, ...m };
        this.members.push(member);
        group.memberIds.push(member.id);
      };
      add({ displayName: me.displayName, status: 'joined', claimedByUserId: me.id });
      // Whoever makes a group is the one who can delete it.
      group.createdByMemberId = group.memberIds[0];
      for (const n of input.memberNames) add({ displayName: n.trim(), status: 'ghost' });
      this.groups.unshift(group);
      return group;
    }, idempotencyKey);
  }

  addMember(groupId: string, displayName: string, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(groupId);
      this.checkNotPair(g);
      const name = displayName.trim();
      if (!name) throw new SattleError('invalid_input', 'Give them a name.');
      const member: Member = { id: this.id('m'), groupId, displayName: name, status: 'ghost' };
      this.members.push(member);
      g.memberIds.push(member.id);
      this.noteGroupChange(groupId, { kind: 'member_added', name });
      return member;
    }, idempotencyKey);
  }

  getMembers(groupId: string) {
    return this.call(() => this.membersOf(groupId));
  }

  private membersOf(groupId: string): Member[] {
    const g = this.findGroup(groupId);
    return g.memberIds
      .map((id) => this.members.find((m) => m.id === id)!)
      .map((m): Member => (this.takesUpi(m) ? { ...m, upi: true } : m));
  }

  getExpenses(groupId: string) {
    return this.call(() => this.expenses.filter((e) => e.groupId === groupId));
  }

  getSettlements(groupId: string) {
    return this.call(() => this.settlements.filter((s) => s.groupId === groupId));
  }

  getSettlement(settlementId: string) {
    return this.call(() => this.findSettlement(settlementId));
  }

  /** Looks like the server's, but nothing is signed or published. */
  getLedgerBackup(groupId: string) {
    return this.call((): LedgerBackup => {
      this.findGroup(groupId);
      const entries =
        this.expenses.filter((e) => e.groupId === groupId).length +
        this.settlements.filter((s) => s.groupId === groupId && LEDGER_STATUSES.includes(s.status)).length;
      const relays = ['wss://relay.damus.io', 'wss://nos.lol'];
      return {
        uri: `sattle-ledger://${'d'.repeat(64)}?key=${'e'.repeat(64)}&${relays.map((r) => `relay=${encodeURIComponent(r)}`).join('&')}`,
        npub: 'npub1demo0000000000000000000000000000000000000000000000000000',
        relays,
        entries,
        published: entries,
        // A real entry the live server published, so the demo's relay link opens something.
        ...(entries > 0 && { latest: DEMO_LEDGER_EVENT }),
      };
    });
  }

  getDebts(groupId: string) {
    return this.call(() => this.debtsOf(groupId));
  }

  /** Built the way the server builds it, from the same four lists. */
  getHistory(groupId: string) {
    return this.call(() => {
      this.findGroup(groupId);
      const here = (x: { groupId: string }) => x.groupId === groupId;
      return buildHistory(
        this.expenses.filter(here),
        this.expenseChanges.filter(here),
        this.settlements.filter(here),
        this.groupLog.filter(here)
      );
    });
  }

  // -- writes ---------------------------------------------------------------

  addExpense(input: ExpenseInput, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(input.groupId);
      const bad = [input.paidByMemberId, ...input.parts.map((p) => p.memberId)].find(
        (id) => !g.memberIds.includes(id)
      );
      if (bad) throw new SattleError('invalid_expense', 'Someone in that split isn’t in this group.');
      const foreign = foreignAmountProblem(input.amount, input.original, g.currency);
      if (foreign) throw new SattleError('invalid_expense', foreign);

      const expense: Expense = {
        id: this.id('e'),
        ...input,
        parts: resolveParts(input, g.currency),
        createdAt: this.now(),
        addedByMemberId: this.myMember(g.id)?.id,
      };
      this.expenses.push(expense);
      return expense;
    }, idempotencyKey);
  }

  getConversionRate(from: string, to: string) {
    return this.call((): ConversionRate => {
      const rate = demoConversionRate(from, to, this.opts.rateFiatPerBtc);
      if (rate === null) throw new SattleError('network', `Couldn’t get today’s rate for ${currencyWord(from)}.`);
      return { from, to, rate, provider: 'Demo prices', fetchedAt: this.now() };
    });
  }

  setMemberPayoutAddress(memberId: string, address: string) {
    return this.call(() => {
      const parsed = parseLightningAddress(address);
      if (!parsed.ok) throw new SattleError('invalid_address', parsed.reason);
      const m = this.members.find((x) => x.id === memberId);
      if (!m) throw new SattleError('not_found', 'That member doesn’t exist.');
      if (m.claimedByUserId && !isHeldBy(m, fixtures.currentUser.id)) {
        throw new SattleError('invalid_input', `Only ${m.displayName} can change where they get paid.`);
      }
      m.lightningAddress = parsed.address; // status stays as-is: payable, not joined
      return m;
    });
  }

  /** As the server's checkNoPaymentUnderWay: an invoice out for it could still be paid, and then it's paid twice. */
  private checkNoPaymentUnderWay(groupId: string, pair: { fromMemberId: string; toMemberId: string }) {
    if (this.settlements.some((x) => isInProgress(x) && x.fromMemberId === pair.fromMemberId && x.toMemberId === pair.toMemberId && x.groupId === groupId)) {
      throw new SattleError(
        'conflict',
        'A Lightning payment for this is under way. Wait for it to finish or its invoice to expire, then try again.'
      );
    }
  }

  markSettledManually(input: MarkSettledInput, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(input.groupId);
      const foreign = foreignPaymentProblem(input.amount, input.original, g.currency);
      if (foreign) throw new SattleError('invalid_input', foreign);
      this.checkCaller(input, 'manual');
      this.checkNoPaymentUnderWay(g.id, input);
      const s: Settlement = {
        id: this.id('s'),
        groupId: input.groupId,
        fromMemberId: input.fromMemberId,
        toMemberId: input.toMemberId,
        amount: input.amount,
        currency: g.currency,
        rail: 'manual',
        status: 'manually_confirmed',
        note: input.note,
        original: input.original,
        recordedByMemberId: this.myMember(g.id)?.id,
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      this.settlements.push(s);
      return s;
    }, idempotencyKey);
  }

  createSettlement(input: CreateSettlementInput, idempotencyKey?: string) {
    return this.call(() => {
      if (input.rail === 'manual') {
        throw new SattleError('invalid_expense', 'Use markSettledManually for manual settlements.');
      }
      if (input.rail === 'upi') {
        throw new SattleError('invalid_input', 'Use reportUpiPayment for a UPI payment.');
      }
      const g = this.findGroup(input.groupId);
      this.checkCaller(input, 'payer');
      const to = this.members.find((m) => m.id === input.toMemberId);
      if (!to) throw new SattleError('not_found', 'That member doesn’t exist.');
      if (!canReceive(to)) {
        throw new SattleError('member_cannot_receive', `${to.displayName} has nowhere to receive this yet.`);
      }
      const s: Settlement = {
        id: this.id('s'),
        groupId: input.groupId,
        fromMemberId: input.fromMemberId,
        toMemberId: input.toMemberId,
        amount: input.amount,
        currency: g.currency,
        rail: input.rail,
        status: 'created',
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      this.settlements.push(s);
      // Started here, not after the reply, so it runs even if the reply is lost.
      void this.runLifecycle(s.id);
      return s;
    }, idempotencyKey);
  }

  /** Drives a settlement to a terminal state in the background. */
  private async runLifecycle(id: string) {
    const step = Math.max(300, this.opts.latencyMs);
    await sleep(step);
    const s = this.findSettlement(id);
    const to = this.members.find((m) => m.id === s.toMemberId)!;

    this.update(id, {
      status: 'awaiting_payment',
      quote: buildQuote(s.amount, s.currency, demoRatePerBtc(s.currency, this.opts.rateFiatPerBtc), { kind: 'demo' }),
      destination:
        s.rail === 'lightning_address' && to.lightningAddress
          ? to.lightningAddress
          : `lnbc${Math.round(s.amount / 9)}n1mock${id.replace(/[^a-z0-9]/g, '')}`,
    });

    await sleep(step);
    this.update(id, { status: 'in_flight' });

    await sleep(this.opts.settleDelayMs);
    if (this.opts.alwaysFailSettlement) {
      this.update(id, { status: 'failed', failureReason: 'No route found to the recipient.' });
    } else {
      this.update(id, { status: 'confirmed', preimage: randomHex(64) });
    }
  }

  onSettlementUpdate(settlementId: string, cb: (s: Settlement) => void) {
    let set = this.listeners.get(settlementId);
    if (!set) this.listeners.set(settlementId, (set = new Set()));
    set.add(cb);
    return () => {
      set!.delete(cb);
    };
  }

  // -- pay links ------------------------------------------------------------

  submitProof(settlementId: string, preimage: string, idempotencyKey?: string) {
    return this.call(() => this.prove(this.findSettlement(settlementId), preimage), idempotencyKey);
  }

  /** As the server's POST /settlements/:id/undo: only one settled on someone's word, for whoever canUndo says. */
  undoSettlement(settlementId: string, idempotencyKey?: string) {
    return this.call(() => {
      const s = this.findSettlement(settlementId);
      this.findGroup(s.groupId);
      const already = s.status === 'undone';
      const may = canUndo({ ...s, status: 'manually_confirmed' }, this.membersOf(s.groupId), fixtures.currentUser.id);
      // With more settled along with it, whatever of that stands still goes.
      if (already && !(s.batchId && may)) return s;
      if (!already && s.status !== 'manually_confirmed') {
        throw new SattleError('conflict', 'A payment over Lightning can’t be undone. The money has already moved.');
      }
      if (!may) {
        const name = (id: string) => this.members.find((m) => m.id === id)!.displayName;
        const recorder =
          s.recordedByMemberId && s.recordedByMemberId !== s.fromMemberId && s.recordedByMemberId !== s.toMemberId
            ? `, or ${name(s.recordedByMemberId)} who marked it,`
            : '';
        throw new SattleError('invalid_input', `Only ${name(s.fromMemberId)} or ${name(s.toMemberId)}${recorder} can undo this.`);
      }
      // One of several settled together was one payment, so they all go, but for any that aren't the user's to undo.
      for (const each of s.batchId ? this.settlements.filter((x) => x.batchId === s.batchId) : [s]) {
        if (!canUndo(each, this.membersOf(each.groupId), fixtures.currentUser.id)) continue;
        each.status = 'undone';
        each.undone = { byMemberId: this.myMember(each.groupId)!.id, at: this.now() };
      }
      return s;
    }, idempotencyKey);
  }

  submitGuestProof(token: string, preimage: string, idempotencyKey?: string) {
    return this.call(() => {
      const link = this.findLink(token);
      const sid = this.payLinkSettlements[token];
      if (!sid) throw new SattleError('invalid_input', 'That proof is for a different payment.');
      this.prove(this.findSettlement(sid), preimage);
      return this.guestView(link);
    }, idempotencyKey);
  }

  private findLink(token: string) {
    const link = this.payLinks.find((l) => l.token === token);
    if (!link) throw new SattleError('not_found', 'This link is no longer valid.');
    return link;
  }

  private guestView(link: PayLink): GuestView {
    const member = (id: string) => this.members.find((m) => m.id === id)!;
    const g = this.findGroup(link.groupId);
    const payee = member(link.toMemberId);
    const own = this.latestOfLink(link);
    // As the server: settled some other way since the link, the page shows that.
    const elsewhere = this.linkPaid(link) ? undefined : this.settledElsewhere(link);
    const shown = elsewhere ?? own;
    return {
      payerName: member(link.fromMemberId).displayName,
      payeeName: payee.displayName,
      reason: g.pair ? '' : g.name,
      amount: link.amount,
      currency: g.currency,
      payable: canReceive(payee),
      ...(this.upiOnLink(g.id, payee) ? { upi: true } : {}),
      settlement: elsewhere ? toGuestSettlementFromElsewhere(elsewhere) : shown ? toGuestSettlement(shown) : undefined,
    };
  }

  /** What settled the link's debt without the link (settledOutsideLink). */
  private settledElsewhere(link: PayLink) {
    return settledOutsideLink(
      this.settlements.filter((x) => x.groupId === link.groupId),
      link
    );
  }

  /** Whether what is owed between the link's two people still covers the link. */
  private linkOwed(link: PayLink) {
    const debt = this.debtsOf(link.groupId).find(
      (d) => d.fromMemberId === link.fromMemberId && d.toMemberId === link.toMemberId
    );
    return Boolean(debt && debt.amount >= link.amount);
  }

  /**
   * The payment the link started last, unless it was undone: then the link is
   * as it was before it, and can be paid again. As the server's latestOf.
   */
  private latestOfLink(link: PayLink) {
    const sid = this.payLinkSettlements[link.token];
    const latest = sid ? this.findSettlement(sid) : undefined;
    return latest?.status === 'undone' ? undefined : latest;
  }

  /** Whether the link has been paid, over Lightning or by a UPI payment said on it. A link pays once. */
  private linkPaid(link: PayLink) {
    const sid = this.payLinkSettlements[link.token];
    return Boolean(sid) && LEDGER_STATUSES.includes(this.findSettlement(sid).status);
  }

  openPayLink(token: string, rail?: 'lightning') {
    return this.call(() => {
      const link = this.findLink(token);
      const sid = this.payLinkSettlements[token];
      const current = sid ? this.findSettlement(sid) : undefined;
      if (current && (isInProgress(current) || this.linkPaid(link))) return this.guestView(link);

      const g = this.findGroup(link.groupId);
      if (this.settledElsewhere(link)) return this.guestView(link);
      if (!this.linkOwed(link)) throw new SattleError('link_expired', 'This has already been settled.');
      const payee = this.members.find((m) => m.id === link.toMemberId)!;
      const lightning = canReceive(payee);
      const upi = this.upiOnLink(g.id, payee);
      if (!lightning && !upi) {
        throw new SattleError('member_cannot_receive', `${payee.displayName} has nowhere to receive this yet.`);
      }
      // It can be paid by UPI and the payer hasn't chosen Lightning: nothing is minted.
      if (upi && rail !== 'lightning') return this.guestView(link);
      if (!lightning) {
        throw new SattleError('member_cannot_receive', `${payee.displayName} can’t be paid over Lightning yet. Pay by UPI.`);
      }

      const s: Settlement = {
        id: this.id('s'),
        groupId: g.id,
        fromMemberId: link.fromMemberId,
        toMemberId: link.toMemberId,
        amount: link.amount,
        currency: g.currency,
        rail: 'invoice',
        status: 'created',
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      this.settlements.push(s);
      this.payLinkSettlements[token] = s.id;
      void this.runLifecycle(s.id);
      return this.guestView(link);
    });
  }

  getGuestView(token: string) {
    return this.call(() => this.guestView(this.findLink(token)));
  }

  onGuestViewUpdate(token: string, cb: (v: GuestView) => void) {
    const sid = this.payLinkSettlements[token];
    if (!sid) return () => {};
    return this.onSettlementUpdate(sid, () => cb(structuredClone(this.guestView(this.findLink(token)))));
  }

  /** The link, for paying it by UPI. Same rules as the server's /s/:token/upi. */
  private payLinkForUpi(token: string) {
    const link = this.findLink(token);
    if (this.linkPaid(link) || this.settledElsewhere(link) || !this.linkOwed(link)) {
      throw new SattleError('link_expired', 'This has already been settled.');
    }
    const payee = this.members.find((m) => m.id === link.toMemberId)!;
    if (!this.upiOnLink(link.groupId, payee)) {
      throw new SattleError('member_cannot_receive', `${payee.displayName} can’t be paid by UPI from here.`);
    }
    return { link, payee };
  }

  getPayLinkUpi(token: string) {
    return this.call((): UpiPayee => {
      const { payee } = this.payLinkForUpi(token);
      return { upiId: this.upiIdOf(payee)!, name: payee.displayName };
    });
  }

  /** As the server's /s/:token/paid-by-upi: settled at once, tied to the link. */
  payLinkPaidByUpi(token: string, idempotencyKey?: string) {
    return this.call(() => {
      const { link } = this.payLinkForUpi(token);
      const g = this.findGroup(link.groupId);
      if (this.settlements.some((x) => x.groupId === link.groupId && x.fromMemberId === link.fromMemberId && x.toMemberId === link.toMemberId && isInProgress(x))) {
        throw new SattleError('conflict', 'A payment for this is already in progress. Wait for it to finish.');
      }
      const s: Settlement = {
        id: this.id('s'),
        groupId: g.id,
        fromMemberId: link.fromMemberId,
        toMemberId: link.toMemberId,
        amount: link.amount,
        currency: g.currency,
        rail: 'upi',
        status: 'manually_confirmed',
        note: 'Paid by UPI',
        viaLink: true,
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      this.settlements.push(s);
      this.payLinkSettlements[token] = s.id;
      return this.guestView(link);
    }, idempotencyKey);
  }

  // -- joining -------------------------------------------------------------
  // With the group's link: the same token as the group page.

  /** Stands in for the server's hash: opaque to the page, and tied to this link and this member. */
  private memberRef(token: string, memberId: string) {
    let h = 0;
    for (const ch of `${token}:${memberId}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `m${h.toString(36)}`;
  }

  getJoinView(token: string) {
    return this.call((): JoinView => {
      const link = this.findGroupLink(token);
      const g = this.findGroup(link.groupId);
      return {
        groupName: g.name,
        currency: g.currency,
        approveJoins: g.approveJoins,
        members: this.members
          .filter((m) => m.groupId === link.groupId)
          .map((m) => ({
            ref: this.memberRef(token, m.id),
            name: m.displayName,
            ...(m.claimedByUserId ? { joined: true as const } : {}),
          })),
        ...(g.pair ? { pair: true as const } : {}),
      };
    });
  }

  getJoinedGroup(token: string) {
    return this.call((): Group | null => {
      const link = this.findGroupLink(token);
      return this.myMember(link.groupId) ? this.findGroup(link.groupId) : null;
    });
  }

  /**
   * The mock has one user, who is already in every group unless they left
   * one, so this mostly ends in "already in this group". Same checks as the
   * server, in the same order.
   */
  join(token: string, as: JoinAs, idempotencyKey?: string) {
    return this.call((): Member => {
      if ('displayName' in as && (!as.displayName.trim() || as.displayName.trim().length > 40)) {
        throw new SattleError('invalid_input', 'Give a name of up to 40 characters.');
      }
      const link = this.findGroupLink(token);
      const me = fixtures.currentUser;
      const g = this.findGroup(link.groupId);
      const members = this.members.filter((m) => m.groupId === g.id);
      if (members.some((m) => isHeldBy(m, me.id))) {
        throw new SattleError('conflict', g.pair ? 'You’ve already joined.' : 'You’re already in this group.');
      }
      if (g.approveJoins) throw new SattleError('conflict', `Someone in ${g.name} has to let you in. Ask to join instead.`);
      let member: Member;
      let arriving = true;
      if ('displayName' in as) {
        const displayName = as.displayName.trim();
        this.checkCanBeNew(g, members);
        const waiting = members.find((m) => !m.claimedByUserId && sameName(m.displayName, displayName));
        if (waiting) {
          throw new SattleError('conflict', `${waiting.displayName} is already in this group. Pick that name to join as them.`);
        }
        this.checkNameIsFree(members, displayName);
        member = { id: this.id('m'), groupId: g.id, displayName, status: 'joined', claimedByUserId: me.id };
        this.members.push(member);
        g.memberIds.push(member.id);
      } else {
        const picked = members.find((m) => this.memberRef(token, m.id) === as.ref);
        if (!picked) throw new SattleError('not_found', 'That person is no longer in this group.');
        arriving = !picked.claimedByUserId;
        member = this.admit(picked, me.id);
      }
      // Their own request for this group is done with.
      this.joinRequests = this.joinRequests.filter((x) => !(x.groupId === g.id && x.userId === me.id));
      // As the server: someone already in, on another device, isn't someone joining.
      if (arriving) this.noteGroupChange(g.id, { kind: 'joined', name: member.displayName }, member.id);
      this.comeBackAs(member);
      return member;
    }, idempotencyKey);
  }

  /** As the server's whoIs: what's between two people has nobody new in it. */
  private checkCanBeNew(g: Group, members: Member[]) {
    if (g.pair) {
      throw new SattleError('conflict', `This is just between ${members.map((m) => m.displayName).join(' and ')}. Pick which of them you are.`);
    }
  }

  /** As the server's: a new member under a name someone has joined as could be them again, or somebody else. */
  private checkNameIsFree(members: Member[], displayName: string) {
    const taken = members.find((m) => m.claimedByUserId && sameName(m.displayName, displayName));
    if (taken) {
      throw new SattleError(
        'conflict',
        `${taken.displayName} has already joined. If that’s you, pick ${taken.displayName} on the list. Otherwise give a name that tells you apart.`
      );
    }
  }

  /**
   * As the server: makes `userId` the member they picked, a ghost, or someone
   * who has joined, as another device of theirs.
   */
  private admit(member: Member, userId: string) {
    if (member.claimedByUserId) {
      member.alsoHeldBy = [...(member.alsoHeldBy ?? []), userId];
      return member;
    }
    member.claimedByUserId = userId;
    member.status = 'joined';
    delete member.lightningAddress; // as the API: a groupmate typed it, not them
    return member;
  }

  /** Asking works whatever the group chose. */
  askToJoin(token: string, as: JoinAs, idempotencyKey?: string) {
    return this.call((): JoinRequest => {
      // The server checks the body before it looks at the link: a name is 1 to 40 characters.
      if ('displayName' in as && (!as.displayName.trim() || as.displayName.trim().length > 40)) {
        throw new SattleError('invalid_input', 'Give a name of up to 40 characters.');
      }
      const link = this.findGroupLink(token);
      const me = fixtures.currentUser;
      const g = this.findGroup(link.groupId);
      const members = this.members.filter((m) => m.groupId === g.id);
      if (members.some((m) => isHeldBy(m, me.id))) {
        throw new SattleError('conflict', 'You’re already in this group.');
      }
      let memberId: string | undefined;
      let displayName: string;
      if ('displayName' in as) {
        displayName = as.displayName.trim();
        this.checkCanBeNew(g, members);
        const waiting = members.find((m) => !m.claimedByUserId && sameName(m.displayName, displayName));
        if (waiting) {
          throw new SattleError('conflict', `${waiting.displayName} is already in this group. Pick that name to join as them.`);
        }
      } else {
        const member = members.find((m) => this.memberRef(token, m.id) === as.ref);
        if (!member) throw new SattleError('not_found', 'That person is no longer in this group.');
        memberId = member.id;
        displayName = member.displayName;
      }
      const req = {
        id: this.id('jr'),
        groupId: g.id,
        userId: me.id,
        memberId,
        displayName,
        code: String(Math.floor(Math.random() * 10_000)).padStart(4, '0'),
        status: 'pending' as const,
        createdAt: this.now(),
      };
      this.joinRequests = [...this.joinRequests.filter((x) => !(x.groupId === g.id && x.userId === me.id)), req];
      return this.asSeenByAsker(req);
    }, idempotencyKey);
  }

  private asSeenByAsker(req: MockClient['joinRequests'][number]): JoinRequest {
    return {
      id: req.id,
      groupName: this.findGroup(req.groupId).name,
      name: req.displayName,
      code: req.code,
      status: req.status,
      createdAt: req.createdAt,
    };
  }

  /** Same rule as the server: someone in the request's group, or not_found. */
  private findJoinRequest(id: string) {
    const req = this.joinRequests.find((x) => x.id === id);
    if (!req || !this.myMember(req.groupId)) throw new SattleError('not_found', 'Nobody is waiting to join with that request.');
    return req;
  }

  getMyJoinRequests() {
    return this.call(() => this.myJoinRequests());
  }

  private myJoinRequests(): JoinRequest[] {
    return this.joinRequests.filter((x) => x.userId === fixtures.currentUser.id).map((x) => this.asSeenByAsker(x));
  }

  withdrawJoinRequest(requestId: string, idempotencyKey?: string) {
    return this.call(() => {
      const req = this.joinRequests.find((x) => x.id === requestId && x.userId === fixtures.currentUser.id);
      if (!req) throw new SattleError('not_found', 'That request isn’t there any more.');
      this.joinRequests = this.joinRequests.filter((x) => x !== req);
    }, idempotencyKey);
  }

  getPendingJoins(groupId: string) {
    return this.call(() => this.pendingJoinsOf(groupId));
  }

  private pendingJoinsOf(groupId: string): PendingJoin[] {
    this.findGroup(groupId);
    const me = fixtures.currentUser.id;
    return this.joinRequests
      .filter((x) => x.groupId === groupId && x.status === 'pending')
      .map((x) => {
        const member = x.memberId ? this.members.find((m) => m.id === x.memberId) : undefined;
        return {
          id: x.id,
          name: x.displayName,
          existing: Boolean(x.memberId),
          ...(member?.claimedByUserId ? { joined: isHeldBy(member, me) ? ('you' as const) : ('someone' as const) } : {}),
          code: x.code,
          createdAt: x.createdAt,
        };
      });
  }

  approveJoin(requestId: string, idempotencyKey?: string) {
    return this.call((): Member => {
      const req = this.findJoinRequest(requestId);
      if (req.status !== 'pending') throw new SattleError('conflict', `${req.displayName} was already turned down.`);
      const g = this.findGroup(req.groupId);
      if (this.members.some((m) => m.groupId === g.id && isHeldBy(m, req.userId))) {
        throw new SattleError('conflict', `${req.displayName} is already in this group.`);
      }
      this.joinRequests = this.joinRequests.filter((x) => x !== req);
      let admitted: Member;
      if (!req.memberId) {
        admitted = { id: this.id('m'), groupId: g.id, displayName: req.displayName, status: 'joined', claimedByUserId: req.userId };
        this.members.push(admitted);
        g.memberIds.push(admitted.id);
      } else {
        admitted = this.admit(this.members.find((m) => m.id === req.memberId)!, req.userId);
      }
      this.noteGroupChange(g.id, { kind: 'let_in', name: admitted.displayName });
      return admitted;
    }, idempotencyKey);
  }

  declineJoin(requestId: string, idempotencyKey?: string) {
    return this.call(() => {
      this.findJoinRequest(requestId).status = 'declined';
    }, idempotencyKey);
  }

  // -- friends --------------------------------------------------------------
  // The same rules as the server's routes/friends.ts, and PUT /groups/:id/me
  // in its joining.ts. Everything is checked before anything changes: there's
  // nothing here to take half of it back with.

  /** What's between two friends is theirs: nobody is added to it, or taken out. */
  private checkNotPair(g: Group) {
    if (g.pair) throw new SattleError('invalid_input', 'This is just between the two of you. Make a group to add someone.');
  }

  /** Every group the user is in, with everyone in it. */
  private myGroups() {
    return this.groups.filter((g) => this.myMember(g.id)).map((group) => ({ group, members: this.membersOf(group.id) }));
  }

  /** Everyone in them put together into people, as the app does it. */
  private friends() {
    const { people, kept } = this.friendPrefs();
    return matchFriends(this.myGroups(), fixtures.currentUser.id, people, kept);
  }

  private friendPrefs(): FriendPrefs {
    const mine = this.myGroups();
    const others = new Set(mine.flatMap(({ members }) => members.filter((m) => !isHeldBy(m, fixtures.currentUser.id)).map((m) => m.id)));
    const seen = (lists: string[][]) => lists.map((ids) => ids.filter((id) => others.has(id))).filter((ids) => ids.length > 0);
    return {
      people: seen(this.people),
      kept: seen(this.kept),
      hidden: this.hiddenPairs.filter((id) => mine.some(({ group }) => group.id === id)),
    };
  }

  /**
   * These members are one person. Each comes out of whoever it was before,
   * and brings along who that was in groups the user has left. `kept`: the
   * user hasn't said so (FriendPrefs.kept).
   */
  private putFriend(ids: string[], kept = false) {
    const prefs = this.friendPrefs();
    const seen = [...prefs.people, ...prefs.kept].flat();
    const was = [...this.people, ...this.kept].filter((list) => list.some((id) => ids.includes(id))).flat();
    const now = [...ids, ...was.filter((id) => !seen.includes(id) && !ids.includes(id))];
    this.forgetFriends(now);
    (kept ? this.kept : this.people).push(now);
  }

  /** Nothing is down any more about who these members are. */
  private forgetFriends(gone: readonly string[]) {
    const without = (lists: string[][]) => lists.map((ids) => ids.filter((id) => !gone.includes(id))).filter((ids) => ids.length > 0);
    this.people = without(this.people);
    this.kept = without(this.kept);
  }

  setFriends(people: string[][], idempotencyKey?: string) {
    return this.call((): FriendPrefs => {
      const listed = new Set<string>();
      for (const ids of people) {
        const groups = new Set<string>();
        for (const id of ids) {
          const member = this.members.find((m) => m.id === id);
          const me = member && this.myMember(member.groupId);
          if (!member || !me || me.id === member.id) throw notAFriend();
          if (listed.has(id)) throw new SattleError('invalid_input', `${member.displayName} is listed twice.`);
          if (groups.has(member.groupId)) throw new SattleError('conflict', 'Two people in one group can’t be the same person.');
          listed.add(id);
          groups.add(member.groupId);
        }
      }
      for (const ids of people) this.putFriend(ids);
      return this.friendPrefs();
    }, idempotencyKey);
  }

  openPair(input: OpenPairInput, idempotencyKey?: string) {
    return this.call((): OpenedPair => {
      const currency = input.currency.trim().toUpperCase();
      const pair = 'name' in input ? this.pairNamed(currency, input.name.trim(), input.someoneElse) : this.pairWith(currency, input.memberId);
      return { pair: this.snapshotOf(pair), friends: this.friendPrefs() };
    }, idempotencyKey);
  }

  private pairNamed(currency: string, name: string, someoneElse = false): Group {
    const alike = someoneElse ? this.friends().filter((members) => sameName(friendName(members), name)) : [];
    const pair = this.makePair(currency, name);
    // With two of that name already, whether those are one person is still to be said.
    if (alike.length === 1) this.putFriend(alike[0]!.map((m) => m.id));
    if (alike.length > 0) this.putFriend([pair.memberIds[1]!]);
    return pair;
  }

  private pairWith(currency: string, memberId: string): Group {
    const friend = this.friends().find((members) => members.some((m) => m.id === memberId));
    if (!friend) throw notAFriend();
    const { displayName: name } = friend.find((m) => m.id === memberId)!;
    // Nobody here but the user is ever on a second device.
    const { there, from } = pairFor(friend, name, currency, (id) => this.findGroup(id), (m) => m.claimedByUserId);
    // They've joined since some of it was made, so they're let into it.
    for (const m of friend) {
      if (this.findGroup(m.groupId).pair && (m === there || !this.hiddenPairs.includes(m.groupId))) this.letIn(m, friend, from);
    }
    if (!there) return this.makePair(currency, { from, friend });
    this.hiddenPairs = this.hiddenPairs.filter((id) => id !== there.groupId);
    return this.findGroup(there.groupId);
  }

  private letIn(m: Member, friend: readonly Member[], from: Member) {
    const who = friend.find((x) => x.id === this.madeFrom[m.id] && x.claimedByUserId) ?? from;
    if (m.claimedByUserId || !who.claimedByUserId) return;
    const { displayName, claimedByUserId } = who;
    const theirs = this.members.find((x) => x.id === m.id)!;
    Object.assign(theirs, { status: 'joined', claimedByUserId, displayName });
    delete theirs.lightningAddress; // as admit: the user typed it, not them
    this.madeFrom[m.id] = this.madeFromIn(who) ?? who.id;
    const group = this.findGroup(m.groupId);
    const [maker, other] = group.memberIds.map((id) => this.members.find((x) => x.id === id)!);
    group.name = pairName(maker.displayName, other.displayName);
  }

  /** As the server's: a pair made from another one is made from whoever that was. */
  private madeFromIn = (m: Member) => (this.findGroup(m.groupId).pair ? this.madeFrom[m.id] : m.id);

  /** A new group of two, with a name alone, or a friend: `from` is who they are in a group the user is in too. */
  private makePair(currency: string, who: string | { from: Member; friend: readonly Member[] }): Group {
    const me = fixtures.currentUser.id;
    const from = typeof who === 'string' ? undefined : who.from;
    const theirs = typeof who === 'string' ? who : who.from.displayName;
    const mine = from && this.myMember(from.groupId);
    const myName = mine?.displayName ?? this.myName;
    const [my, their] = [this.id('m'), this.id('m')];
    const group: Group = {
      id: this.id('g'),
      name: pairName(myName, theirs),
      currency,
      memberIds: [my, their],
      approveJoins: false,
      createdAt: this.now(),
      simplifyDebts: false,
      createdByMemberId: my,
      pair: true,
    };
    const account = from?.claimedByUserId;
    this.groups.unshift(group);
    this.members.push(
      { id: my, groupId: group.id, displayName: myName, status: this.wallet.connected ? 'nwc_linked' : 'joined', claimedByUserId: me },
      {
        id: their,
        groupId: group.id,
        displayName: theirs,
        status: account ? 'joined' : 'ghost',
        ...(account ? { claimedByUserId: account } : from?.lightningAddress ? { lightningAddress: from.lightningAddress } : {}),
      }
    );
    if (typeof who !== 'string' && from && mine) {
      const was = this.madeFromIn(mine);
      if (was) this.madeFrom[my] = was;
      this.madeFrom[their] = this.madeFromIn(from) ?? from.id;
      const { people, kept } = this.friendPrefs();
      const about = (ids: string[]) => who.friend.some((m) => ids.includes(m.id));
      const said = people.find(about);
      const down = said ?? kept.find(about);
      if (down || !account) this.putFriend([...(down ?? [from.id]), their], !said);
    }
    return group;
  }

  hidePair(groupId: string, hidden: boolean, idempotencyKey?: string) {
    return this.call((): FriendPrefs => {
      const g = this.findGroup(groupId);
      if (!g.pair) throw new SattleError('invalid_input', 'Only what’s between you and one friend can be hidden.');
      this.hiddenPairs = [...this.hiddenPairs.filter((id) => id !== g.id), ...(hidden ? [g.id] : [])];
      return this.friendPrefs();
    }, idempotencyKey);
  }

  settleTogether(input: SettleTogetherInput, idempotencyKey?: string) {
    return this.call((): Settlement[] => {
      const upi = input.upi && this.readReceipt(input.upi);
      const oneFriend = () => new SattleError('invalid_input', 'These have to be between you and one other person.');
      const changed = () => new SattleError('conflict', 'What you owe each other has changed. Close this and try again.');
      // As the server: the money has gone, so what's owed by now is no reason to refuse it.
      const paid = upi && input.seen;
      const there = (d: DebtToSettle) =>
        Boolean(this.myMember(d.groupId)) &&
        [d.fromMemberId, d.toMemberId].every((id) => this.members.some((m) => m.id === id && m.groupId === d.groupId));
      const still = paid ? input.debts.filter(there) : input.debts;
      if (still.length === 0) throw new SattleError('conflict', 'You’re not in a group with them any more, so there’s nowhere to keep this.');
      const all = still.map((debt) => {
        const me = this.myMember(debt.groupId);
        if (!me && input.debts.length > 1) throw changed();
        const g = this.findGroup(debt.groupId);
        if (!me) throw new SattleError('not_found', 'That group doesn’t exist.');
        const paying = debt.fromMemberId === me.id;
        if (!paying && debt.toMemberId !== me.id) throw oneFriend();
        return { debt, g, me, paying, other: paying ? debt.toMemberId : debt.fromMemberId };
      });
      if (new Set(all.map((x) => x.g.id)).size < all.length) {
        throw new SattleError('invalid_input', 'Two people owe each other one amount in a group, not two.');
      }
      if (new Set(all.map((x) => x.g.currency)).size > 1) throw new SattleError('invalid_input', 'Settle one currency at a time.');
      if (!this.friends().some((members) => all.every((x) => members.some((m) => m.id === x.other)))) throw oneFriend();
      for (const { debt, g } of all) {
        const owed = this.debtsOf(g.id).find((d) => d.fromMemberId === debt.fromMemberId && d.toMemberId === debt.toMemberId);
        if (!paid) {
          if (all.length > 1 && !(owed && debt.amount <= owed.amount)) throw changed();
          if (!owed) throw new SattleError('conflict', 'Nothing is owed here any more.');
          if (debt.amount > owed.amount) throw new SattleError('conflict', 'That’s more than is owed. Refresh and try again.');
        }
        this.checkNoPaymentUnderWay(g.id, debt);
      }
      if (upi) {
        this.checkRupees(all[0].g.id);
        if (all.length === input.debts.length && all.reduce((sum, x) => sum + (x.paying ? x.debt.amount : -x.debt.amount), 0) <= 0) {
          throw new SattleError('invalid_input', 'You don’t owe them anything overall, so there’s nothing to pay.');
        }
        const payees = all.filter((x) => x.paying).map((x) => this.members.find((m) => m.id === x.other)!);
        if (payees.length > 0 && !payees.some((m) => this.takesUpi(m))) {
          throw new SattleError('member_cannot_receive', `${payees[0].displayName} hasn’t added a UPI ID.`);
        }
      }
      const batchId = this.id('b');
      const parts = all.map((x) => ({
        ...x,
        ...(paid ? leftToRecord(this.settlements.filter((s) => s.groupId === x.g.id), x.debt, paid) : { amount: x.debt.amount, already: [] }),
      }));
      const made = parts.filter((x) => x.amount > 0).length;
      return parts.map(({ debt, g, me, paying, amount, already }) => {
        if (amount === 0) return already.at(-1)!;
        const byUpi = Boolean(upi) && paying;
        const s: Settlement = {
          id: this.id('s'),
          groupId: g.id,
          fromMemberId: debt.fromMemberId,
          toMemberId: debt.toMemberId,
          amount,
          currency: g.currency,
          rail: byUpi ? 'upi' : 'manual',
          status: 'manually_confirmed',
          note: byUpi ? 'Paid by UPI' : 'Settled outside the app',
          recordedByMemberId: me.id,
          ...(byUpi ? { upi } : {}),
          ...(made > 1 ? { batchId, batchOf: made } : {}),
          createdAt: this.now(),
          updatedAt: this.now(),
        };
        this.settlements.push(s);
        return s;
      });
    }, idempotencyKey);
  }

  beSomeoneElse(groupId: string, who: WhoIAm, idempotencyKey?: string) {
    return this.call((): Member => {
      const g = this.findGroup(groupId);
      const me = fixtures.currentUser.id;
      const was = this.myMember(g.id);
      if (!was) throw new SattleError('not_found', 'That group doesn’t exist.');
      const members = this.members.filter((m) => m.groupId === g.id);
      let now: Member | undefined;
      if ('memberId' in who) {
        now = members.find((m) => m.id === who.memberId);
        if (!now) throw new SattleError('not_found', 'That person is no longer in this group.');
        if (now === was) return was;
        if (now.claimedByUserId && accountsOf(was).length === 1) this.checkNotPair(g);
      } else {
        this.checkNotPair(g);
        if (sameName(was.displayName, who.displayName)) {
          throw new SattleError('conflict', `You’re ${was.displayName} now. Give a name that tells the two of you apart.`);
        }
        const listed = members.find((m) => !m.claimedByUserId && sameName(m.displayName, who.displayName));
        if (listed) throw new SattleError('conflict', `${listed.displayName} is already in this group. Pick that name instead.`);
        this.checkNameIsFree(members, who.displayName);
      }
      if (g.createdByMemberId === was.id && was.claimedByUserId === me) {
        throw new SattleError('invalid_input', `You made this, as ${was.displayName}, so that’s who you are in it.`);
      }
      if (this.settlements.some((s) => s.groupId === g.id && isInProgress(s) && (s.fromMemberId === was.id || s.toMemberId === was.id))) {
        throw new SattleError('conflict', `A payment ${was.displayName} is part of is still in progress. Wait for it to finish.`);
      }

      this.removeAccount(was);
      if (now) this.admit(now, me);
      else {
        now = { id: this.id('m'), groupId: g.id, displayName: (who as { displayName: string }).displayName.trim(), status: 'joined', claimedByUserId: me };
        this.members.push(now);
        g.memberIds.push(now.id);
      }
      this.moveOutOfPairs(was, now);
      if (!was.claimedByUserId) this.noteGroupChange(g.id, { kind: 'left', name: was.displayName }, was.id);
      else {
        // What the user set as them goes too. A UPI ID that was turned off on the link stays off.
        delete was.lightningAddress;
        if (this.upiOnLinkChoices[was.id]) delete this.upiOnLinkChoices[was.id];
      }
      this.noteGroupChange(g.id, { kind: 'joined', name: now.displayName }, now.id);
      return now;
    }, idempotencyKey);
  }

  /** As the server's: what the user made as another of this group's people, before leaving it, was made under the wrong name. */
  private comeBackAs(now: Member) {
    for (const was of this.members.filter((m) => m.groupId === now.groupId && m !== now)) {
      const madeAsThem = this.members.some((m) => this.madeFrom[m.id] === was.id && isHeldBy(m, fixtures.currentUser.id));
      if (madeAsThem) this.moveOutOfPairs(was, now);
    }
  }

  /**
   * As the server's: what the user shares with a friend stays theirs, under
   * the right name. The server also takes them out of what somebody else
   * made to share with `was`; nobody else makes anything in here.
   */
  private moveOutOfPairs(was: Member, now: Member) {
    for (const g of this.groups.filter((x) => x.pair)) {
      const mine = this.myMember(g.id);
      if (!mine) continue;
      const from = this.madeFrom[mine.id];
      if (from ? from !== was.id : !sameName(mine.displayName, was.displayName)) continue;
      const other = this.members.find((m) => m.groupId === g.id && m !== mine);
      mine.displayName = now.displayName;
      if (other) g.name = pairName(now.displayName, other.displayName);
      if (from) this.madeFrom[mine.id] = now.id;
    }
  }

  // -- group links ----------------------------------------------------------

  private findGroupLink(token: string) {
    const link = this.groupLinks.find((l) => l.token === token);
    if (!link) throw new SattleError('not_found', 'This link is no longer valid.');
    return link;
  }

  private debtsOf(groupId: string) {
    const g = this.findGroup(groupId);
    const mine = (x: { groupId: string }) => x.groupId === groupId;
    return groupDebts(g, this.expenses.filter(mine), this.settlements.filter(mine));
  }

  /** Stands in for the server's hash: opaque to the page, and tied to this link and this pair. */
  private debtRef(token: string, d: { fromMemberId: string; toMemberId: string }) {
    let h = 0;
    for (const ch of `${token}:${d.fromMemberId}:${d.toMemberId}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `d${h.toString(36)}`;
  }

  getGroupLink(groupId: string) {
    return this.call(() => {
      this.findGroup(groupId);
      return this.groupLinks.find((l) => l.groupId === groupId) ?? null;
    });
  }

  createGroupLink(groupId: string, idempotencyKey?: string) {
    return this.call(() => {
      this.findGroup(groupId);
      const had = this.groupLinks.some((l) => l.groupId === groupId);
      const link: GroupLink = { token: Math.random().toString(36).slice(2, 12), groupId, createdAt: this.now() };
      // One at a time: the new one takes the old one's place.
      this.groupLinks = [...this.groupLinks.filter((l) => l.groupId !== groupId), link];
      this.noteGroupChange(groupId, { kind: had ? 'link_replaced' : 'link_made' });
      return link;
    }, idempotencyKey);
  }

  removeGroupLink(groupId: string, idempotencyKey?: string) {
    return this.call(() => {
      this.findGroup(groupId);
      if (!this.groupLinks.some((l) => l.groupId === groupId)) return;
      this.groupLinks = this.groupLinks.filter((l) => l.groupId !== groupId);
      this.noteGroupChange(groupId, { kind: 'link_off' });
    }, idempotencyKey);
  }

  getGroupGuestView(token: string) {
    return this.call((): GroupGuestView => {
      const link = this.findGroupLink(token);
      const g = this.findGroup(link.groupId);
      const member = (id: string) => this.members.find((m) => m.id === id)!;
      return {
        groupName: g.name,
        currency: g.currency,
        approveJoins: g.approveJoins,
        expenses: this.expenses
          .filter((e) => e.groupId === g.id)
          .map((e) => ({
            description: e.description,
            amount: e.amount,
            paidBy: member(e.paidByMemberId).displayName,
            shares: e.parts.map((p) => ({ name: member(p.memberId).displayName, amount: p.amount })),
            createdAt: e.createdAt,
          })),
        debts: this.debtsOf(g.id).map((d) => ({
          ref: this.debtRef(token, d),
          from: member(d.fromMemberId).displayName,
          to: member(d.toMemberId).displayName,
          amount: d.amount,
          payable: canReceive(member(d.toMemberId)),
          ...(!this.takesUpiOnLinks(member(d.toMemberId)) ? {} : g.currency === UPI_CURRENCY ? { upi: true } : { upiInRupees: true as const }),
          ...(member(d.toMemberId).claimedByUserId ? { markable: true as const } : {}),
        })),
        ...(g.pair ? { pair: true as const } : {}),
      };
    });
  }

  payFromGroupLink(token: string, ref: string, amount?: number, idempotencyKey?: string) {
    return this.call(() => {
      const link = this.findGroupLink(token);
      const owed = this.debtsOf(link.groupId).find((d) => this.debtRef(token, d) === ref);
      if (!owed) throw new SattleError('link_expired', 'This has already been settled.');
      const debt = partOf(owed, amount);
      const payee = this.members.find((m) => m.id === debt.toMemberId)!;
      if (!canReceive(payee)) {
        throw new SattleError('member_cannot_receive', `${payee.displayName} has nowhere to receive this yet.`);
      }
      // A link that has been paid, or settled some other way, is spent: the same two people can owe the same amount again.
      const spent = (l: PayLink) => this.linkPaid(l) || Boolean(this.settledElsewhere(l));
      const same = (l: PayLink) =>
        l.groupId === debt.groupId && l.fromMemberId === debt.fromMemberId && l.toMemberId === debt.toMemberId && l.amount === debt.amount;
      let payLink = this.payLinks.find((l) => same(l) && !spent(l));
      if (!payLink) {
        payLink = {
          token: Math.random().toString(36).slice(2, 12),
          groupId: debt.groupId,
          fromMemberId: debt.fromMemberId,
          toMemberId: debt.toMemberId,
          amount: debt.amount,
          createdAt: this.now(),
        };
        this.payLinks.push(payLink);
      }
      return { token: payLink.token };
    }, idempotencyKey);
  }

  /** Same rule as the server, for a group's page: they have an ID and haven't turned it off for links. */
  private takesUpiOnLinks(payee: Member) {
    return this.takesUpi(payee) && this.upiOnLinkOf(payee).on;
  }

  /** And for a pay link, which asks for the debt as it stands: only in a rupee group. */
  private upiOnLink(groupId: string, payee: Member) {
    return this.findGroup(groupId).currency === UPI_CURRENCY && this.takesUpiOnLinks(payee);
  }

  /** What applies to this member's group: what they chose for it, or else what they chose for all their groups. */
  private upiOnLinkOf(member: Member): UpiOnGroupLink {
    const choice = this.upiOnLinkChoices[member.id] ?? null;
    return { on: choice ?? this.upiOnLinks[this.upiAccountOf(member) ?? member.claimedByUserId!] ?? true, choice };
  }

  private groupLinkUpiDebt(token: string, ref: string) {
    const link = this.findGroupLink(token);
    const debt = this.debtsOf(link.groupId).find((d) => this.debtRef(token, d) === ref);
    if (!debt) throw new SattleError('link_expired', 'This has already been settled.');
    const payee = this.members.find((m) => m.id === debt.toMemberId)!;
    if (!this.takesUpiOnLinks(payee)) {
      throw new SattleError('member_cannot_receive', `${payee.displayName} can’t be paid by UPI from here.`);
    }
    return { debt, payee };
  }

  getGroupLinkUpi(token: string, ref: string) {
    return this.call((): UpiPayee => {
      const { payee } = this.groupLinkUpiDebt(token, ref);
      return { upiId: this.upiIdOf(payee)!, name: payee.displayName };
    });
  }

  groupLinkPaidByUpi(token: string, ref: string, paid: LinkPayment = {}, idempotencyKey?: string) {
    return this.call(() => {
      const { debt } = this.groupLinkUpiDebt(token, ref);
      if ((paid.original?.currency ?? this.findGroup(debt.groupId).currency) !== UPI_CURRENCY) {
        throw new SattleError('invalid_input', 'UPI moves only rupees. Say how many were paid.');
      }
      this.sayPaidFromGroupLink(debt, paid, false);
    }, idempotencyKey);
  }

  /** Same rule as the server: any debt to someone who has joined, whatever they've set up to get paid. */
  markPaidFromGroupLink(token: string, ref: string, paid: LinkPayment = {}, idempotencyKey?: string) {
    return this.call(() => {
      const link = this.findGroupLink(token);
      const debt = this.debtsOf(link.groupId).find((d) => this.debtRef(token, d) === ref);
      if (!debt) throw new SattleError('link_expired', 'This has already been settled.');
      const payee = this.members.find((m) => m.id === debt.toMemberId)!;
      if (!payee.claimedByUserId) {
        throw new SattleError(
          'conflict',
          `${payee.displayName} hasn’t joined Sattle, so it can’t be marked from here. Settle with them directly.`
        );
      }
      this.sayPaidFromGroupLink(debt, paid, true);
    }, idempotencyKey);
  }

  /** The page's word on a debt, as the server's sayPaid: settled at once, all of it or the part said, marked as said on a link. */
  private sayPaidFromGroupLink(owed: Debt, { amount, original, all }: LinkPayment, anotherWay: boolean) {
    const debt = all && amount !== undefined && amount > owed.amount ? owed : partOf(owed, amount);
    const { currency } = this.findGroup(debt.groupId);
    const foreign = foreignPaymentProblem(amount ?? debt.amount, original, currency);
    if (foreign) throw new SattleError('invalid_input', foreign);
    if (
      this.settlements.some(
        (s) => s.groupId === debt.groupId && s.fromMemberId === debt.fromMemberId && s.toMemberId === debt.toMemberId && isInProgress(s)
      )
    ) {
      throw new SattleError('conflict', 'A payment for this is already in progress. Wait for it to finish.');
    }
    this.settlements.push({
      id: this.id('s'),
      groupId: debt.groupId,
      fromMemberId: debt.fromMemberId,
      toMemberId: debt.toMemberId,
      amount: debt.amount,
      currency,
      rail: anotherWay ? 'manual' : 'upi',
      status: 'manually_confirmed',
      note: anotherWay ? 'Paid another way' : 'Paid by UPI',
      original,
      viaLink: true,
      createdAt: this.now(),
      updatedAt: this.now(),
    });
  }

  // -- changing and removing ------------------------------------------------
  // The same rules as the server's groupRules.ts.

  private findExpense(groupId: string, expenseId: string) {
    const e = this.expenses.find((x) => x.id === expenseId && x.groupId === groupId);
    if (!e) throw new SattleError('not_found', 'That expense doesn’t exist.');
    return e;
  }

  /** Notes a change to the group itself, and who made it: by default the user's member there, as the server does. */
  private noteGroupChange(groupId: string, change: GroupChange, byMemberId = this.myMember(groupId)?.id) {
    this.groupLog.push({ id: this.id('log'), groupId, at: this.now(), byMemberId, change });
  }

  /** Notes an edit or a removal, with how the expense read before and who did it, as the server does. */
  private noteChange(groupId: string, change: Pick<ExpenseChange, 'expenseId' | 'before' | 'after'>) {
    this.expenseChanges.push({
      ...structuredClone(change),
      id: this.id('ch'),
      groupId,
      byMemberId: this.myMember(groupId)?.id,
      at: this.now(),
    });
  }

  private checkExpenseOwner(expense: Expense) {
    const payer = this.members.find((m) => m.id === expense.paidByMemberId);
    const adder = this.members.find((m) => m.id === expense.addedByMemberId);
    if (!canChangeExpense(payer, fixtures.currentUser.id, adder)) {
      throw new SattleError('invalid_input', whoCanChangeExpense(payer, adder));
    }
  }

  /** A payment on its way to the user: they can't leave, disconnect or go until it lands. */
  private checkNothingIncoming(groupId?: string) {
    const mine = new Set(this.members.filter((m) => isHeldBy(m, fixtures.currentUser.id)).map((m) => m.id));
    const open = this.settlements.some(
      (s) => isInProgress(s) && mine.has(s.toMemberId) && (!groupId || s.groupId === groupId)
    );
    if (open) throw new SattleError('conflict', 'A payment to you is still in progress. Wait for it to finish.');
  }

  updateExpense(expenseId: string, input: ExpenseInput, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(input.groupId);
      const bad = [input.paidByMemberId, ...input.parts.map((p) => p.memberId)].find(
        (id) => !g.memberIds.includes(id)
      );
      if (bad) throw new SattleError('invalid_expense', 'Someone in that split isn’t in this group.');
      const foreign = foreignAmountProblem(input.amount, input.original, g.currency);
      if (foreign) throw new SattleError('invalid_expense', foreign);
      const current = this.findExpense(g.id, expenseId);
      this.checkExpenseOwner(current);
      const before = { ...current };
      const next = { ...current, ...input, original: input.original, parts: resolveParts(input, g.currency) };
      // Saved as it already stood: that isn't a change, so nothing is noted.
      if (sameExpense(before, next)) return current;
      this.noteChange(g.id, { expenseId, before, after: next });
      return Object.assign(current, next);
    }, idempotencyKey);
  }

  deleteExpense(groupId: string, expenseId: string, idempotencyKey?: string) {
    return this.call(() => {
      const current = this.findExpense(groupId, expenseId);
      this.checkExpenseOwner(current);
      this.expenses = this.expenses.filter((e) => e !== current);
      this.noteChange(groupId, { expenseId, before: current });
    }, idempotencyKey);
  }

  renameGroup(groupId: string, name: string, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(groupId);
      const next = name.trim();
      if (!next) throw new SattleError('invalid_input', 'Give the group a name.');
      if (next !== g.name) this.noteGroupChange(groupId, { kind: 'renamed', from: g.name, to: next });
      g.name = next;
      return g;
    }, idempotencyKey);
  }

  /** The server's rule (checkDebtsCanChange): not while a payment is under way. */
  setSimplifyDebts(groupId: string, on: boolean, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(groupId);
      if (g.simplifyDebts === on) return g;
      const mine = (x: { groupId: string }) => x.groupId === groupId;
      if (this.settlements.some((s) => mine(s) && isInProgress(s))) {
        throw new SattleError('conflict', 'A payment in this group is still in progress. Wait for it to finish.');
      }
      g.simplifyDebts = on;
      this.noteGroupChange(groupId, { kind: 'simplify_debts', on });
      return g;
    }, idempotencyKey);
  }

  setApproveJoins(groupId: string, on: boolean, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(groupId);
      if (g.approveJoins === on) return g;
      this.checkNotPair(g);
      g.approveJoins = on;
      this.noteGroupChange(groupId, { kind: 'approve_joins', on });
      return g;
    }, idempotencyKey);
  }

  deleteGroup(groupId: string, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(groupId);
      const mine = (x: { groupId: string }) => x.groupId === groupId;
      // As the server: only whoever made the group, or the only account left in one nobody made.
      if (!canDeleteGroup(g, this.members.filter(mine), fixtures.currentUser.id)) {
        const creator = this.members.find((m) => m.id === g.createdByMemberId);
        throw new SattleError(
          'invalid_input',
          creator
            ? `Only ${creator.displayName} can delete this group, because they made it.`
            : 'Whoever made this group has left it, so it can be deleted only by the last person in it.'
        );
      }
      if (this.settlements.some((s) => mine(s) && isInProgress(s))) {
        throw new SattleError('conflict', 'A payment in this group is still in progress. Wait for it to finish.');
      }
      if (this.debtsOf(groupId).length > 0) {
        throw new SattleError('conflict', 'There’s still money owed in this group. Settle up first.');
      }
      this.groups = this.groups.filter((x) => x !== g);
      this.forgetFriends(g.memberIds);
      this.hiddenPairs = this.hiddenPairs.filter((id) => id !== g.id);
      this.members = this.members.filter((x) => !mine(x));
      this.expenses = this.expenses.filter((x) => !mine(x));
      this.expenseChanges = this.expenseChanges.filter((x) => !mine(x));
      this.groupLog = this.groupLog.filter((x) => !mine(x));
      this.settlements = this.settlements.filter((x) => !mine(x));
      this.payLinks = this.payLinks.filter((x) => !mine(x));
      this.groupLinks = this.groupLinks.filter((x) => !mine(x));
      this.joinRequests = this.joinRequests.filter((x) => !mine(x));
    }, idempotencyKey);
  }

  removeMember(groupId: string, memberId: string, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(groupId);
      const member = this.members.find((m) => m.id === memberId && m.groupId === groupId);
      if (!member) throw new SattleError('not_found', 'That member isn’t in this group.');
      this.checkNotPair(g);
      if (member.claimedByUserId) {
        throw new SattleError('invalid_input', `${member.displayName} has joined. Only they can leave.`);
      }
      const named =
        this.expenses.some((e) => e.paidByMemberId === memberId || e.parts.some((p) => p.memberId === memberId)) ||
        [...this.settlements, ...this.payLinks].some((x) => x.fromMemberId === memberId || x.toMemberId === memberId);
      if (named) {
        throw new SattleError('conflict', `${member.displayName} is part of this group’s expenses or payments, so they can’t be removed.`);
      }
      this.members = this.members.filter((m) => m !== member);
      this.forgetFriends([memberId]);
      g.memberIds = g.memberIds.filter((id) => id !== memberId);
      this.noteGroupChange(groupId, { kind: 'member_removed', name: member.displayName });
      for (const x of this.joinRequests) {
        if (x.memberId === memberId) Object.assign(x, { status: 'declined', memberId: undefined });
      }
    }, idempotencyKey);
  }

  leaveGroup(groupId: string, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(groupId);
      const me = this.myMember(g.id);
      if (!me) throw new SattleError('not_found', 'That group doesn’t exist.');
      if (g.pair && accountsOf(me).length === 1) {
        throw new SattleError('invalid_input', 'This is just between the two of you, so it can’t be left. The latest Sattle can hide it.');
      }
      // One account for each device anyone has joined from.
      const accounts = this.members.filter((m) => m.groupId === g.id).reduce((n, m) => n + accountsOf(m).length, 0);
      if (accounts === 1) {
        throw new SattleError('conflict', 'You’re the only one here with an account. Delete the group instead.');
      }
      this.checkNothingIncoming(g.id);
      // As the server: the member stays with their other devices, the oldest first, or is a ghost again.
      const rest = accountsOf(me).filter((a) => a !== fixtures.currentUser.id);
      // Nobody leaves with a debt. One device of several going isn't the person leaving.
      const debts = this.debtsOf(g.id);
      if (rest.length === 0 && !isSettledUp(debts, me.id)) {
        throw new SattleError(
          'conflict',
          debts.some((d) => d.fromMemberId === me.id)
            ? 'You still owe money in this group. Settle up before you leave.'
            : 'You’re still owed money in this group. Settle up before you leave.'
        );
      }
      this.removeAccount(me);
      // Only now are they gone: one device of several leaving isn't the person leaving.
      if (rest.length === 0) this.noteGroupChange(g.id, { kind: 'left', name: me.displayName }, me.id);
    }, idempotencyKey);
  }

  /** Takes the user off a member of theirs: it's their other devices' then, the oldest first, or a ghost again. */
  private removeAccount(me: Member) {
    const rest = accountsOf(me).filter((a) => a !== fixtures.currentUser.id);
    if (rest.length > 0) {
      me.claimedByUserId = rest[0];
      if (rest.length > 1) me.alsoHeldBy = rest.slice(1);
      else delete me.alsoHeldBy;
      // The others are the demo's made-up people, with no wallet of their own here.
      if (me.status === 'nwc_linked') me.status = 'joined';
      return;
    }
    delete me.claimedByUserId;
    me.status = 'ghost';
    // Having made the group isn't handed back with the name: whoever picks it next didn't make it.
    const g = this.findGroup(me.groupId);
    if (g.createdByMemberId === me.id) delete g.createdByMemberId;
    // What they chose about this group's link, and where they were paid, was theirs, so it goes with them.
    delete this.upiOnLinkChoices[me.id];
    delete me.lightningAddress;
  }

  // -- wallet connection ----------------------------------------------------

  connectWallet(nwcUri: string) {
    return this.call(() => {
      if (!nwcUri.trim().startsWith('nostr+walletconnect://')) {
        throw new SattleError('invalid_wallet', 'That isn’t an NWC connection string. It starts with nostr+walletconnect://');
      }
      // Mock only: `mock_methods=a,b` in the string stands in for what the
      // wallet's get_info would grant, so the warnings can be seen.
      const listed = /[?&]mock_methods=([^&]*)/.exec(nwcUri)?.[1];
      const methods = listed
        ? decodeURIComponent(listed).split(',').filter(Boolean)
        : [...NWC_REQUIRED_METHODS, 'get_info'];
      const missing = NWC_REQUIRED_METHODS.filter((m) => !methods.includes(m));
      if (missing.length > 0) {
        throw new SattleError(
          'invalid_wallet',
          `This connection can’t ${missing.join(' or ').replaceAll('_', ' ')}. Make a new one that allows receiving.`
        );
      }
      const needed = new Set<string>([...NWC_REQUIRED_METHODS, 'get_info']);
      this.wallet = {
        connected: true,
        methods,
        excessMethods: methods.filter((m) => !needed.has(m)),
        alias: 'Mock wallet',
        connectedAt: this.now(),
      };
      for (const m of this.members) {
        if (isHeldBy(m, fixtures.currentUser.id)) m.status = 'nwc_linked';
      }
      return this.wallet;
    });
  }

  getWalletConnection() {
    return this.call(() => this.wallet);
  }

  getReceiveAddress() {
    return this.call((): ReceiveAddress => ({ address: this.receiveAddress }));
  }

  /** Mock only: an address at offline.example stands in for one that doesn't answer, so that error can be seen. */
  setReceiveAddress(address: string) {
    return this.call((): ReceiveAddress => {
      const parsed = parseLightningAddress(address);
      if (!parsed.ok) throw new SattleError('invalid_address', parsed.reason);
      if (parsed.address.endsWith('@offline.example')) {
        throw new SattleError('network', 'That address didn’t answer. Check it’s right, or try again in a minute.');
      }
      this.receiveAddress = parsed.address;
      return { address: this.receiveAddress };
    });
  }

  clearReceiveAddress() {
    return this.call((): ReceiveAddress => {
      this.receiveAddress = null;
      return { address: null };
    });
  }

  // -- UPI ------------------------------------------------------------------
  //
  // The same rules as the server's routes/upi.ts.

  /** The account a member is paid through by UPI: the first of theirs with a UPI ID. */
  private upiAccountOf(member: Member) {
    return accountsOf(member).find((a) => this.upiIds[a]);
  }

  /** The UPI ID this member is paid at, if any account of theirs has given one. */
  private upiIdOf(member: Member) {
    const account = this.upiAccountOf(member);
    return account ? this.upiIds[account] : undefined;
  }

  private takesUpi(member: Member) {
    return Boolean(this.upiIdOf(member));
  }

  private checkRupees(groupId: string) {
    if (this.findGroup(groupId).currency !== 'INR') {
      throw new SattleError('invalid_input', 'UPI only works for a group in rupees.');
    }
  }

  private upiProfile(): UpiProfile {
    const me = fixtures.currentUser.id;
    return { upiId: this.upiIds[me] ?? null, onGroupLinks: this.upiOnLinks[me] ?? true };
  }

  getUpiId() {
    return this.call(() => this.upiProfile());
  }

  setUpiId(upiId: string) {
    return this.call((): UpiProfile => {
      const parsed = parseUpiId(upiId);
      if (!parsed.ok) throw new SattleError('invalid_input', parsed.reason);
      this.upiIds[fixtures.currentUser.id] = parsed.upiId;
      return this.upiProfile();
    });
  }

  setUpiOnGroupLinks(on: boolean) {
    return this.call((): UpiProfile => {
      this.upiOnLinks[fixtures.currentUser.id] = on;
      return this.upiProfile();
    });
  }

  getUpiOnGroupLink(groupId: string) {
    return this.call((): UpiOnGroupLink => {
      this.findGroup(groupId);
      const me = this.myMember(groupId);
      if (!me) throw new SattleError('not_found', 'That group doesn’t exist.');
      return this.upiOnLinkOf(me);
    });
  }

  setUpiOnGroupLink(groupId: string, on: boolean | null) {
    return this.call((): UpiOnGroupLink => {
      this.findGroup(groupId);
      const me = this.myMember(groupId);
      if (!me) throw new SattleError('not_found', 'That group doesn’t exist.');
      if (on === null) delete this.upiOnLinkChoices[me.id];
      else this.upiOnLinkChoices[me.id] = on;
      return this.upiOnLinkOf(me);
    });
  }

  /** The default group, if the user is still in it: one left or deleted is none, as on the server. */
  private liveDefaultGroup(): string | null {
    const id = this.defaultGroupId;
    return id && this.groups.some((g) => g.id === id) && this.myMember(id) ? id : null;
  }

  setDefaultGroup(groupId: string | null) {
    return this.call(() => {
      if (groupId !== null && (!this.groups.some((g) => g.id === groupId) || !this.myMember(groupId))) {
        throw new SattleError('not_found', 'That group doesn’t exist.');
      }
      if (groupId !== null && this.findGroup(groupId).pair) {
        throw new SattleError('invalid_input', 'Only a group can be your default, not what’s between you and one friend.');
      }
      this.defaultGroupId = groupId;
      return { groupId };
    });
  }

  clearUpiId() {
    return this.call((): UpiProfile => {
      delete this.upiIds[fixtures.currentUser.id];
      return this.upiProfile();
    });
  }

  getUpiPayee(groupId: string, memberId: string) {
    return this.call((): UpiPayee => {
      const g = this.findGroup(groupId);
      const payee = this.members.find((m) => m.id === memberId && m.groupId === g.id);
      if (!payee) throw new SattleError('not_found', 'That member isn’t in this group.');
      this.checkRupees(groupId);
      const me = this.myMember(groupId);
      if (!this.debtsOf(groupId).some((d) => d.fromMemberId === me?.id && d.toMemberId === payee.id)) {
        throw new SattleError('conflict', `You don’t owe ${payee.displayName} anything right now.`);
      }
      if (!this.takesUpi(payee)) {
        throw new SattleError('member_cannot_receive', `${payee.displayName} hasn’t added a UPI ID.`);
      }
      return { upiId: this.upiIdOf(payee)!, name: payee.displayName };
    });
  }

  /** As the server's /upi-payments: settled on the spot, on the word of the payer's UPI app or of the payer. */
  reportUpiPayment(input: ReportUpiPaymentInput, idempotencyKey?: string) {
    return this.call(() => {
      const g = this.findGroup(input.groupId);
      this.checkCaller(input, 'payer');
      const debt = this.debtsOf(input.groupId).find(
        (d) => d.fromMemberId === input.fromMemberId && d.toMemberId === input.toMemberId
      );
      if (!input.seen) {
        if (!debt) throw new SattleError('conflict', 'Nothing is owed here any more.');
        if (input.amount > debt.amount) throw new SattleError('conflict', 'That’s more than is owed. Refresh and try again.');
      }
      this.checkRupees(input.groupId);
      const payee = this.members.find((m) => m.id === input.toMemberId)!;
      if (!this.takesUpi(payee)) {
        throw new SattleError('member_cannot_receive', `${payee.displayName} hasn’t added a UPI ID.`);
      }
      // Checked before anything moves.
      const upi = this.readReceipt(input);
      const { amount, already } = input.seen ? leftToRecord(this.settlements.filter((s) => s.groupId === g.id), input, input.seen) : { amount: input.amount, already: [] };
      if (amount === 0) return already.at(-1)!;
      const s: Settlement = {
        id: this.id('s'),
        groupId: g.id,
        fromMemberId: input.fromMemberId,
        toMemberId: input.toMemberId,
        amount,
        currency: g.currency,
        rail: 'upi',
        status: 'manually_confirmed',
        note: 'Paid by UPI',
        recordedByMemberId: input.fromMemberId,
        upi,
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      this.settlements.push(s);
      return s;
    }, idempotencyKey);
  }

  /** As the server's readReceipt: what a UPI app reported, or the payer typed in where none did, if they gave one. */
  private readReceipt(input: UpiReceipt): UpiReceipt {
    let reference: string | undefined;
    if (input.reference?.trim()) {
      const parsed = parseUpiReference(input.reference);
      if (!parsed.ok) throw new SattleError('invalid_input', parsed.reason);
      reference = parsed.reference;
    }
    // Only what was given: an id the app left out isn't kept as an empty one.
    const given = (id?: string) => id?.trim() || undefined;
    const [txnId, approvalRef, txnRef] = [given(input.txnId), given(input.approvalRef), given(input.txnRef)];
    // Metadata, as on the server: cut to length, never a reason to refuse.
    const paidWith = given(input.paidWith)?.slice(0, 64);
    return {
      ...(txnId && { txnId }),
      ...(approvalRef && { approvalRef }),
      ...(txnRef && { txnRef }),
      ...((input.byPayer || reference) && { byPayer: true as const }),
      ...(reference && { reference }),
      ...(paidWith && { paidWith }),
    };
  }

  disconnectWallet() {
    return this.call(() => {
      this.checkNothingIncoming();
      this.wallet = { connected: false, methods: [], excessMethods: [] };
      for (const m of this.members) {
        if (isHeldBy(m, fixtures.currentUser.id) && m.status === 'nwc_linked') m.status = 'joined';
      }
      return this.wallet;
    });
  }

  // -- account --------------------------------------------------------------

  /** The mock's one user isn't an account, so there's nothing to sign in to. */
  linkNostr(): Promise<User> {
    return this.call((): User => {
      throw new SattleError('invalid_input', 'The demo has no account to link a Nostr key to.');
    });
  }
  unlinkNostr(): Promise<User> {
    return this.call(() => this.me());
  }

  /** The mock's one user isn't an account: there is no token to replace. */
  replaceSignInKey(idempotencyKey?: string): Promise<string> {
    return this.call((): string => {
      throw new SattleError('invalid_input', 'The demo has no sign-in key. It runs without an account.');
    }, idempotencyKey);
  }

  /** The mock's one user isn't an account: there is no token, and nothing to delete. */
  deleteAccount(): Promise<void> {
    return this.call(() => {
      throw new SattleError('invalid_input', 'The demo has no account to delete. Reload to start it over.');
    });
  }

  /** The demo has no server to send it to, so Account doesn't offer it there. */
  sendFeedback(): Promise<{ id: string }> {
    return this.call(() => {
      throw new SattleError('invalid_input', 'The demo has nobody to send that to.');
    });
  }
  sendScreenshot(): Promise<void> {
    return this.call(() => undefined);
  }
  getFeedback(): Promise<Feedback[]> {
    return this.call(() => []);
  }
  sawReply(): Promise<void> {
    return this.call(() => undefined);
  }
}

export function isTerminal(s: Settlement) {
  return TERMINAL_STATUSES.includes(s.status);
}

/** A name for what the view holds, as the server's version is: the same view, the same name. */
function versionOf(view: SyncView): string {
  const text = JSON.stringify(view);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${text.length.toString(36)}-${h.toString(36)}`;
}

const notAFriend = () => new SattleError('not_found', 'That person isn’t in any of your groups.');

function networkError() {
  return new SattleError('network', 'Couldn’t reach the server. Check your connection and try again.');
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function randomHex(len: number) {
  let out = '';
  for (let i = 0; i < len; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

/** All of a debt, or the part a group page asked for, as the server's partOf. */
function partOf(debt: Debt, amount: number | undefined): Debt {
  if (amount === undefined) return debt;
  if (!Number.isInteger(amount) || amount <= 0) throw new SattleError('invalid_input', 'amount: must be a positive whole number');
  if (amount > debt.amount) throw new SattleError('conflict', 'That’s more than is owed. Refresh and try again.');
  return { ...debt, amount };
}

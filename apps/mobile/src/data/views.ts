/**
 * What the main screens show, worked out from AppData's view. Pure, so it can
 * be tested, and cheap: a group of a few hundred expenses is well under a
 * millisecond. The screens keep the result with useMemo, so it's only worked
 * out again when the view itself changed.
 */

import {
  buildHistory,
  computeBalances,
  describeGroupChange,
  formatAmount,
  groupDebts,
  isHeldBy,
  LEDGER_STATUSES,
  type Debt,
  type Expense,
  type Group,
  type GroupSnapshot,
  type Member,
  type PendingJoin,
  type Settlement,
  type SyncView,
  type UpiProfile,
  type User,
} from '@sattle/core';
import { friendsOf, ordinaryGroups, shownGroups, type Friend } from './friends';

/** One tile on the groups list. */
export interface GroupRow {
  group: Group;
  net: number;
  memberCount: number;
  /** With none, a zero net means nothing has happened yet, not that it's settled. */
  expenseCount: number;
}

/**
 * The groups list: each group, with where the user stands in it. In the
 * server's order. What's between them and one friend (Group.pair) isn't
 * among them: that's under Friends.
 */
export function groupRowsOf(view: SyncView): GroupRow[] {
  return ordinaryGroups(view).map(({ group, members, expenses, settlements }) => {
    const mine = members.find((m) => isHeldBy(m, view.user.id));
    const balances = computeBalances(group.memberIds, expenses, settlements);
    return {
      group,
      net: balances.find((b) => b.memberId === mine?.id)?.net ?? 0,
      memberCount: members.length,
      expenseCount: expenses.length,
    };
  });
}

/**
 * One line of the Activity tab: an expense added, edited or removed, a debt
 * settled or a payment undone, or a change to one of the user's groups.
 */
export interface ActivityItem {
  /** Unique across groups. */
  id: string;
  groupId: string;
  /** Or the friend's name, for one that opens a friend. */
  groupName: string;
  /**
   * The friend it opens, and not a group: it's from what the two of them share
   * outside any (Group.pair), or it settled several groups with them at once.
   */
  friendId?: string;
  currency: string;
  at: string;
  /**
   * `edited` and `removed` are an expense that was changed or taken out after it was added.
   * `undone` is a payment undone after it was settled: a line of its own, as an edit is, while the
   * payment keeps its line, marked `undone`.
   */
  kind: 'expense' | 'edited' | 'removed' | 'payment' | 'undone' | 'change';
  /**
   * On a `payment`: it was undone since, so it no longer counts. The line stays where it was, saying
   * what it said, and the undoing is a line of its own.
   */
  undone?: true;
  /**
   * The expense's description, who paid whom, or what changed and who changed
   * it ("Om turned on Simplify debts"), with "You" for the user.
   */
  title: string;
  /**
   * Who did it, where the title doesn't say: who added, edited or removed an
   * expense (and who paid it, if someone else; what it was, if an edit
   * changed the amount), who marked a debt settled, or that it was said on a
   * shared link, and who undid a payment. Empty for a change, whose title
   * says it all.
   */
  detail: string;
  /** 0 for a change. For an edit, the amount after it; for a removal, the amount that was taken out. */
  amount: number;
  /**
   * What it did for the user, signed as a balance is: more than 0 they're owed
   * it, or it came to them; less than 0 they owe it, or they paid it. 0 for
   * an expense that was only theirs: they paid it and all of it was their
   * part. Null when they weren't in it, and for a change, an edit, a
   * removal, an undoing or a payment since undone: those say what changed,
   * not where anyone stands.
   */
  mine: number | null;
}

/**
 * Every group's expenses, their edits and removals, settled debts, payments
 * undone, and changes to the group itself (its log), newest first, as one
 * list, each saying who did it. Read from what the app already has from sync,
 * so it needs nothing of its own from the server. It is each group's History
 * run together, so an expense that was edited shows as it was added, and the
 * edit as a line of its own; a payment that was undone stays where it was
 * paid, marked undone, and the undoing is a line of its own.
 *
 * What the user and a friend share outside any group is in it under the
 * friend's name, unless they've hidden it. And what the two of them settled
 * in several groups at once (Settlement.batchId) was one payment, so it's one
 * line, for what changed hands, and so is undoing it.
 */
export function activityOf(view: SyncView, limit = 200): ActivityItem[] {
  const items: ActivityItem[] = [];
  const groups = shownGroups(view);
  const friends = new Map(friendsOf(view).flatMap((f) => f.members.map((m) => [m.id, f] as const)));
  const batches = batchesOf(groups, view.user.id);
  // A server from before group logs (027) sends none, and that answer can be kept: read it as empty.
  for (const { group, members, expenses, settlements, log = [], changes } of groups) {
    const me = members.find((m) => isHeldBy(m, view.user.id))?.id;
    const friend = group.pair ? friends.get(members.find((m) => m.id !== me)?.id ?? '') : undefined;
    /** "You" for the user, at the start of a line; "you" further in. */
    const name = (id: string | undefined, start = true) =>
      id === undefined ? undefined : id === me ? (start ? 'You' : 'you') : (members.find((m) => m.id === id)?.displayName ?? 'Someone');
    const money = (minor: number) => formatAmount(minor, group.currency);
    // Marked as settled covers cash and a debt let go, so it doesn't say that anything was paid.
    const paymentTitle = (st: Settlement) =>
      `${name(st.fromMemberId)} ${st.rail === 'manual' ? 'settled with' : 'paid'} ${name(st.toMemberId, false)}`;
    for (const entry of buildHistory(expenses, changes, settlements, log)) {
      const base = {
        id: `${group.id}:${entry.id}`,
        groupId: group.id,
        groupName: friend?.name ?? group.name,
        ...(friend ? { friendId: friend.id } : {}),
        currency: group.currency,
        at: entry.at,
      };
      // One part of a payment that settled several groups: the lines after the loop are for all of it.
      if ('settlement' in entry && batches.has(entry.settlement.batchId ?? '')) continue;
      if (entry.kind === 'expense_added') {
        const e = entry.expense;
        const part = e.parts.find((p) => p.memberId === me)?.amount ?? 0;
        const paid = e.paidByMemberId === me;
        const adder = e.addedByMemberId;
        items.push({
          ...base,
          kind: 'expense',
          title: e.description,
          // Who put it in, and who paid it if that was someone else. One from before adders were kept says who paid.
          detail: adder
            ? `Added by ${name(adder, false)}${adder === e.paidByMemberId ? '' : ` · ${name(e.paidByMemberId)} paid`}`
            : `${name(e.paidByMemberId)} paid`,
          amount: e.amount,
          mine: paid ? e.amount - part : part > 0 ? -part : null,
        });
      } else if (entry.kind === 'expense_changed') {
        const { expense: e, before } = entry;
        const by = name(entry.byMemberId, false);
        items.push({
          ...base,
          kind: 'edited',
          title: e.description,
          // What it was, when that's what changed: the one thing the new amount can't say.
          detail: `${by ? `Edited by ${by}` : 'Edited'}${before && before.amount !== e.amount ? ` · was ${money(before.amount)}` : ''}`,
          amount: e.amount,
          mine: null,
        });
      } else if (entry.kind === 'expense_removed') {
        const by = name(entry.byMemberId, false);
        items.push({
          ...base,
          kind: 'removed',
          title: entry.before?.description ?? 'An expense',
          detail: by ? `Removed by ${by}` : 'Removed',
          amount: entry.before?.amount ?? 0,
          mine: null,
        });
      } else if (entry.kind === 'settled') {
        const st = entry.settlement;
        const by = name(st.recordedByMemberId, false);
        const undone = st.status === 'undone';
        items.push({
          ...base,
          kind: 'payment',
          title: paymentTitle(st),
          detail: st.viaLink
            ? st.rail === 'manual'
              ? 'Marked as settled on a shared link'
              : 'UPI, said on a shared link'
            : st.rail === 'manual'
              ? by
                ? `Marked as settled by ${by}`
                : 'Marked as settled'
              : st.rail === 'upi'
                ? 'UPI'
                : 'Lightning',
          amount: st.amount,
          // Undone since: it no longer moved anything for anyone.
          mine: undone ? null : st.fromMemberId === me ? -st.amount : st.toMemberId === me ? st.amount : null,
          ...(undone ? { undone: true as const } : {}),
        });
      } else if (entry.kind === 'settlement_undone') {
        const by = name(entry.byMemberId, false);
        items.push({
          ...base,
          kind: 'undone',
          // Titled as the payment is, so it's clear which one.
          title: paymentTitle(entry.settlement),
          detail: by ? `Undone by ${by}` : 'Undone',
          amount: entry.settlement.amount,
          mine: null,
        });
      } else if (entry.kind === 'group_changed') {
        items.push({
          ...base,
          kind: 'change',
          title: describeGroupChange(entry.change, name(entry.byMemberId), group.pair),
          detail: '',
          amount: 0,
          mine: null,
        });
      }
    }
  }
  for (const [batchId, parts] of batches) items.push(...batchLines(batchId, parts, friends));
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}

/** One group's part of a payment that settled several: the settlement there, and who each side of it is. */
interface BatchPart {
  st: Settlement;
  me: Member;
  them: Member;
}

/**
 * The payments between the user and a friend that settled more than one of
 * these groups at once, by their batchId. Where the user can't see all it
 * settled (Settlement.batchOf), what it came to can't be told, and each part
 * is a payment in its group like any other.
 */
function batchesOf(groups: readonly GroupSnapshot[], userId: string): Map<string, BatchPart[]> {
  const batches = new Map<string, BatchPart[]>();
  for (const { members, settlements } of groups) {
    const me = members.find((m) => isHeldBy(m, userId));
    for (const st of settlements) {
      if (st.batchId === undefined || !(LEDGER_STATUSES.includes(st.status) || st.status === 'undone')) continue;
      if (!me || (st.fromMemberId !== me.id && st.toMemberId !== me.id)) continue;
      const them = members.find((m) => m.id === (st.fromMemberId === me.id ? st.toMemberId : st.fromMemberId));
      if (!them) continue;
      const parts = batches.get(st.batchId);
      if (parts) parts.push({ st, me, them });
      else batches.set(st.batchId, [{ st, me, them }]);
    }
  }
  for (const [id, parts] of batches) if (parts.length !== parts[0]!.st.batchOf) batches.delete(id);
  return batches;
}

/** The payment, for the difference between the debts it settled, and the undoing of whatever of it was undone. */
function batchLines(batchId: string, parts: BatchPart[], friends: ReadonlyMap<string, Friend>): ActivityItem[] {
  const { st, them } = parts[0]!;
  const net = (of: BatchPart[]) => of.reduce((sum, p) => sum + (p.st.toMemberId === p.me.id ? p.st.amount : -p.st.amount), 0);
  const friend = friends.get(them.id);
  const who = friend?.name ?? them.displayName;
  /** Only the two of them can say it's been paid, or undo that. */
  const doer = (id: string | undefined) => (parts.some((p) => p.me.id === id) ? 'you' : who);
  const all = net(parts);
  const upi = parts.some((p) => p.st.rail === 'upi');
  const verb = upi ? 'paid' : 'settled with';
  const base = {
    groupId: st.groupId,
    groupName: who,
    ...(friend ? { friendId: friend.id } : {}),
    currency: st.currency,
    title: all > 0 ? `${who} ${verb} you` : `You ${verb} ${who}`,
  };
  const latest = (times: string[]) => times.reduce((a, b) => (a > b ? a : b));
  const undone = parts.filter((p) => p.st.undone);
  const gone = undone.length === parts.length;
  return [
    {
      ...base,
      id: `${batchId}:settled`,
      kind: 'payment',
      at: latest(parts.map((p) => p.st.updatedAt)),
      detail: upi ? 'UPI' : `Marked as settled by ${doer(st.recordedByMemberId)}`,
      amount: Math.abs(all),
      mine: gone ? null : all,
      ...(gone ? { undone: true as const } : {}),
    },
    ...(undone.length === 0
      ? []
      : [
          {
            ...base,
            id: `${batchId}:undone`,
            kind: 'undone' as const,
            at: latest(undone.map((p) => p.st.undone!.at)),
            detail: `Undone by ${doer(undone[0]!.st.undone!.byMemberId)}`,
            amount: Math.abs(net(undone)),
            mine: null,
          },
        ]),
  ];
}

/** Everything the group's screen shows. */
export interface GroupView {
  name: string;
  currency: string;
  members: Member[];
  /** Newest first. */
  expenses: Expense[];
  debts: Debt[];
  /** What the debts would be with Simplify debts the other way, for "Why these payments?". */
  otherDebts: Debt[];
  simplifyDebts: boolean;
  /** People asking to join, waiting on someone here to let them in. */
  waiting: PendingJoin[];
  /** Group.approveJoins: whether the link lets people in, or lets them ask. */
  approveJoins: boolean;
  /** Ghosts that no expense or payment names. */
  removable: Set<string>;
  /** Each member's net in the group: positive is owed to them, negative is what they owe. */
  nets: Map<string, number>;
  /** Everything the group has spent, and the user's part of it. */
  spent: number;
  myShare: number;
  /** The user's own UPI ID, if they've given one. */
  upi: UpiProfile;
  userId: string;
  myMemberId: string | null;
  myNet: number;
}

/** The group's one entry in the view, or undefined when the user isn't in it (or it isn't known yet). */
export function snapshotOf(view: SyncView | null, groupId: string): GroupSnapshot | undefined {
  return view?.groups.find((g) => g.group.id === groupId);
}

export function groupViewOf(view: SyncView, groupId: string): GroupView | undefined {
  const g = snapshotOf(view, groupId);
  return g && groupViewFrom(g, view.user, view.upiProfile);
}

/** The same, from the group's entry and the two things about the user it needs. */
export function groupViewFrom(g: GroupSnapshot, user: User, upiProfile: UpiProfile): GroupView {
  const { group, members, expenses, settlements, pendingJoins } = g;

  const balances = computeBalances(group.memberIds, expenses, settlements);
  const mine = members.find((m) => isHeldBy(m, user.id)) ?? null;
  const named = new Set<string>();
  for (const e of expenses) {
    named.add(e.paidByMemberId);
    for (const p of e.parts) named.add(p.memberId);
  }
  for (const st of settlements) {
    named.add(st.fromMemberId);
    named.add(st.toMemberId);
  }

  return {
    name: group.name,
    currency: group.currency,
    members,
    expenses: [...expenses].reverse(),
    debts: groupDebts(group, expenses, settlements),
    otherDebts: groupDebts({ ...group, simplifyDebts: !group.simplifyDebts }, expenses, settlements),
    simplifyDebts: group.simplifyDebts,
    waiting: pendingJoins,
    approveJoins: group.approveJoins,
    removable: new Set(members.filter((m) => !m.claimedByUserId && !named.has(m.id)).map((m) => m.id)),
    nets: new Map(balances.map((b) => [b.memberId, b.net])),
    spent: expenses.reduce((sum, e) => sum + e.amount, 0),
    myShare: expenses.reduce((sum, e) => sum + (e.parts.find((p) => p.memberId === mine?.id)?.amount ?? 0), 0),
    upi: upiProfile,
    userId: user.id,
    myMemberId: mine?.id ?? null,
    myNet: balances.find((b) => b.memberId === mine?.id)?.net ?? 0,
  };
}

// -- laying a write's answer over the view (AppData.known) ---------------------

/** The view with one group's entry changed by `fn`. Unchanged if the user isn't in it. */
export function withGroup(view: SyncView, groupId: string, fn: (g: GroupSnapshot) => GroupSnapshot): SyncView {
  let changed = false;
  const groups = view.groups.map((g) => {
    if (g.group.id !== groupId) return g;
    changed = true;
    return fn(g);
  });
  return changed ? { ...view, groups } : view;
}

/**
 * The view with a group in it that wasn't: one the server has only just made
 * or let the user into, where the server lists it, newest made first. One
 * that's there already stays as it is, since it may be newer than this.
 */
export function withSnapshot(view: SyncView, g: GroupSnapshot): SyncView {
  if (snapshotOf(view, g.group.id)) return view;
  const at = view.groups.findIndex((x) => x.group.createdAt < g.group.createdAt);
  const groups = [...view.groups];
  groups.splice(at < 0 ? groups.length : at, 0, g);
  return { ...view, groups };
}

/** The view without a group the user has just left or deleted. The server already has it gone. */
export const withoutGroup = (view: SyncView, groupId: string): SyncView => ({
  ...view,
  groups: view.groups.filter((g) => g.group.id !== groupId),
});

/** Puts `item` in place of the one with its id, or adds it at the end. */
export function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  return i < 0 ? [...list, item] : [...list.slice(0, i), item, ...list.slice(i + 1)];
}

export const without = <T extends { id: string }>(list: T[], id: string): T[] => list.filter((x) => x.id !== id);

/**
 * The group with `member` in it: added, or over who they were (a ghost
 * someone became). Laid over what was known of them, since a write answers
 * with the member as stored, without what the members read works out for
 * each (whether they can be paid, whether they take UPI).
 */
export function withMember(g: GroupSnapshot, member: Member): GroupSnapshot {
  const memberIds = g.group.memberIds.includes(member.id) ? g.group.memberIds : [...g.group.memberIds, member.id];
  const was = g.members.find((m) => m.id === member.id);
  return { ...g, group: { ...g.group, memberIds }, members: upsert(g.members, was ? { ...was, ...member } : member) };
}

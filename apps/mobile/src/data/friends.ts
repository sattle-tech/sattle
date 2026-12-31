/**
 * What the Friends screens show, worked out from AppData's view as views.ts
 * does for the groups. Pure, so it can be tested.
 *
 * Who is one person across the user's groups is core's matchFriends, and what
 * two people owe each other in a group is that group's own debt between them
 * (groupDebts). So a friend's page never says anything a group's own doesn't,
 * and whatever it says is owed can be paid.
 *
 * What the user and a friend share outside every group is a group too, with
 * only them in it (Group.pair). It's never shown as one: it has the friend's
 * name, and is found under the friend. One the user has hidden is left out of
 * everything here but `hidden`.
 */

import {
  accountOn,
  directDebts,
  foldName,
  friendName,
  groupDebts,
  isHeldBy,
  LEDGER_STATUSES,
  matchFriends,
  pairFor,
  SUPPORTED_CURRENCIES,
  type Debt,
  type DebtToSettle,
  type Expense,
  type Group,
  type GroupSnapshot,
  type Member,
  type Settlement,
  type SyncView,
} from '@sattle/core';

/** Somewhere the user and a friend both are, a group or a pair, and how the two of them stand in it. */
export interface Shared {
  snapshot: GroupSnapshot;
  me: Member;
  them: Member;
  /** What one of them owes the other there, the way the group settles up. Absent when neither does. */
  debt?: Debt;
  /** The same, signed as a balance is: more than 0, the user is owed it. */
  net: number;
}

/** What's owed between two people in one currency, in all. More than 0, the user is owed it. */
export interface Total {
  currency: string;
  net: number;
}

export interface Friend {
  /**
   * One of the members they are, by the name the user sees. Any of them finds this friend again, and so does a
   * pair's id (friendWith). What's shared with them alone is made for the one of that name (pairFor).
   */
  id: string;
  name: string;
  /** Every member they are in the user's groups, the newest group's first. */
  members: Member[];
  /** The groups the user sees them in, newest first, and then the pairs. None for a friend who is only in a hidden pair. */
  shared: Shared[];
  /** The pairs with them that the user has hidden. */
  hidden: Shared[];
  /**
   * A line for each currency something is owed in, in the order the app lists
   * currencies. Debts that cancel out across groups are still debts, so
   * theirs is a line with a net of 0. None at all: nothing is owed.
   */
  totals: Total[];
  /** Whether anything has been spent or paid between them. Until then, owing nothing isn't being settled. */
  started: boolean;
}

/** Whether the server keeps what the user says about friends. One from before it still has friends to show, from their accounts. */
export const keepsFriends = (view: SyncView | null): boolean => view?.friends !== undefined;

/** What the user sees: every group, and every pair they haven't hidden. */
export function shownGroups(view: SyncView): GroupSnapshot[] {
  const hidden = view.friends?.hidden ?? [];
  return hidden.length === 0 ? view.groups : view.groups.filter((g) => !(g.group.pair && hidden.includes(g.group.id)));
}

/** The groups that are groups to the user, without the pairs. */
export const ordinaryGroups = (view: SyncView): GroupSnapshot[] => view.groups.filter((g) => !g.group.pair);

/** What's owed in a group, worked out once: AppData hands out the same snapshot until something in it changes. */
const debtsKnown = new WeakMap<GroupSnapshot, Debt[]>();
function debtsIn(g: GroupSnapshot): Debt[] {
  let debts = debtsKnown.get(g);
  if (!debts) debtsKnown.set(g, (debts = groupDebts(g.group, g.expenses, g.settlements)));
  return debts;
}

const between = (a: string, b: string) => (d: Pick<Debt, 'fromMemberId' | 'toMemberId'>) =>
  (d.fromMemberId === a && d.toMemberId === b) || (d.fromMemberId === b && d.toMemberId === a);

/** A debt or a payment, signed for the member: what they're owed or got is more than 0, what they owe or paid less. */
const signed = (d: Pick<Debt, 'toMemberId' | 'amount'>, meId: string) => (d.toMemberId === meId ? d.amount : -d.amount);

/** Whether a member had anything to do with an expense: they paid it, or some of it was theirs. */
const isIn = (e: Expense, memberId: string) => e.paidByMemberId === memberId || e.parts.some((p) => p.memberId === memberId);

const counts = (s: Settlement) => LEDGER_STATUSES.includes(s.status);

function shareOf(g: GroupSnapshot, me: Member, them: Member): Shared {
  const debt = debtsIn(g).find(between(me.id, them.id));
  return { snapshot: g, me, them, ...(debt ? { debt } : {}), net: debt ? signed(debt, me.id) : 0 };
}

/** The app's order of currencies: the ones it offers first, as it lists them everywhere, then any other. */
function byCurrency(a: string, b: string): number {
  const place = (c: string) => {
    const i = (SUPPORTED_CURRENCIES as readonly string[]).indexOf(c);
    return i < 0 ? SUPPORTED_CURRENCIES.length : i;
  };
  return place(a) - place(b) || a.localeCompare(b);
}

/** What's owed in those places, added up for each currency. */
export function totalsOf(shared: readonly Shared[]): Total[] {
  const nets = new Map<string, number>();
  for (const s of shared) {
    if (!s.debt) continue;
    const { currency } = s.snapshot.group;
    nets.set(currency, (nets.get(currency) ?? 0) + s.net);
  }
  return [...nets].map(([currency, net]) => ({ currency, net })).sort((a, b) => byCurrency(a.currency, b.currency));
}

/** The same for everyone in a view: several screens ask, and a view is never changed, only replaced. */
const friendsKnown = new WeakMap<SyncView, Friend[]>();

/** Everyone the user shares a group or a pair with, each once, in the groups' order. What they share is too, pairs last. */
export function friendsOf(view: SyncView): Friend[] {
  let friends = friendsKnown.get(view);
  if (!friends) friendsKnown.set(view, (friends = workOut(view)));
  return friends;
}

function workOut(view: SyncView): Friend[] {
  const userId = view.user.id;
  const groupOf = new Map(view.groups.map((g) => [g.group.id, g]));
  const seen = new Set(shownGroups(view));
  return matchFriends(view.groups, userId, view.friends?.people ?? [], view.friends?.kept ?? []).map((members): Friend => {
    const shared: Shared[] = [];
    const hidden: Shared[] = [];
    for (const them of members) {
      const g = groupOf.get(them.groupId);
      const me = g?.members.find((m) => isHeldBy(m, userId));
      if (g && me) (seen.has(g) ? shared : hidden).push(shareOf(g, me, them));
    }
    shared.sort((a, b) => Number(Boolean(a.snapshot.group.pair)) - Number(Boolean(b.snapshot.group.pair)));
    const name = friendName(members);
    return {
      id: (members.find((m) => m.displayName === name) ?? members[0]!).id,
      name,
      members,
      shared,
      hidden,
      totals: totalsOf(shared),
      started: shared.some(
        ({ snapshot, me, them, debt }) =>
          debt !== undefined ||
          snapshot.expenses.some((e) => isIn(e, me.id) && isIn(e, them.id)) ||
          snapshot.settlements.some((s) => counts(s) && between(me.id, them.id)(s))
      ),
    };
  });
}

/** The friend who is this member, or whom this pair is shared with. An ordinary group's id names nobody. */
export const friendWith = (friends: readonly Friend[], id: string): Friend | undefined =>
  friends.find(
    (f) =>
      f.members.some((m) => m.id === id) ||
      [...f.shared, ...f.hidden].some(({ snapshot: { group } }) => group.pair && group.id === id)
  );

/**
 * The same, for a page or a form that has been open for a while: the group
 * `id` was in can have gone since. `been` is who a friend's page was last
 * about, as every id they had, and stands in for `id` if it was one of those.
 */
export function friendStill(friends: readonly Friend[], id: string, been: readonly string[]): Friend | undefined {
  for (const x of been.includes(id) ? [id, ...been] : [id]) {
    const found = friendWith(friends, x);
    if (found) return found;
  }
  return undefined;
}

/**
 * What the user shares with this friend alone, newest first, and which of it
 * a spend in that currency goes in: the one the server would give (pairFor,
 * POST /pairs), so a spend can go there at once, offline too. `waiting`: they
 * have joined since some of it was started with their name alone, and the
 * server can let them into it now. What's hidden isn't here. The server has
 * it, and brings it back.
 */
export function pairsWith(view: SyncView, friend: Friend, currency: string): { pairs: Shared[]; there?: Shared; waiting: boolean } {
  const groupOf = new Map(view.groups.map(({ group }) => [group.id, group]));
  const accountOf = accountOn(view.groups, view.user.id);
  const { there, from } = pairFor(friend.members, friend.name, currency, (id) => groupOf.get(id), accountOf);
  const pairs = friend.shared.filter((x) => x.snapshot.group.pair);
  return {
    pairs,
    there: pairs.find((x) => x.them === there),
    waiting: from.claimedByUserId !== undefined && pairs.some((x) => !x.them.claimedByUserId),
  };
}

/** The currency of whichever spend was added last in any of these, or of the newest of them while there's none. */
export function lastCurrency(pairs: readonly Shared[]): string | undefined {
  let last: { at: string; currency: string } | undefined;
  for (const { snapshot } of pairs) {
    for (const { createdAt } of snapshot.expenses) {
      if (!last || createdAt > last.at) last = { at: createdAt, currency: snapshot.group.currency };
    }
  }
  return last?.currency ?? pairs[0]?.snapshot.group.currency;
}

/**
 * The list: who there's something owed with first, then everyone else, each
 * by name. A friend whose only tie is hidden isn't on it.
 */
export const listOf = (friends: readonly Friend[]): Friend[] =>
  friends
    .filter((f) => f.shared.length > 0)
    .sort((a, b) => Number(b.totals.length > 0) - Number(a.totals.length > 0) || a.name.localeCompare(b.name));

/** What's owed across every friend in one currency: in all, each way, and with whom, the most first. */
export interface InAll extends Total {
  owed: number;
  owe: number;
  from: string[];
  to: string[];
}

/**
 * The same for everyone on the list, a line for each currency anything is owed
 * in. Once everything is settled, one line of nothing, in the currency it was
 * last in; and with nothing ever spent, none.
 */
export function inAll(friends: readonly Friend[]): InAll[] {
  const lines = new Map<string, Array<{ name: string; net: number }>>();
  for (const f of friends) {
    for (const { currency, net } of f.totals) lines.set(currency, [...(lines.get(currency) ?? []), { name: f.name, net }]);
  }
  if (lines.size === 0) {
    const started = friends.find((f) => f.started)?.shared[0];
    return started ? [{ currency: started.snapshot.group.currency, net: 0, owed: 0, owe: 0, from: [], to: [] }] : [];
  }
  const sum = (some: ReadonlyArray<{ net: number }>) => some.reduce((all, x) => all + Math.abs(x.net), 0);
  return [...lines]
    .sort(([a], [b]) => byCurrency(a, b))
    .map(([currency, all]) => {
      const most = [...all].sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.name.localeCompare(b.name));
      const from = most.filter((x) => x.net > 0);
      const to = most.filter((x) => x.net < 0);
      const [owed, owe] = [sum(from), sum(to)];
      return { currency, net: owed - owe, owed, owe, from: from.map((x) => x.name), to: to.map((x) => x.name) };
    });
}

/** What the row for what's between the two of them, and nobody else, is called. */
export const JUST_YOU_TWO = 'Just you two';

/** What somewhere two people both are is called on the friend's page. */
export const placeOf = (g: Pick<Group, 'name' | 'pair'>): string => (g.pair ? JUST_YOU_TWO : g.name);

/**
 * What several debts, or payments, come to in each place, as the friend's
 * page has places: each group, and whatever is between just the two of them as
 * one, though there can be two of those in one currency.
 */
export function byPlace<T>(
  parts: readonly T[],
  groupOf: (part: T) => Group,
  amountOf: (part: T) => number
): Array<{ group: Group; amount: number }> {
  const places = new Map<string, { group: Group; amount: number }>();
  for (const part of parts) {
    const group = groupOf(part);
    const key = group.pair ? 'pair' : group.id;
    places.set(key, { group, amount: (places.get(key)?.amount ?? 0) + amountOf(part) });
  }
  return [...places.values()];
}

/**
 * What tells a friend from another of the same name, by the friend's id: a
 * group they're in, for each of those there's more than one of, and what was
 * last spent with them when that says the same of two. Everyone else goes by
 * their name alone.
 */
export function toldApart(friends: readonly Friend[]): Map<string, string> {
  const byName = new Map<string, Friend[]>();
  for (const f of friends) byName.set(foldName(f.name), [...(byName.get(foldName(f.name)) ?? []), f]);
  const groupsOf = (f: Friend) => [...f.shared, ...f.hidden].map((s) => s.snapshot.group);
  const notes = new Map<string, string>();
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    for (const f of same) {
      const all = groupsOf(f);
      // Two of one name can be in a group together, which would say nothing.
      const others = new Set(same.filter((o) => o !== f).flatMap((o) => groupsOf(o).map((g) => g.id)));
      const own = all.filter((g) => !others.has(g.id));
      const from = own.length > 0 ? own : all;
      const group = from.find((g) => !g.pair) ?? from[0];
      if (group) notes.set(f.id, placeOf(group));
    }
    // Two can be in groups of one name, or in none: then by what was last spent with each, too.
    const said = same.map((f) => notes.get(f.id));
    same.forEach((f, i) => {
      const spend = said.indexOf(said[i]) !== said.lastIndexOf(said[i]) && lastSpend(f);
      if (spend) notes.set(f.id, `${said[i]}: ${spend.description}`);
    });
  }
  return notes;
}

/** The newest expense the two of them were both in. */
function lastSpend(f: Friend): Expense | undefined {
  const spends = [...f.shared, ...f.hidden].flatMap(({ snapshot, me, them }) =>
    snapshot.expenses.filter((e) => isIn(e, me.id) && isIn(e, them.id))
  );
  return spends.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/**
 * What the spends themselves come to between the two, in a group that settles
 * some other way: Simplify debts can have one of them pay somebody else
 * instead. Null when it's the same as what the group says, which it always is
 * in a group that doesn't simplify.
 */
export function asSpent({ snapshot, me, them, net }: Shared): number | null {
  const { group, expenses, settlements } = snapshot;
  if (!group.simplifyDebts) return null;
  const debt = directDebts(group.id, expenses, settlements).find(between(me.id, them.id));
  const direct = debt ? signed(debt, me.id) : 0;
  return direct === net ? null : direct;
}

// -- what's happened between the two of them -----------------------------------

/** A line of a friend's page: a spend both of them were in, or a payment from one to the other. */
export type Between =
  | {
      kind: 'expense';
      id: string;
      at: string;
      shared: Shared;
      expense: Expense;
      /**
       * What it made one of them owe the other: more than 0, the user lent
       * it; less, they borrowed it. Null when somebody else paid, so it's
       * nothing between these two.
       */
      mine: number | null;
    }
  | {
      kind: 'payment';
      id: string;
      at: string;
      /** Where it settled something, in the order of `settlements`. */
      shared: Shared[];
      /**
       * One, or everything that was settled together as one payment
       * (Settlement.batchId) and hasn't been undone. With some of it somewhere
       * the user can't see (Settlement.batchOf), what it came to can't be told,
       * and each is on its own.
       */
      settlements: Settlement[];
      currency: string;
      /** What changed hands: more than 0, it came to the user. 0 when debts both ways cancelled out. */
      mine: number;
    };

/**
 * Everything between the user and a friend, wherever it is, newest first. A
 * payment that was undone isn't here, since it settles nothing: Activity and
 * the group's history have it.
 */
export function betweenOf(friend: Friend): Between[] {
  const lines: Between[] = [];
  const parts = new Map<string, number>();
  for (const { snapshot, me, them } of friend.shared) {
    for (const s of snapshot.settlements.filter(between(me.id, them.id))) {
      if (s.batchId !== undefined) parts.set(s.batchId, (parts.get(s.batchId) ?? 0) + 1);
    }
  }
  const together = new Map<string, Extract<Between, { kind: 'payment' }>>();
  for (const shared of friend.shared) {
    const { snapshot, me, them } = shared;
    for (const expense of snapshot.expenses) {
      if (!isIn(expense, me.id) || !isIn(expense, them.id)) continue;
      const part = (id: string) => expense.parts.find((p) => p.memberId === id)?.amount ?? 0;
      const mine = expense.paidByMemberId === me.id ? part(them.id) : expense.paidByMemberId === them.id ? -part(me.id) : null;
      lines.push({ kind: 'expense', id: expense.id, at: expense.createdAt, shared, expense, mine });
    }
    for (const s of snapshot.settlements) {
      if (!counts(s) || !between(me.id, them.id)(s)) continue;
      const mine = signed(s, me.id);
      const batch = s.batchId !== undefined && parts.get(s.batchId) === s.batchOf ? s.batchId : undefined;
      const with_ = batch === undefined ? undefined : together.get(batch);
      if (with_) {
        with_.shared.push(shared);
        with_.settlements.push(s);
        with_.mine += mine;
        if (s.updatedAt > with_.at) with_.at = s.updatedAt;
        continue;
      }
      const line: Extract<Between, { kind: 'payment' }> = {
        kind: 'payment',
        id: s.id,
        at: s.updatedAt,
        shared: [shared],
        settlements: [s],
        currency: s.currency,
        mine,
      };
      if (batch !== undefined) together.set(batch, line);
      lines.push(line);
    }
  }
  // Newest first. Of two in the same instant, the one put in later goes above, as in a group's history.
  return lines
    .map((line, i) => ({ line, i }))
    .sort((a, b) => (a.line.at < b.line.at ? 1 : a.line.at > b.line.at ? -1 : b.i - a.i))
    .map(({ line }) => line);
}

// -- settling with them ----------------------------------------------------------

/** Every debt between the two in one currency, whichever way each goes: what settling up with them settles. */
export function openIn(friend: Friend, currency: string): Shared[] {
  return friend.shared.filter((s) => s.debt && s.snapshot.group.currency === currency);
}

/**
 * Whose UPI ID pays the difference when the user owes it: the friend's, as
 * they are somewhere the user owes them and can see it. They have one for all
 * their groups, but it's asked for in one of them.
 */
export const whoToPay = (open: readonly Shared[]): Shared | undefined =>
  open.find((s) => s.net < 0 && s.them.upi) ?? open.find((s) => s.net < 0);

/** The debts of `openIn`, as settling them together asks for them. */
export const debtsToSettle = (open: readonly Shared[]): DebtToSettle[] =>
  open.map(({ debt }) => ({
    groupId: debt!.groupId,
    fromMemberId: debt!.fromMemberId,
    toMemberId: debt!.toMemberId,
    amount: debt!.amount,
  }));

// -- the same name twice ---------------------------------------------------------

/**
 * Friends who go by one name, when the user hasn't said whether they're one
 * person: what the list asks, one name at a time. A name alone never makes
 * them one (matchFriends), and two people in one group never are.
 *
 * Those the user has already told apart aren't asked about again among
 * themselves. Someone new by that name is asked about beside the first of
 * them they could be, and one who shares only spends with the user, and has
 * been told apart, last: they were added as somebody else of that name.
 */
export function sameNameQuestion(friends: readonly Friend[], people: readonly (readonly string[])[] = []): Friend[] | null {
  const said = new Set(people.flat());
  const byName = new Map<string, Friend[]>();
  for (const f of friends) {
    const alike = byName.get(foldName(f.name));
    if (alike) alike.push(f);
    else byName.set(foldName(f.name), [f]);
  }
  const apart = (a: Friend, b: Friend) => !a.members.some((m) => b.members.some((n) => n.groupId === m.groupId));
  const inNoGroup = (f: Friend) => [...f.shared, ...f.hidden].every(({ snapshot }) => snapshot.group.pair);
  for (const alike of byName.values()) {
    if (alike.length < 2) continue;
    const known = alike.filter((f) => f.members.some((m) => said.has(m.id)));
    const unsaid = alike.filter((f) => !known.includes(f));
    // Beside each of the ones already spoken for in turn, and failing that, among themselves.
    for (const first of [...known.filter((f) => !inNoGroup(f)), ...unsaid, ...known.filter(inNoGroup)]) {
      const asked = [first];
      for (const f of unsaid) if (f !== first && asked.every((x) => apart(x, f))) asked.push(f);
      if (asked.length > 1) return asked;
    }
  }
  return null;
}

/** What the answer to that is, for `setFriends`: all of them one person, or each their own. */
export const sameNameAnswer = (asked: readonly Friend[], same: boolean): string[][] => {
  const each = asked.map((f) => f.members.map((m) => m.id));
  return same ? [each.flat()] : each;
};

/** Who a friend could turn out to be: anyone they share no group with, since two people in one group are two. */
export const couldBe = (friend: Friend, friends: readonly Friend[]): Friend[] =>
  friends.filter((f) => f !== friend && !f.members.some((m) => friend.members.some((n) => n.groupId === m.groupId)));

// -- names for what isn't a group ------------------------------------------------

/**
 * What the places that name a group call this one: its name, or for a pair,
 * the friend's. Undefined when the user isn't in it.
 */
export function placeName(view: SyncView | null, groupId: string): string | undefined {
  const g = view?.groups.find((x) => x.group.id === groupId);
  if (!view || !g) return undefined;
  return g.group.pair ? friendWith(friendsOf(view), groupId)?.name : g.group.name;
}

/**
 * Group links: someone in a group shares /g/<token>, and whoever opens it
 * sees the whole group with no app and no account: every spend with each
 * person's share, who owes whom, and a way to pay a debt.
 *
 * A pay link shows one debt on purpose. This shows the ledger, so it is the
 * group's own choice: there is no link until someone in the group makes one,
 * there is only ever one, and anyone in the group can replace it or turn it
 * off. It can't change the group's expenses. It can start a payment, which
 * goes to the person owed like any other, and it can be used to join
 * (joining.ts), which a group can choose to have someone in it say yes to.
 *
 * A debt can also be paid by UPI from here, to someone who has a UPI ID and
 * hasn't turned that off for shared links. When the page says it was paid, the
 * debt is settled at once, marked as said on a link (Settlement.viaLink), as a
 * UPI payment said in the app is (upi.ts). UPI moves only rupees, so in a group
 * kept in anything else the page turns the debt into them at the day's rate,
 * and says what was paid (`original`), which is kept with the settlement.
 *
 * Each way can pay part of a debt, as in the app: the page sends `{ amount }`,
 * more than nothing and no more than is owed, and the rest stays owed. With
 * no amount it is all of it, as it always was: app builds up to v0.2.9 send
 * none.
 *
 * Any debt to someone who has joined can also be marked as paid from here,
 * for money that went another way: cash, or UPI to their phone number. It
 * needs no UPI ID or Lightning address, and it settles the debt at once too,
 * outside the app (rail `manual`). It can have been paid in another currency
 * than the group's, as in the app, and then `original` says what was.
 *
 * Whoever holds the link can say so, so the person owed is the safeguard:
 * they can undo a payment that never arrived (canUndo). A ghost couldn't, so
 * a debt to one isn't markable here.
 *
 * /g/ responses carry names and amounts only, never member or group ids. A
 * UPI ID is given only for one debt at a time, when someone asks to pay it.
 */

import { createHash, randomBytes } from 'node:crypto';

import { Hono, type Context } from 'hono';

import {
  SattleError,
  UPI_CURRENCY,
  foreignPaymentProblem,
  settledOutsideLink,
  type Debt,
  type Group,
  type GroupGuestView,
  type GroupLink,
  type LinkPayment,
  type Member,
  type UpiPayee,
} from '@sattle/core';

import { z } from 'zod';

import type { AppEnv, Ctx } from '../context';
import { transaction } from '../db';
import { ForeignAmountBody, minor, parse } from '../http';
import { idempotency } from '../middleware';
import { receivable } from '../payments';
import { nowIso } from '../repo';
import { debtsOf, inProgressFor, newSettlement } from '../settlementRules';
import { newPayLinkToken } from './payLinks';
import { takesUpiOnLinks, upiIdFor } from './upi';

/** What the page sends to pay part of a debt, or to say it was paid in another currency. Nothing, for all of it. */
const PaidBody = z.object({ amount: minor.optional(), original: ForeignAmountBody.optional(), all: z.literal(true).optional() });

/** What the request says is paid. */
const paidAsked = async (c: Context<AppEnv>): Promise<LinkPayment> => parse(PaidBody, await c.req.json().catch(() => ({})));

/** All of the debt, or the part asked for. 409 conflict for more than is owed, as checkSettlement. */
const partOf = (debt: Debt, amount: number | undefined): Debt => {
  if (amount === undefined) return debt;
  if (amount > debt.amount) throw new SattleError('conflict', 'That’s more than is owed. Refresh and try again.');
  return { ...debt, amount };
};

/** 16 random bytes, base64url: 22 characters, unguessable. */
export const newGroupLinkToken = () => randomBytes(16).toString('base64url');

/**
 * What the page sends back to say which debt to pay. A hash of the link and
 * the pair, so it names the same debt however the amounts move, says nothing
 * about who the members are, and is no use with another link.
 */
const debtRef = (token: string, d: Pick<Debt, 'fromMemberId' | 'toMemberId'>) =>
  createHash('sha256').update(`${token}:${d.fromMemberId}:${d.toMemberId}`).digest('base64url').slice(0, 16);

export function groupLinkRoutes({ db, repo, payments, wallets }: Ctx) {
  const r = new Hono<AppEnv>();
  const once = idempotency(db);

  const findLink = (token: string) => {
    const link = repo.groupLink(token);
    if (!link) throw new SattleError('not_found', 'This link is no longer valid.');
    return link;
  };

  /** The debt the page means by `ref`, as it is now. 410 link_expired once it's no longer owed. */
  const findDebt = (link: GroupLink, ref: string) => {
    const g = repo.group(link.groupId)!;
    const debt = debtsOf(repo, g).find((d) => debtRef(link.token, d) === ref);
    if (!debt) throw new SattleError('link_expired', 'This has already been settled.');
    return { g, debt };
  };

  /** The payee, for a debt someone wants to pay by UPI from the page. 409 member_cannot_receive if they can't be. */
  const upiPayee = (link: GroupLink, ref: string) => {
    const { g, debt } = findDebt(link, ref);
    const payee = repo.member(debt.toMemberId)!;
    if (!takesUpiOnLinks(wallets, payee)) {
      throw new SattleError('member_cannot_receive', `${payee.displayName} can’t be paid by UPI from here.`);
    }
    return { g, debt, payee };
  };

  /** Whether the person owed takes UPI from this page, and whether the debt has to be turned into rupees for it. */
  const upiHere = (g: Group, payee: Member) =>
    !takesUpiOnLinks(wallets, payee) ? {} : g.currency === UPI_CURRENCY ? { upi: true } : { upiInRupees: true as const };

  const guestView = (link: GroupLink): GroupGuestView => {
    const g = repo.group(link.groupId)!;
    const members = new Map(repo.members(g.id).map((m) => [m.id, m]));
    const name = (id: string) => members.get(id)!.displayName;
    const debts = debtsOf(repo, g);
    return {
      groupName: g.name,
      currency: g.currency,
      approveJoins: g.approveJoins,
      expenses: repo.expenses(g.id).map((e) => ({
        description: e.description,
        amount: e.amount,
        paidBy: name(e.paidByMemberId),
        shares: e.parts.map((p) => ({ name: name(p.memberId), amount: p.amount })),
        createdAt: e.createdAt,
      })),
      debts: debts.map((d) => ({
        ref: debtRef(link.token, d),
        from: name(d.fromMemberId),
        to: name(d.toMemberId),
        amount: d.amount,
        payable: receivable(payments, members.get(d.toMemberId)!),
        ...upiHere(g, members.get(d.toMemberId)!),
        ...(members.get(d.toMemberId)!.claimedByUserId ? { markable: true as const } : {}),
      })),
      ...(g.pair ? { pair: true as const } : {}),
    };
  };

  /** Authed, members only. The group's link, or null when it has none. */
  r.get('/groups/:id/link', (c) => {
    const g = repo.groupForUser(c.req.param('id'), c.get('user').id);
    return c.json(repo.groupLinkFor(g.id) ?? null);
  });

  /**
   * Authed. Anyone in the group can make its link. Making one when there is
   * one already replaces it, and the old link stops working: that is how a
   * link that went to the wrong place is taken back. Returns 201 GroupLink.
   */
  r.post('/groups/:id/link', once, (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('id'), user.id);
    const link = transaction(db, () => {
      const had = Boolean(repo.groupLinkFor(g.id));
      const made = repo.replaceGroupLink({ token: newGroupLinkToken(), groupId: g.id, createdAt: nowIso() });
      repo.noteGroupChange(g.id, repo.memberForUser(g.id, user.id)?.id, { kind: had ? 'link_replaced' : 'link_made' });
      return made;
    });
    return c.json(link, 201);
  });

  /** Authed. Anyone in the group can turn the link off. */
  r.delete('/groups/:id/link', once, (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('id'), user.id);
    transaction(db, () => {
      // Turning off a link that's already off changes nothing, so nothing is noted.
      if (!repo.groupLinkFor(g.id)) return;
      repo.deleteGroupLink(g.id);
      repo.noteGroupChange(g.id, repo.memberForUser(g.id, user.id)?.id, { kind: 'link_off' });
    });
    return c.json({ ok: true });
  });

  /** Public, read-only: what the group page shows. 404 for a link that was replaced or turned off. */
  r.get('/g/:token', (c) => c.json(guestView(findLink(c.req.param('token')))));

  /**
   * Public. Someone on the group page chose a debt to pay. Returns `{ token }`,
   * a pay link for that debt at what it is right now, or for the part of it in
   * `{ amount }`; the page opens it like any pay link, which is where the
   * invoice is minted and the rules about amounts and payments in progress are
   * applied.
   *   unknown group link                 → 404 not_found
   *   that debt is no longer owed        → 410 link_expired
   *   more than is owed                  → 409 conflict
   *   the person owed can't receive      → 409 member_cannot_receive
   * Asking again for the same debt and amount returns the same pay link, so
   * a public route can't be used to pile up rows, unless that link has been
   * paid or settled some other way since.
   */
  r.post('/g/:token/debts/:ref/pay-link', once, async (c) => {
    const link = findLink(c.req.param('token'));
    const { amount } = await paidAsked(c);

    const token = transaction(db, () => {
      const { g, debt: owed } = findDebt(link, c.req.param('ref'));
      const debt = partOf(owed, amount);
      const payee = repo.member(debt.toMemberId)!;
      if (!receivable(payments, payee)) {
        throw new SattleError('member_cannot_receive', `${payee.displayName} has nowhere to receive this yet.`);
      }
      // A link settled some other way (cash, another link) stays "Settled" for good, so it isn't handed out again.
      const existing = repo.payLinkFor(debt);
      if (existing && !settledOutsideLink(repo.settlements(g.id), existing)) return existing.token;
      // A pay link belongs to an account: the payee's, or for a ghost, the group's first.
      const owner = payee.claimedByUserId ?? repo.firstAccountIn(g.id)!;
      return repo.insertPayLink(
        {
          token: newPayLinkToken(),
          groupId: g.id,
          fromMemberId: debt.fromMemberId,
          toMemberId: debt.toMemberId,
          amount: debt.amount,
          createdAt: nowIso(),
        },
        owner
      ).token;
    });
    return c.json({ token }, 201);
  });

  /**
   * Public. Where to pay a debt on the page by UPI: UpiPayee. Only for a debt
   * owed to someone who has a UPI ID and lets shared links show it.
   *   unknown group link                         → 404 not_found
   *   that debt is no longer owed                → 410 link_expired
   *   no UPI ID, or turned off                   → 409 member_cannot_receive
   */
  r.get('/g/:token/debts/:ref/upi', (c) => {
    const { payee } = upiPayee(findLink(c.req.param('token')), c.req.param('ref'));
    const body: UpiPayee = { upiId: upiIdFor(wallets, payee)!, name: payee.displayName };
    return c.json(body);
  });

  /**
   * The page's word on a debt: it is settled, all of it or the part said,
   * marked as said on a link, with what was paid when that was in another
   * currency. Not while a Lightning payment for it is under way, which could
   * still be paid, and then it's paid twice.
   */
  const sayPaid = (g: Group, owed: Debt, { amount, original, all }: LinkPayment, anotherWay: boolean) => {
    // All of it, and it has got smaller since: they've paid already, so what's left of it is settled.
    const debt = all && amount !== undefined && amount > owed.amount ? owed : partOf(owed, amount);
    // What was paid is for the amount they were shown, whatever is owed now.
    const foreign = foreignPaymentProblem(amount ?? debt.amount, original, g.currency);
    if (foreign) throw new SattleError('invalid_input', foreign);
    if (inProgressFor(repo, g, debt)) {
      throw new SattleError('conflict', 'A payment for this is already in progress. Wait for it to finish.');
    }
    repo.insertSettlement({
      ...newSettlement(g, debt, anotherWay ? 'manual' : 'upi', 'manually_confirmed'),
      note: anotherWay ? 'Paid another way' : 'Paid by UPI',
      original,
      viaLink: true,
    });
  };

  /**
   * Public. Someone on the page says the debt was paid by UPI: all of it, or
   * the part in `{ amount }`. It is settled at once; the person owed can undo
   * it if it never arrived. Returns 201 `{ ok: true }`.
   *   as for /upi above
   *   not in rupees, and no `original` in them   → 400 invalid_input
   *   `original` isn't what `amount` comes to    → 400 invalid_input
   *   more than is owed, and not said to be all  → 409 conflict
   *   a Lightning payment for it is under way    → 409 conflict
   * Also at /g/:token/debts/:ref/upi-claims, where app builds up to v0.2.9,
   * which open group links themselves, send it.
   */
  const paidByUpi = async (c: Context<AppEnv>) => {
    const link = findLink(c.req.param('token')!);
    const paid = await paidAsked(c);
    transaction(db, () => {
      const { g, debt } = upiPayee(link, c.req.param('ref')!);
      if ((paid.original?.currency ?? g.currency) !== UPI_CURRENCY) {
        throw new SattleError('invalid_input', 'UPI moves only rupees. Say how many were paid.');
      }
      sayPaid(g, debt, paid, false);
    });
    return c.json({ ok: true }, 201);
  };
  r.post('/g/:token/debts/:ref/paid-by-upi', once, paidByUpi);
  r.post('/g/:token/debts/:ref/upi-claims', once, paidByUpi);

  /**
   * Public. Someone on the page marks the debt as paid, all of it or the part
   * in `{ amount }`, for money that went another way: cash, or UPI to the
   * person's phone number. It needs no UPI ID or Lightning address. `original`
   * goes with it when it was paid in another currency. It is settled at once,
   * outside the app; the person owed can undo it if it never arrived.
   * Returns 201 `{ ok: true }`.
   *   unknown group link                         → 404 not_found
   *   that debt is no longer owed                → 410 link_expired
   *   the person owed hasn't joined              → 409 conflict: nobody could undo it
   *   more than is owed, and not said to be all  → 409 conflict
   *   `original` isn't what `amount` comes to    → 400 invalid_input
   *   a Lightning payment for it is under way    → 409 conflict
   */
  r.post('/g/:token/debts/:ref/paid-another-way', once, async (c) => {
    const link = findLink(c.req.param('token'));
    const paid = await paidAsked(c);
    transaction(db, () => {
      const { g, debt } = findDebt(link, c.req.param('ref'));
      const payee = repo.member(debt.toMemberId)!;
      if (!payee.claimedByUserId) {
        throw new SattleError(
          'conflict',
          `${payee.displayName} hasn’t joined Sattle, so it can’t be marked from here. Settle with them directly.`
        );
      }
      sayPaid(g, debt, paid, true);
    });
    return c.json({ ok: true }, 201);
  });

  return r;
}

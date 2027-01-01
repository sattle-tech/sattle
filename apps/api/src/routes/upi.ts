/**
 * UPI: settling a rupee debt outside Lightning.
 *
 * Someone puts their UPI ID on their account. Whoever owes them is shown it,
 * pays from their own UPI app, and the debt is settled on their side's word
 * (/upi-payments). Sattle can't see the payment, since no bank or app tells a
 * third party that one person paid another, so nobody is asked to confirm
 * it: the group trusts each other's word, and a payment that never arrived
 * is undone (canUndo, POST /settlements/:id/undo).
 *
 * On Android the UPI app that was opened to pay hands back what happened, and
 * when it says the payment went through, the payer's phone reports that here
 * with the ids the app gave. The ids are kept so anyone can check the payment
 * against a statement.
 *
 * Where no app says anything (an iPhone, a browser, a UPI app that stayed
 * quiet) the payer is asked instead, and their yes comes through the same
 * route, marked as theirs, with the reference their UPI app showed if they
 * typed it in.
 *
 * The shared links can say a debt was paid too, by UPI or another way (cash,
 * UPI to a phone number): groupLinks.ts and payLinks.ts. That settles it the
 * same way, marked as coming from a link.
 *
 * A UPI ID often holds a phone number, so it isn't in the member list.
 * Someone who owes that person right now can read it, and so can whoever
 * holds one of their groups' shared links, for the debt they choose to pay
 * (see groupLinks.ts). That second part the person can turn off, for every
 * group they're in or for one.
 */

import { Hono } from 'hono';
import { z } from 'zod';

import {
  SattleError,
  UPI_CURRENCY,
  accountsOf,
  isHeldBy,
  parseUpiId,
  parseUpiReference,
  type Group,
  type Member,
  type UpiOnGroupLink,
  type UpiPayee,
  type UpiProfile,
  type UpiReceipt,
} from '@sattle/core';

import type { AppEnv, Ctx } from '../context';
import { transaction } from '../db';
import { minor, parse } from '../http';
import { idempotency } from '../middleware';
import { checkPayer, checkSettlement, debtsOf, inProgressFor, newSettlement, paidAlready } from '../settlementRules';
import type { WalletStore } from '../walletStore';

const UpiBody = z.object({ upiId: z.string().max(320) });

const OnLinksBody = z.object({ on: z.boolean() });

/** `null` is no choice for this group: it goes back to following the one for all of them. */
const OnOneLinkBody = z.object({ on: z.boolean().nullable() });

/** An id a UPI app handed back. Left out, not sent empty, when the app gave none. */
const ReceiptId = z.string().trim().min(1).max(64).optional();

/** What a payer's side says of a UPI payment that went through: what their app handed back, or what they typed. */
export const ReceiptBody = z.object({
  txnId: ReceiptId,
  approvalRef: ReceiptId,
  txnRef: ReceiptId,
  /** The payer said it went through themselves, since no app reported. */
  byPayer: z.boolean().optional(),
  /**
   * With that, the reference they typed in, if they gave one. Generous on length so one pasted
   * with spaces still reads; parseUpiReference is the real check. Sending one is saying `byPayer`.
   */
  reference: z.string().max(200).optional(),
  /**
   * The app it was paid in, as the phone names it. Only an Android phone knows. It is metadata,
   * so a long name is cut to length and a blank one is none: neither refuses a payment report.
   */
  paidWith: z
    .string()
    .optional()
    .transform((s) => s?.trim().slice(0, 64) || undefined),
});

/** The payments the payer's app knew of as they set out to pay (ReportUpiPaymentInput). */
export const Seen = z.array(z.string()).optional();

const PaymentBody = ReceiptBody.extend({ fromMemberId: z.string(), toMemberId: z.string(), amount: minor, seen: Seen });

/** That, as it's kept with the payment. 400 invalid_input for a reference that couldn't be one. */
export function readReceipt({ txnId, approvalRef, txnRef, byPayer, reference: typed, paidWith }: z.infer<typeof ReceiptBody>): UpiReceipt {
  let reference: string | undefined;
  // An empty box is no reference. Something in it has to be able to be one.
  if (typed?.trim()) {
    const parsed = parseUpiReference(typed);
    if (!parsed.ok) throw new SattleError('invalid_input', parsed.reason);
    reference = parsed.reference;
  }
  // Only what was given: an id the app left out isn't stored as an empty one.
  return {
    ...(txnId && { txnId }),
    ...(approvalRef && { approvalRef }),
    ...(txnRef && { txnRef }),
    ...((byPayer || reference) && { byPayer: true as const }),
    ...(reference && { reference }),
    ...(paidWith && { paidWith }),
  };
}

/**
 * The account a member is paid through by UPI: the first of theirs, if they
 * joined from more than one device, that has given a UPI ID.
 */
const upiAccountOf = (wallets: WalletStore, member: Member) => accountsOf(member).find((a) => wallets.upiId(a));

/** The UPI ID this member is paid at, if they've given one. A ghost has no account to have put one on. */
export const upiIdFor = (wallets: WalletStore, member: Member) => {
  const account = upiAccountOf(wallets, member);
  return account ? wallets.upiId(account) : undefined;
};

/** Whether this member has given a UPI ID to be paid at. */
export const takesUpi = (wallets: WalletStore, member: Member) => Boolean(upiIdFor(wallets, member));

/**
 * What applies to this member's group: what they chose for it, or else what
 * the account they're paid through chose for all its groups. Before any of
 * theirs has a UPI ID, the first account's.
 */
const upiOnLinkOf = (wallets: WalletStore, member: Member): UpiOnGroupLink => {
  const choice = wallets.upiOnLinkChoice(member.id);
  return { on: choice ?? wallets.upiOnLinks(upiAccountOf(wallets, member) ?? member.claimedByUserId!), choice };
};

/**
 * Whether this member can be paid by UPI from their group's shared link: they have an ID and haven't turned that off.
 * Whatever the group is kept in: the group's page turns a debt in anything else into rupees.
 */
export const takesUpiOnLinks = (wallets: WalletStore, member: Member) =>
  takesUpi(wallets, member) && upiOnLinkOf(wallets, member).on;

/**
 * Whether a pay link can offer UPI for a debt owed to this member: the group
 * is in rupees, and the above. A pay link asks for what is owed as it stands.
 */
export const upiOnLink = (wallets: WalletStore, g: Group, member: Member) =>
  g.currency === UPI_CURRENCY && takesUpiOnLinks(wallets, member);

/** The user's own UPI ID, or null, and whether shared links may show it: GET /me/upi, and part of GET /sync. */
export const upiProfileOf = (wallets: WalletStore, userId: string): UpiProfile => ({
  upiId: wallets.upiId(userId) ?? null,
  onGroupLinks: wallets.upiOnLinks(userId),
});

export function upiRoutes({ db, repo, wallets }: Ctx) {
  const r = new Hono<AppEnv>();
  const once = idempotency(db);

  const checkRupees = (g: Group) => {
    if (g.currency !== UPI_CURRENCY) throw new SattleError('invalid_input', 'UPI only works for a group in rupees.');
  };

  /** The payee's UPI ID, or 409 member_cannot_receive when they have none. */
  const upiIdOf = (payee: Member) => {
    const upiId = upiIdFor(wallets, payee);
    if (!upiId) throw new SattleError('member_cannot_receive', `${payee.displayName} hasn’t added a UPI ID.`);
    return upiId;
  };

  const profileOf = (userId: string): UpiProfile => upiProfileOf(wallets, userId);

  /** UpiProfile: the user's own UPI ID, or null, and whether shared links may show it. */
  r.get('/me/upi', (c) => c.json(profileOf(c.get('user').id)));

  /**
   * Always `[]`, for members only. Nothing makes a UPI claim any more, but app builds up to v0.2.9
   * read a group's claims, here and in /sync (GroupSnapshot.upiClaims), and crash without them.
   */
  r.get('/groups/:id/upi-claims', (c) => {
    repo.groupForUser(c.req.param('id'), c.get('user').id);
    return c.json([]);
  });

  /** Sets the user's own UPI ID, for every group they're in. 400 invalid_input when it isn't one. */
  r.put('/me/upi', async (c) => {
    const parsed = parseUpiId(parse(UpiBody, await c.req.json()).upiId);
    if (!parsed.ok) throw new SattleError('invalid_input', parsed.reason);
    wallets.setUpiId(c.get('user').id, parsed.upiId);
    return c.json(profileOf(c.get('user').id));
  });

  /**
   * Whether the user's groups' shared links may show their UPI ID, so anyone
   * holding one can pay them by UPI. It is on from the start, with nothing to
   * show until they give an ID; this is how they turn it off, or on again.
   */
  r.put('/me/upi/group-links', async (c) => {
    const user = c.get('user');
    const { on } = parse(OnLinksBody, await c.req.json());
    wallets.setUpiOnLinks(user.id, on);
    return c.json(profileOf(user.id));
  });

  /** UpiOnGroupLink: whether this group's shared link may show the user's UPI ID, and whether they chose that for it alone. */
  r.get('/me/upi/group-links/:groupId', (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('groupId'), user.id);
    return c.json(upiOnLinkOf(wallets, repo.memberForUser(g.id, user.id)!));
  });

  /**
   * The same choice for one group, which wins over the one for all of them:
   * off here while on everywhere else, or the other way round. `on: null`
   * goes back to following it. Returns UpiOnGroupLink. Like the one above it
   * is only a choice: the link offers UPI when they also have an ID.
   */
  r.put('/me/upi/group-links/:groupId', async (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('groupId'), user.id);
    const { on } = parse(OnOneLinkBody, await c.req.json());
    const me = repo.memberForUser(g.id, user.id)!;
    wallets.setUpiOnLinkChoice(me.id, on);
    return c.json(upiOnLinkOf(wallets, me));
  });

  /** Payments already settled to it stay settled. */
  r.delete('/me/upi', (c) => {
    wallets.setUpiId(c.get('user').id, null);
    return c.json(profileOf(c.get('user').id));
  });

  /**
   * UpiPayee: where to pay this member over UPI. For someone who owes them.
   *   the group isn't in rupees        → 400 invalid_input
   *   the caller owes them nothing     → 409 conflict
   *   they haven't given a UPI ID      → 409 member_cannot_receive
   */
  r.get('/groups/:id/members/:memberId/upi', (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('id'), user.id);
    const payee = repo.member(c.req.param('memberId'));
    if (!payee || payee.groupId !== g.id) throw new SattleError('not_found', 'That member isn’t in this group.');
    checkRupees(g);
    const me = repo.memberForUser(g.id, user.id)!;
    if (!debtsOf(repo, g).some((d) => d.fromMemberId === me.id && d.toMemberId === payee.id)) {
      throw new SattleError('conflict', `You don’t owe ${payee.displayName} anything right now.`);
    }
    const body: UpiPayee = { upiId: upiIdOf(payee), name: payee.displayName };
    return c.json(body);
  });

  /**
   * The payer's side says a UPI payment went through. Either their UPI app
   * said so, and their phone reports it with the ids the app handed back, or
   * no app said anything and the payer says so themselves (`byPayer`), with
   * the `reference` their UPI app showed them if they have it. Either way
   * the phone may name the app it was paid in (`paidWith`). The debt is
   * settled straight away: 201 Settlement, `manually_confirmed`, rail `upi`,
   * with what was given as `upi` and the payer as the one whose word it was.
   * Nothing is asked of the person owed, who can undo it if it never arrived.
   *
   * With `seen`, it's recorded even when less is owed by now than was paid,
   * or the payee has no UPI ID any more, and what's over is owed back. If it
   * has been marked settled meanwhile, that's this payment: only what's left
   * of it is recorded, and with nothing left the answer is the Settlement
   * there is (200).
   *   a reference that couldn't be one                 → 400 invalid_input
   *   not the payer, or, without `seen`, more than is
   *   owed or nothing owed                             → as for any payment
   *   the group isn't in rupees                        → 400 invalid_input
   *   without `seen`, the payee hasn't given a UPI ID  → 409 member_cannot_receive
   *   without `seen`, a Lightning payment for it is
   *   under way                                        → 409 conflict
   */
  r.post('/groups/:id/upi-payments', once, async (c) => {
    const user = c.get('user');
    const g = repo.groupForUser(c.req.param('id'), user.id);
    const { fromMemberId, toMemberId, amount, seen, ...said } = parse(PaymentBody, await c.req.json());
    const body = { fromMemberId, toMemberId, amount };
    const upi = readReceipt(said);

    const { settlement, made } = transaction(db, () => {
      const left = seen ? paidAlready(repo, g, body, seen) : { amount, already: [] };
      const payee = seen ? repo.member(toMemberId)! : checkSettlement(repo, g, body);
      checkPayer(repo, body, user.id);
      checkRupees(g);
      // They had one when it was paid: it can have gone since, or been the account's of someone who has left the name.
      if (!seen) upiIdOf(payee);
      if (left.amount === 0) return { settlement: left.already.at(-1)!, made: false };
      // Both can be paid, and then what's over is owed back. Refused, this one would be owed still, and paid again.
      if (!seen && inProgressFor(repo, g, body)) {
        throw new SattleError('conflict', 'A payment for this is already in progress. Wait for it to finish.');
      }
      const settlement = repo.insertSettlement({
        ...newSettlement(g, { ...body, amount: left.amount }, 'upi', 'manually_confirmed'),
        note: 'Paid by UPI',
        recordedByMemberId: body.fromMemberId,
        upi,
      });
      return { settlement, made: true };
    });
    return c.json(settlement, made ? 201 : 200);
  });

  return r;
}

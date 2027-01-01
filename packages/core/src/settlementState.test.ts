import { describe, expect, it } from 'vitest';

import { canUndo, isInProgress, leftToRecord, liveInvoiceFor, paymentsFor } from './settlementState';
import type { Member, Quote, Settlement, SettlementStatus } from './types';

const quote = (expiresInMs: number): Quote => ({
  amountFiat: 1000,
  currency: 'INR',
  amountSat: 111,
  feeSat: 1,
  rateFiatPerBtc: 9_000_000,
  expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
});

describe('isInProgress', () => {
  it('is true until a payment reaches an end state', () => {
    const states: Array<[SettlementStatus, boolean]> = [
      ['created', true],
      ['awaiting_payment', true],
      ['in_flight', true],
      ['confirmed', false],
      ['manually_confirmed', false],
      ['failed', false],
      ['expired', false],
    ];
    for (const [status, expected] of states) expect([status, isInProgress({ status })]).toEqual([status, expected]);
  });

  it('stops counting an invoice once its quote has lapsed, even before the server marks it expired', () => {
    expect(isInProgress({ status: 'awaiting_payment', quote: quote(60_000) })).toBe(true);
    expect(isInProgress({ status: 'awaiting_payment', quote: quote(-1_000) })).toBe(false);
    // Money already moving isn't abandoned because the quote ran out.
    expect(isInProgress({ status: 'in_flight', quote: quote(-1_000) })).toBe(true);
  });
});

describe('liveInvoiceFor', () => {
  const debt = { fromMemberId: 'm-om', toMemberId: 'm-yash', amount: 1000 };
  const settlement = (over: Partial<Settlement>): Settlement => ({
    id: 's-1',
    groupId: 'g-1',
    ...debt,
    currency: 'INR',
    rail: 'invoice',
    status: 'awaiting_payment',
    quote: quote(60_000),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  });

  it('finds the invoice still out for the debt, whether or not it has been minted yet', () => {
    const out = settlement({});
    expect(liveInvoiceFor([settlement({ id: 's-0', status: 'expired' }), out], debt)).toBe(out);
    const minting = settlement({ status: 'created', quote: undefined });
    expect(liveInvoiceFor([minting], debt)).toBe(minting);
  });

  it('passes over one that has lapsed or finished, so a new one is asked for', () => {
    expect(liveInvoiceFor([settlement({ quote: quote(-1_000) })], debt)).toBeUndefined();
    expect(liveInvoiceFor([settlement({ status: 'confirmed' })], debt)).toBeUndefined();
    expect(liveInvoiceFor([settlement({ status: 'failed' })], debt)).toBeUndefined();
  });

  it('passes over another pair’s, the other direction, and a payment that isn’t an invoice', () => {
    expect(liveInvoiceFor([settlement({ toMemberId: 'm-priya' })], debt)).toBeUndefined();
    expect(liveInvoiceFor([settlement({ fromMemberId: 'm-yash', toMemberId: 'm-om' })], debt)).toBeUndefined();
    expect(liveInvoiceFor([settlement({ rail: 'in_app', status: 'in_flight' })], debt)).toBeUndefined();
  });

  it('passes over one for a different amount: the debt has changed since', () => {
    expect(liveInvoiceFor([settlement({ amount: 600 })], debt)).toBeUndefined();
  });
});

describe('canUndo', () => {
  const member = (id: string, userId?: string): Member => ({
    id,
    groupId: 'g',
    displayName: id,
    status: userId ? 'joined' : 'ghost',
    ...(userId && { claimedByUserId: userId }),
  });
  const members = [member('payer', 'u-payer'), member('payee', 'u-payee'), member('marker', 'u-marker'), member('other', 'u-other')];
  const marked = { status: 'manually_confirmed' as const, fromMemberId: 'payer', toMemberId: 'payee', recordedByMemberId: 'marker' };

  it('is for the payer, the person owed, and whoever marked it', () => {
    for (const user of ['u-payer', 'u-payee', 'u-marker']) expect([user, canUndo(marked, members, user)]).toEqual([user, true]);
    expect(canUndo(marked, members, 'u-other')).toBe(false);
    expect(canUndo({ ...marked, recordedByMemberId: undefined }, members, 'u-marker')).toBe(false);
  });

  it('is only for a payment settled on someone’s word, and only once', () => {
    for (const status of ['confirmed', 'created', 'awaiting_payment', 'in_flight', 'failed', 'expired', 'undone'] as const) {
      expect([status, canUndo({ ...marked, status }, members, 'u-payee')]).toEqual([status, false]);
    }
  });
});

describe('leftToRecord', () => {
  const paid = { fromMemberId: 'm-om', toMemberId: 'm-aman', amount: 500 };
  let n = 0;
  const made = (over: Partial<Settlement> = {}): Settlement => ({
    id: `s-${++n}`,
    groupId: 'g',
    fromMemberId: 'm-om',
    toMemberId: 'm-aman',
    amount: 500,
    currency: 'INR',
    rail: 'manual',
    status: 'manually_confirmed',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  });

  it('is all of it, whatever was paid before', () => {
    const before = [made(), made({ status: 'undone' })];
    expect(leftToRecord(before, paid, paymentsFor(before, paid))).toEqual({ amount: 500, already: [] });
  });

  it('is what’s left once it has been marked settled meanwhile, and never less than nothing', () => {
    const before = made();
    const seen = paymentsFor([before], paid);
    const part = made({ amount: 200 });
    expect(leftToRecord([before, part], paid, seen)).toEqual({ amount: 300, already: [part] });
    const more = made({ amount: 900 });
    expect(leftToRecord([before, more], paid, seen)).toEqual({ amount: 0, already: [more] });
  });

  it('isn’t changed by what never counted, went another way, or was money of its own', () => {
    const others = [
      made({ status: 'undone' }),
      made({ status: 'expired', rail: 'invoice' }),
      made({ fromMemberId: 'm-aman', toMemberId: 'm-om' }),
      made({ toMemberId: 'm-bob' }),
      // By Lightning it reached them: they've been paid twice.
      made({ status: 'confirmed', rail: 'invoice' }),
    ];
    expect(leftToRecord(others, paid, [])).toEqual({ amount: 500, already: [] });
  });

  it('takes what the other one paid by UPI for a payment of its own, with what was taken off it', () => {
    // Om is paying, and this is what Aman owes him, taken off that.
    const back = { fromMemberId: 'm-aman', toMemberId: 'm-om', amount: 300 };
    const went = { fromMemberId: 'm-aman', toMemberId: 'm-om', amount: 300 };
    const amans = made({ ...went, rail: 'upi', recordedByMemberId: 'm-aman' });
    expect(leftToRecord([amans], back, [], 'm-om')).toEqual({ amount: 300, already: [] });
    // Marked, by either of them, it's this payment.
    const marked = made({ ...went, recordedByMemberId: 'm-aman' });
    expect(leftToRecord([marked], back, [], 'm-om')).toEqual({ amount: 0, already: [marked] });

    // What Om owes, which Aman took off a payment of his own in another group.
    const off = made({ batchId: 'b', recordedByMemberId: 'm-aman' });
    const inAnother = (over: Partial<Settlement>) => made({ groupId: 'g2', fromMemberId: 'm2-aman', toMemberId: 'm2-om', batchId: 'b', ...over });
    expect(leftToRecord([off, inAnother({ rail: 'upi' })], paid, [])).toEqual({ amount: 500, already: [] });
    // Aman marking everything settled, having had the money, is this payment.
    expect(leftToRecord([off, inAnother({ rail: 'manual' })], paid, [])).toEqual({ amount: 0, already: [off] });
    // And so is the same one said from another device of Om's, with what was taken off it.
    const taken = made({ ...went, batchId: 'c', recordedByMemberId: 'm-om' });
    const said = made({ batchId: 'c', rail: 'upi', recordedByMemberId: 'm-om' });
    expect(leftToRecord([taken, said], back, [], 'm-om')).toEqual({ amount: 0, already: [taken] });
    expect(leftToRecord([taken, said], paid, [])).toEqual({ amount: 0, already: [said] });
  });
});

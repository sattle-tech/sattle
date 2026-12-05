import { describe, expect, it } from 'vitest';

import type { Settlement } from '@sattle/core';

import { MockClient } from './MockClient';

const client = () => new MockClient({ latencyMs: 0 });

/** What Yash, the mock's one user, owes Om in the demo's Goa trip. */
const yashOwesOm = async (c: MockClient) =>
  (await c.getDebts('g-goa')).find((d) => d.fromMemberId === 'm-goa-yash' && d.toMemberId === 'm-goa-om');

describe('MockClient: undoing a payment', () => {
  it('lets the payer undo one they said they made, so it is owed again, and keeps both in the history', async () => {
    const c = client();
    const debt = (await yashOwesOm(c))!;
    const { groupId, fromMemberId, toMemberId, amount } = debt;
    const paid = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount, byPayer: true });
    expect(await yashOwesOm(c)).toBeUndefined();

    const undone = await c.undoSettlement(paid.id);
    expect(undone).toMatchObject({ id: paid.id, status: 'undone', undone: { byMemberId: 'm-goa-yash' } });
    // When it was paid stays when it was paid.
    expect(undone.updatedAt).toBe(paid.updatedAt);
    expect((await yashOwesOm(c))?.amount).toBe(amount);

    const [undoing, payment] = await c.getHistory('g-goa');
    expect(undoing).toMatchObject({ kind: 'settlement_undone', byMemberId: 'm-goa-yash', at: undone.undone!.at, settlement: { id: paid.id } });
    expect(payment).toMatchObject({ kind: 'settled', at: paid.updatedAt, settlement: { id: paid.id, status: 'undone' } });
  });

  it('does nothing more when it is undone again', async () => {
    const c = client();
    const { groupId, fromMemberId, toMemberId, amount } = (await yashOwesOm(c))!;
    const paid = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount, byPayer: true });
    const first = await c.undoSettlement(paid.id);
    expect(await c.undoSettlement(paid.id)).toEqual(first);
    expect((await c.getHistory('g-goa')).filter((e) => e.kind === 'settlement_undone')).toHaveLength(1);
  });

  it('lets the person owed undo what a shared link said was paid another way', async () => {
    const c = client();
    const fromPriya = async () => (await c.getGroupGuestView('demo-group')).debts.find((d) => d.from === 'Priya');
    const debt = (await fromPriya())!;
    await c.markPaidFromGroupLink('demo-group', debt.ref);
    expect(await fromPriya()).toBeUndefined();

    // Yash is the one owed.
    const said = (await c.getSettlements('g-flat')).find((x) => x.viaLink)!;
    expect(await c.undoSettlement(said.id)).toMatchObject({ status: 'undone', undone: { byMemberId: 'm-flat-yash' } });
    expect((await fromPriya())?.amount).toBe(debt.amount);
  });

  it('lets whoever marked it settled undo it, between two other people', async () => {
    const c = client();
    const debt = (await c.getDebts('g-goa')).find((d) => d.fromMemberId === 'm-goa-priya' && d.toMemberId === 'm-goa-aman')!;
    const marked = await c.markSettledManually({ ...debt, note: 'cash' });
    expect(marked.recordedByMemberId).toBe('m-goa-yash');

    expect(await c.undoSettlement(marked.id)).toMatchObject({ status: 'undone' });
    expect((await c.getDebts('g-goa')).find((d) => d.fromMemberId === 'm-goa-priya' && d.toMemberId === 'm-goa-aman')?.amount).toBe(
      debt.amount
    );
  });

  it('won’t let anyone else undo it', async () => {
    const c = client();
    // Each debt as it is, so Priya owes Om for this alone.
    await c.setSimplifyDebts('g-goa', false);
    await c.addExpense({
      groupId: 'g-goa',
      description: 'Ferry',
      amount: 1000,
      paidByMemberId: 'm-goa-om',
      splitMode: 'exact',
      parts: [{ memberId: 'm-goa-priya', amount: 1000 }],
    });
    const link = await c.createGroupLink('g-goa');
    const debt = (await c.getGroupGuestView(link.token)).debts.find((d) => d.from === 'Priya' && d.to === 'Om')!;
    await c.markPaidFromGroupLink(link.token, debt.ref);

    // Said on the link, between Priya and Om: Yash is neither, and didn't mark it.
    const said = (await c.getSettlements('g-goa')).find((x) => x.viaLink)!;
    await expect(c.undoSettlement(said.id)).rejects.toMatchObject({ code: 'invalid_input', message: 'Only Priya or Om can undo this.' });
    expect((await c.getSettlement(said.id)).status).toBe('manually_confirmed');
  });

  it('won’t undo a Lightning payment, paid or still under way', async () => {
    const c = new MockClient({ latencyMs: 0, settleDelayMs: 1 });
    // The demo's invoice, out for what Om owes Yash in Flat 4B.
    await expect(c.undoSettlement('demo')).rejects.toMatchObject({ code: 'conflict' });

    const { groupId, fromMemberId, toMemberId, amount } = (await yashOwesOm(c))!;
    const started = await c.createSettlement({ groupId, fromMemberId, toMemberId, amount, rail: 'invoice' });
    // The mock's wallet pays on its own; wait for it to say so.
    const paid = await new Promise<Settlement>((done) => {
      const stop = c.onSettlementUpdate(started.id, (s) => {
        if (s.status !== 'confirmed') return;
        stop();
        done(s);
      });
    });
    await expect(c.undoSettlement(paid.id)).rejects.toMatchObject({ code: 'conflict' });
    expect(await yashOwesOm(c)).toBeUndefined();
  });
});

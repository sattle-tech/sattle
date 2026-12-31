import { describe, expect, it } from 'vitest';

import { MockClient } from './MockClient';

const client = () => new MockClient({ latencyMs: 0 });

/** In the demo's Goa trip Yash, the mock's one user, owes Om, who takes UPI. */
const yashOwesOm = async (c: MockClient) =>
  (await c.getDebts('g-goa')).find((d) => d.fromMemberId === 'm-goa-yash' && d.toMemberId === 'm-goa-om')!;

describe('MockClient UPI', () => {
  it('keeps the user’s own UPI ID, and turns away what isn’t one', async () => {
    const c = client();
    expect(await c.getUpiId()).toEqual({ upiId: null, onGroupLinks: true });
    expect(await c.setUpiId(' Yash@OkAxis ')).toEqual({ upiId: 'yash@okaxis', onGroupLinks: true });
    expect(await c.getUpiId()).toEqual({ upiId: 'yash@okaxis', onGroupLinks: true });
    await expect(c.setUpiId('yash@walletofsatoshi.com')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await c.clearUpiId()).toEqual({ upiId: null, onGroupLinks: true });
  });

  it('says who takes UPI in the member list, and gives the ID only to someone who owes them', async () => {
    const c = client();
    const members = await c.getMembers('g-goa');
    expect(members.filter((m) => m.upi).map((m) => m.id)).toEqual(['m-goa-om']);
    expect(JSON.stringify(members)).not.toContain('okhdfcbank');

    expect(await c.getUpiPayee('g-goa', 'm-goa-om')).toEqual({ upiId: 'om@okhdfcbank', name: 'Om' });
    await expect(c.getUpiPayee('g-goa', 'm-goa-yash')).rejects.toMatchObject({ code: 'conflict' });
  });

  it('won’t start a direct payment on the UPI rail', async () => {
    const c = client();
    const debt = await yashOwesOm(c);
    await expect(
      c.createSettlement({ groupId: 'g-goa', fromMemberId: debt.fromMemberId, toMemberId: debt.toMemberId, amount: debt.amount, rail: 'upi' })
    ).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('MockClient: a pay link paid by UPI', () => {
  /**
   * Priya owes Yash ₹1,200 in Flat 4B. Not Om's debt: the seeded demo invoice
   * is out for that one. The link is the one the group's page hands out for it.
   */
  const linkToPriya = async (c: MockClient) => {
    const debt = (await c.getDebts('g-flat')).find((d) => d.fromMemberId === 'm-flat-priya' && d.toMemberId === 'm-flat-yash')!;
    const ref = (await c.getGroupGuestView('demo-group')).debts.find((d) => d.from === 'Priya' && d.to === 'Yash')!.ref;
    const { token } = await c.payFromGroupLink('demo-group', ref);
    const { groupId, fromMemberId, toMemberId, amount } = debt;
    return { token, groupId, fromMemberId, toMemberId, amount };
  };

  it('opens straight on an invoice while Lightning is the only way to pay it', async () => {
    const c = client();
    const { token, amount } = await linkToPriya(c);
    const view = await c.openPayLink(token);
    expect(view).toMatchObject({ amount, currency: 'INR', payable: true });
    expect(view.upi).toBeUndefined();
    expect(view.settlement).toBeDefined();
  });

  it('asks which way once the person owed takes UPI too, and mints only when Lightning is chosen', async () => {
    const c = client();
    await c.setUpiId('yash@okaxis');
    const { token } = await linkToPriya(c);

    const asked = await c.openPayLink(token);
    expect(asked).toMatchObject({ payable: true, upi: true });
    expect(asked.settlement).toBeUndefined();
    expect(await c.getPayLinkUpi(token)).toEqual({ upiId: 'yash@okaxis', name: 'Yash' });

    expect((await c.openPayLink(token, 'lightning')).settlement).toBeDefined();
    // With that invoice out, UPI waits: the two together could pay it twice.
    await expect(c.payLinkPaidByUpi(token)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('settles at once when the page says it was paid, and shows the link paid', async () => {
    const c = client();
    await c.setUpiId('yash@okaxis');
    const { token, amount } = await linkToPriya(c);

    const paid = await c.payLinkPaidByUpi(token);
    expect(paid.settlement).toMatchObject({ amount, status: 'manually_confirmed' });
    const settled = (await c.getSettlements('g-flat')).find((x) => x.id === paid.settlement!.id)!;
    expect(settled).toMatchObject({ rail: 'upi', note: 'Paid by UPI', viaLink: true, fromMemberId: 'm-flat-priya', toMemberId: 'm-flat-yash' });
    expect(settled.recordedByMemberId).toBeUndefined();
    expect((await c.getDebts('g-flat')).some((d) => d.fromMemberId === 'm-flat-priya')).toBe(false);

    // A link pays once: nothing is minted for it now, and saying it again is too late.
    expect((await c.openPayLink(token, 'lightning')).settlement).toMatchObject({ id: settled.id, status: 'manually_confirmed' });
    await expect(c.payLinkPaidByUpi(token)).rejects.toMatchObject({ code: 'link_expired' });
  });

  it('can be paid again once the person owed undoes a UPI payment said on it', async () => {
    const c = client();
    await c.setUpiId('yash@okaxis');
    const { token, amount } = await linkToPriya(c);
    const paid = await c.payLinkPaidByUpi(token);

    // Yash, the one here, is the person owed.
    expect(await c.undoSettlement(paid.settlement!.id)).toMatchObject({ status: 'undone', undone: { byMemberId: 'm-flat-yash' } });
    const reopened = await c.getGuestView(token);
    expect(reopened).toMatchObject({ amount, upi: true });
    expect(reopened.settlement).toBeUndefined();
    expect((await c.getDebts('g-flat')).find((d) => d.fromMemberId === 'm-flat-priya')?.amount).toBe(amount);

    const again = await c.payLinkPaidByUpi(token);
    expect(again.settlement).toMatchObject({ status: 'manually_confirmed' });
    expect(again.settlement!.id).not.toBe(paid.settlement!.id);
  });

  it('shows the link settled once the person owed marks it settled', async () => {
    const c = client();
    await c.setUpiId('yash@okaxis');
    const { token, groupId, fromMemberId, toMemberId, amount } = await linkToPriya(c);

    await c.markSettledManually({ groupId, fromMemberId, toMemberId, amount, note: 'cash' });
    const view = await c.getGuestView(token);
    expect(view.settlement).toMatchObject({ amount, status: 'manually_confirmed' });
    expect((await c.openPayLink(token)).settlement?.status).toBe('manually_confirmed');
    await expect(c.payLinkPaidByUpi(token)).rejects.toMatchObject({ code: 'link_expired' });
  });

  it('won’t be marked settled while an invoice for it can still be paid', async () => {
    const c = client();
    const { token, groupId, fromMemberId, toMemberId, amount } = await linkToPriya(c);
    expect((await c.openPayLink(token)).settlement).toBeDefined();
    await expect(c.markSettledManually({ groupId, fromMemberId, toMemberId, amount })).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('doesn’t offer UPI once it is turned off for shared links', async () => {
    const c = client();
    await c.setUpiId('yash@okaxis');
    await c.setUpiOnGroupLinks(false);
    const { token } = await linkToPriya(c);

    const view = await c.openPayLink(token);
    expect(view.upi).toBeUndefined();
    expect(view.settlement).toBeDefined();
    await expect(c.getPayLinkUpi(token)).rejects.toMatchObject({ code: 'member_cannot_receive' });
  });
});

describe('MockClient: a UPI payment the payer’s UPI app reported', () => {
  it('settles the debt on the spot, keeps the ids the app gave, and shows them in the history', async () => {
    const c = client();
    const debt = await yashOwesOm(c);
    const { groupId, fromMemberId, toMemberId, amount } = debt;

    const paid = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount, txnId: 'AXI8f2c9d', approvalRef: '412345678901', txnRef: '  ' });
    expect(paid).toMatchObject({ rail: 'upi', status: 'manually_confirmed', amount, note: 'Paid by UPI', recordedByMemberId: 'm-goa-yash' });
    // The link's own reference came back blank, so it isn't kept.
    expect(paid.upi).toEqual({ txnId: 'AXI8f2c9d', approvalRef: '412345678901' });

    expect(await yashOwesOm(c)).toBeUndefined();
    expect((await c.getHistory('g-goa'))[0]).toMatchObject({ kind: 'settled', byMemberId: 'm-goa-yash', settlement: { id: paid.id, upi: paid.upi } });
  });

  it('settles the same way on the payer’s own word, with the reference they typed in', async () => {
    const c = client();
    const { groupId, fromMemberId, toMemberId, amount } = await yashOwesOm(c);

    // What couldn't be a reference settles nothing.
    await expect(c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount, reference: 'it went through' })).rejects.toMatchObject({
      code: 'invalid_input',
    });
    expect((await yashOwesOm(c)).amount).toBe(amount);

    // Yes with nothing typed: his word alone, kept as that.
    const bare = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount: 100, byPayer: true, reference: '  ' });
    expect(bare.upi).toEqual({ byPayer: true });

    const paid = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount: amount - 100, byPayer: true, reference: ' 4123 4567 8901 ' });
    expect(paid).toMatchObject({ rail: 'upi', status: 'manually_confirmed', recordedByMemberId: 'm-goa-yash' });
    expect(paid.upi).toEqual({ byPayer: true, reference: '412345678901' });
    expect(await yashOwesOm(c)).toBeUndefined();
  });

  it('keeps which app it was paid in, when the phone names one', async () => {
    const c = client();
    const { groupId, fromMemberId, toMemberId, amount } = await yashOwesOm(c);
    const byApp = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount: 100, txnId: 'AXI1', paidWith: 'CRED' });
    expect(byApp.upi).toEqual({ txnId: 'AXI1', paidWith: 'CRED' });
    // By hand, in an app opened plain: no ids and no reference, but still the app.
    const byHand = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount: amount - 100, byPayer: true, paidWith: ' Google Pay ' });
    expect(byHand.upi).toEqual({ byPayer: true, paidWith: 'Google Pay' });
    expect(await yashOwesOm(c)).toBeUndefined();
  });

  it('is kept once, whatever is owed by now, when it says what it knew of', async () => {
    const c = client();
    const { groupId, fromMemberId, toMemberId, amount } = await yashOwesOm(c);
    const seen = (await c.getSettlements(groupId)).map((s) => s.id);
    const marked = await c.markSettledManually({ groupId, fromMemberId, toMemberId, amount });
    expect(await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount, byPayer: true, seen })).toEqual(marked);
    expect(await yashOwesOm(c)).toBeUndefined();

    // Known of, so this is another payment: he's owed it back.
    const again = await c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount, byPayer: true, seen: [...seen, marked.id] });
    expect(again).toMatchObject({ rail: 'upi', amount });
  });

  it('refuses more than is owed, and someone with no UPI ID to have been paid at', async () => {
    const c = client();
    const { groupId, fromMemberId, toMemberId, amount } = await yashOwesOm(c);
    await expect(c.reportUpiPayment({ groupId, fromMemberId, toMemberId, amount: amount + 1, txnId: 'AXI1' })).rejects.toMatchObject({ code: 'conflict' });
    expect((await yashOwesOm(c)).amount).toBe(amount);

    // Aman is owed too, and has no UPI ID to have been paid at.
    const toAman = (await c.getDebts('g-goa')).find((d) => d.fromMemberId === 'm-goa-yash' && d.toMemberId === 'm-goa-aman')!;
    await expect(
      c.reportUpiPayment({ groupId, fromMemberId, toMemberId: 'm-goa-aman', amount: toAman.amount, txnId: 'AXI2' })
    ).rejects.toMatchObject({ code: 'member_cannot_receive' });
  });
});

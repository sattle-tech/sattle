import { describe, expect, it } from 'vitest';

import { convertForeign, payInstead, type Settlement } from '@sattle/core';
import { MockClient } from './MockClient';

/** A group kept in bitcoin: Yash, the mock's one user, and Dev, who paid 21,000 sats for both. */
async function meetup() {
  const c = new MockClient({ latencyMs: 0, settleDelayMs: 0 });
  const group = await c.createGroup({ name: 'Meetup', currency: 'btc', memberNames: ['Dev'] });
  const [yash, dev] = group.memberIds;
  const spend = (parts: Array<{ memberId: string; amount: number }>) =>
    c.addExpense({ groupId: group.id, description: 'Pizza', amount: 21_000, paidByMemberId: dev, splitMode: 'exact', parts });
  return { c, group, yash, dev, spend };
}

describe('MockClient and a group kept in bitcoin', () => {
  it('counts the group in sats, and says so when a split doesn’t add up', async () => {
    const { c, group, yash, dev, spend } = await meetup();
    expect(group.currency).toBe('BTC');

    await expect(
      spend([
        { memberId: yash, amount: 10_000 },
        { memberId: dev, amount: 10_000 },
      ])
    ).rejects.toThrow('Exact amounts add up to 20,000 sats, not 21,000 sats.');

    await spend([
      { memberId: yash, amount: 11_000 },
      { memberId: dev, amount: 10_000 },
    ]);
    expect(await c.getDebts(group.id)).toEqual([
      expect.objectContaining({ fromMemberId: yash, toMemberId: dev, amount: 11_000 }),
    ]);
  });

  it('asks for the sats owed, with no rate between them', async () => {
    const { c, group, yash, dev, spend } = await meetup();
    await spend([
      { memberId: yash, amount: 11_000 },
      { memberId: dev, amount: 10_000 },
    ]);
    await c.setMemberPayoutAddress(dev, 'dev@walletofsatoshi.com');

    const created = await c.createSettlement({
      groupId: group.id,
      fromMemberId: yash,
      toMemberId: dev,
      amount: 11_000,
      rail: 'lightning_address',
    });
    const quoted = await new Promise<Settlement>((resolve) => {
      const stop = c.onSettlementUpdate(created.id, (s) => {
        if (!s.quote) return;
        stop();
        resolve(s);
      });
    });

    expect(quoted.currency).toBe('BTC');
    // At the mock's rupee rate, 11,000 read as paise would have come to 1,222 sats.
    expect(quoted.quote).toMatchObject({ amountFiat: 11_000, amountSat: 11_000, rateFiatPerBtc: 1 });
    // The mock simulates, and the quote still says so.
    expect(quoted.quote?.rateSource).toEqual({ kind: 'demo' });
  });
});

/** A group kept in dollars: Yash, and Dev, who has a Lightning address and paid $42 for both. Yash owes Dev $21. */
async function nyc() {
  const c = new MockClient({ latencyMs: 0, settleDelayMs: 0 });
  const group = await c.createGroup({ name: 'NYC', currency: 'usd', memberNames: ['Dev'] });
  const [yash, dev] = group.memberIds;
  await c.addExpense({
    groupId: group.id,
    description: 'Pizza',
    amount: 4_200,
    paidByMemberId: dev,
    splitMode: 'equal',
    parts: [{ memberId: yash }, { memberId: dev }],
  });
  await c.setMemberPayoutAddress(dev, 'dev@walletofsatoshi.com');
  const owed = { groupId: group.id, fromMemberId: yash, toMemberId: dev, amount: 2_100 };
  return { c, group, yash, dev, owed };
}

describe('MockClient and a group kept in dollars', () => {
  it('counts the group in cents', async () => {
    const { c, group, owed } = await nyc();
    expect(group.currency).toBe('USD');
    expect(await c.getDebts(group.id)).toEqual([expect.objectContaining(owed)]);
  });

  it('pays it over Lightning, in sats at a dollar’s price, as the server does', async () => {
    const { c, owed } = await nyc();
    const { id } = await c.createSettlement({ ...owed, rail: 'invoice' });
    await expect.poll(async () => (await c.getSettlement(id)).quote).toMatchObject({ currency: 'USD', amountFiat: 2_100, amountSat: 21_840 });
  });

  it('keeps what was paid when it’s marked settled in another currency', async () => {
    const { c, group, owed } = await nyc();
    const { rate } = await c.getConversionRate('INR', 'USD');
    const original = payInstead(owed.amount, 'INR', rate);
    expect(original.amount).toBe(1_965_59);
    await expect(c.markSettledManually({ ...owed, original: { ...original, amount: 1 } })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await c.markSettledManually({ ...owed, original })).toMatchObject({ amount: 2_100, original });
    expect(await c.getDebts(group.id)).toEqual([]);
  });

  it('is settled by marking it, at once', async () => {
    const { c, group, owed } = await nyc();
    const s = await c.markSettledManually({ ...owed, note: 'Settled outside the app' });
    expect(s).toMatchObject({ rail: 'manual', status: 'manually_confirmed', currency: 'USD' });
    expect(await c.getDebts(group.id)).toEqual([]);
  });

  it('can be paid from the group’s link, by UPI in rupees too once the person owed takes it', async () => {
    const { c, group } = await nyc();
    const { token } = await c.createGroupLink(group.id);
    const [debt] = (await c.getGroupGuestView(token)).debts;
    expect(debt.payable).toBe(true);
    expect(debt.upi).toBeUndefined();
    expect((await c.payFromGroupLink(token, debt.ref)).token).toBeTruthy();

    // Dev's debt to Yash, who is the one with a UPI ID here.
    const [yash, dev] = group.memberIds;
    await c.setUpiId('yash@okaxis');
    await c.addExpense({
      groupId: group.id, description: 'Hotel', amount: 10_000, paidByMemberId: yash,
      splitMode: 'equal', parts: [{ memberId: yash }, { memberId: dev }],
    });
    const [owed] = (await c.getGroupGuestView(token)).debts;
    expect(owed).toMatchObject({ amount: 2_900, upiInRupees: true });
    expect(owed.upi).toBeUndefined();
    const { rate } = await c.getConversionRate('INR', 'USD');
    const original = payInstead(owed.amount, 'INR', rate);
    await expect(c.groupLinkPaidByUpi(token, owed.ref)).rejects.toMatchObject({ code: 'invalid_input' });
    await c.groupLinkPaidByUpi(token, owed.ref, { amount: owed.amount, original });
    expect(await c.getDebts(group.id)).toEqual([]);
  });
});

describe('MockClient and an expense paid in another currency', () => {
  it('converts it, keeps both, and drops what was paid once it’s changed back', async () => {
    const c = new MockClient({ latencyMs: 0, settleDelayMs: 0 });
    const group = await c.createGroup({ name: 'Muscat', currency: 'INR', memberNames: ['Dev'] });
    const [yash, dev] = group.memberIds;
    const { rate } = await c.getConversionRate('OMR', 'INR');
    const original = { currency: 'OMR', amount: 765, rate };
    const input = {
      groupId: group.id, description: 'Karak', amount: convertForeign(original), paidByMemberId: yash,
      splitMode: 'equal' as const, parts: [{ memberId: yash }, { memberId: dev }],
    };
    const added = await c.addExpense({ ...input, original });
    // ₹93.60 / 0.3845 is ₹243.43 a rial.
    expect(added).toMatchObject({ amount: 186_23, original });
    await expect(c.addExpense({ ...input, amount: 1, original })).rejects.toMatchObject({ code: 'invalid_expense' });
    expect((await c.updateExpense(added.id, input)).original).toBeUndefined();
  });
});

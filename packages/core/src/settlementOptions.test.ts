import { describe, expect, it } from 'vitest';

import { canReceive, payWays, resolveSettlementOptions } from './settlementOptions';
import type { Member } from './types';

const member = (over: Partial<Member>): Member => ({
  id: 'm-1',
  groupId: 'g-1',
  displayName: 'Aman',
  status: 'ghost',
  ...over,
});

const ghost = member({});
const ghostWithAddress = member({ lightningAddress: 'aman@walletofsatoshi.com' });
const joined = member({ status: 'joined', claimedByUserId: 'u-aman' });
const linked = member({ status: 'nwc_linked', claimedByUserId: 'u-aman' });
/** Joined with no wallet, but the server can pay them: their own Lightning address. */
const joinedWithAddress = member({ status: 'joined', claimedByUserId: 'u-aman', receivable: true });

const rails = (recipient: Member, mode: 'real' | 'simulated') =>
  resolveSettlementOptions({ recipient, walletAvailable: false, mode }).rails.map((r) => r.rail);

describe('canReceive', () => {
  it('takes anyone who joined or has an address when payments are simulated', () => {
    expect(canReceive(joined)).toBe(true);
    expect(canReceive(linked)).toBe(true);
    expect(canReceive(ghostWithAddress)).toBe(true);
    expect(canReceive(ghost)).toBe(false);
  });

  it('takes the server’s word when payments are real, else only a connected wallet', () => {
    expect(canReceive(joinedWithAddress, 'real')).toBe(true);
    expect(canReceive({ ...linked, receivable: false }, 'real')).toBe(false);
    expect(canReceive(linked, 'real')).toBe(true);
    expect(canReceive(joined, 'real')).toBe(false);
    expect(canReceive(ghostWithAddress, 'real')).toBe(false);
    expect(canReceive(ghost, 'real')).toBe(false);
  });
});

describe('resolveSettlementOptions with real payments', () => {
  it('offers an invoice to someone with a connected wallet', () => {
    const options = resolveSettlementOptions({ recipient: linked, walletAvailable: false, mode: 'real' });
    expect(options.blocked).toBeUndefined();
    expect(options.rails[0]).toMatchObject({ rail: 'invoice', availability: { available: true } });
  });

  it('offers an invoice to someone the server can pay at their own address', () => {
    const options = resolveSettlementOptions({ recipient: joinedWithAddress, walletAvailable: false, mode: 'real' });
    expect(options.blocked).toBeUndefined();
    expect(options.rails[0]).toMatchObject({ rail: 'invoice', availability: { available: true } });
  });

  it('asks a member who joined to set up receiving, or to mark it settled', () => {
    const options = resolveSettlementOptions({ recipient: joined, walletAvailable: false, mode: 'real' });
    expect(options.blocked?.remedies).toEqual(['remind', 'mark_settled']);
    expect(options.blocked?.message).toContain('set up a way to get paid');
    expect(rails(joined, 'real')).not.toContain('invoice');
  });

  it('never offers a Lightning address, which it could not confirm', () => {
    expect(rails(ghostWithAddress, 'real')).not.toContain('lightning_address');
    const options = resolveSettlementOptions({ recipient: ghostWithAddress, walletAvailable: true, mode: 'real' });
    expect(options.blocked?.remedies).toEqual(['invite', 'mark_settled']);
  });

  it('lets the payer settle by hand, whether or not the person owed has joined', () => {
    for (const recipient of [ghost, joined, linked]) {
      const manual = resolveSettlementOptions({ recipient, walletAvailable: false, mode: 'real' }).rails.find(
        (r) => r.rail === 'manual'
      );
      expect(manual?.availability.available).toBe(true);
      // Its label says it all: no line under it about cash or forgiving.
      expect(manual?.detail).toBeUndefined();
    }
  });
});

describe('resolveSettlementOptions and UPI', () => {
  const takesUpi = member({ status: 'joined', claimedByUserId: 'u-aman', upi: true });
  const options = (recipient: Member, mode: 'real' | 'simulated', currency?: string) =>
    resolveSettlementOptions({ recipient, walletAvailable: false, mode, currency });

  it('offers UPI for a rupee debt to someone who gave a UPI ID, after Lightning and before by hand', () => {
    const linkedUpi = member({ status: 'nwc_linked', claimedByUserId: 'u-aman', upi: true, receivable: true });
    expect(options(linkedUpi, 'real', 'INR').rails.map((r) => r.rail)).toEqual(['invoice', 'upi', 'manual']);
    expect(options(linkedUpi, 'real', 'INR').rails.find((r) => r.rail === 'upi')?.availability.available).toBe(true);
  });

  it('doesn’t block someone who can only be paid by UPI: it is the first thing offered', () => {
    const o = options(takesUpi, 'real', 'INR');
    expect(o.blocked).toBeUndefined();
    expect(o.rails[0]).toMatchObject({ rail: 'upi', rank: 1 });
  });

  it('leaves it out for another currency, for no currency, and for someone with no UPI ID', () => {
    expect(options(takesUpi, 'real', 'EUR').rails.map((r) => r.rail)).not.toContain('upi');
    expect(options(takesUpi, 'real').rails.map((r) => r.rail)).not.toContain('upi');
    expect(options(takesUpi, 'real', 'EUR').blocked?.remedies).toEqual(['remind', 'mark_settled']);
    expect(options(joined, 'simulated', 'INR').rails.map((r) => r.rail)).not.toContain('upi');
  });

  it('never offers it for a ghost: there is nobody to confirm it arrived', () => {
    expect(options(member({ upi: true }), 'simulated', 'INR').rails.map((r) => r.rail)).not.toContain('upi');
  });
});

describe('payWays', () => {
  it('shows someone who uses both everything a rupee group can be paid with', () => {
    expect(payWays(['INR', 'BTC'], 'INR')).toEqual({ lightning: true, upi: true });
  });

  it('hides Lightning from someone who only uses rupees, and UPI from someone who only uses bitcoin', () => {
    expect(payWays(['INR'], 'INR')).toEqual({ lightning: false, upi: true });
    expect(payWays(['BTC'], 'INR')).toEqual({ lightning: true, upi: false });
  });

  it('shows Lightning in a group kept in bitcoin whatever they chose: nothing else can pay it', () => {
    expect(payWays(['INR'], 'BTC')).toEqual({ lightning: true, upi: false });
    expect(payWays(['INR', 'BTC'], 'BTC')).toEqual({ lightning: true, upi: false });
  });

  it('goes by what they use alone where there is no group', () => {
    expect(payWays(['INR'])).toEqual({ lightning: false, upi: true });
    expect(payWays(['BTC'])).toEqual({ lightning: true, upi: false });
    expect(payWays(['USD'])).toEqual({ lightning: false, upi: false });
    expect(payWays(['USD', 'BTC'])).toEqual({ lightning: true, upi: false });
  });

  it('shows UPI in a rupee group to someone who uses neither rupees nor bitcoin: nothing else would be left', () => {
    expect(payWays(['USD'], 'INR')).toEqual({ lightning: false, upi: true });
    // Bitcoin is a way to pay a rupee debt already, so they're shown that and not UPI, as before.
    expect(payWays(['USD', 'BTC'], 'INR')).toEqual({ lightning: true, upi: false });
    // Away from a group, and in another group, it stays hidden.
    expect(payWays(['USD'])).toEqual({ lightning: false, upi: false });
    expect(payWays(['USD'], 'BTC')).toEqual({ lightning: true, upi: false });
  });

  it('shows Lightning in a group kept in dollars or rials to whoever uses bitcoin, and never UPI', () => {
    for (const group of ['USD', 'OMR']) {
      expect(payWays(['INR', 'USD', 'BTC'], group)).toEqual({ lightning: true, upi: false });
      expect(payWays(['INR', 'USD', 'OMR'], group)).toEqual({ lightning: false, upi: false });
    }
  });
});

describe('resolveSettlementOptions for someone who uses dollars alone, in a rupee group', () => {
  const options = (recipient: Member) =>
    resolveSettlementOptions({ recipient, walletAvailable: false, mode: 'real', currency: 'INR', ways: payWays(['USD'], 'INR') });

  it('offers UPI to someone who has a UPI ID, rather than saying they haven’t added one', () => {
    const o = options(member({ status: 'joined', claimedByUserId: 'u-aman', upi: true }));
    expect(o.blocked).toBeUndefined();
    expect(o.rails.map((r) => r.rail)).toEqual(['upi', 'manual']);
  });

  it('asks for a UPI ID, never a wallet, from someone who has none', () => {
    const o = options(member({ status: 'nwc_linked', claimedByUserId: 'u-aman', receivable: true }));
    expect(o.rails.map((r) => r.rail)).toEqual(['manual']);
    expect(o.blocked?.message).toContain('UPI ID');
    expect(o.blocked?.message).not.toMatch(/wallet|Lightning/);
  });
});

describe.each(['USD', 'OMR'])('resolveSettlementOptions in a group kept in %s', (currency) => {
  const everything = member({ status: 'nwc_linked', claimedByUserId: 'u-aman', upi: true, receivable: true });

  it('offers Mark as settled alone, first, to someone who doesn’t use bitcoin, whoever is owed', () => {
    const ways = payWays(['INR', 'USD', 'OMR'], currency);
    for (const recipient of [ghost, ghostWithAddress, joined, linked, everything]) {
      for (const mode of ['real', 'simulated'] as const) {
        const o = resolveSettlementOptions({ recipient, walletAvailable: true, mode, currency, ways });
        expect(o.rails).toEqual([{ rail: 'manual', label: 'Mark as settled', rank: 1, availability: { available: true } }]);
        // Nothing to ask the person owed to set up: marking it is a way, not a fallback.
        expect(o.blocked).toBeUndefined();
      }
    }
  });

  it('offers Lightning first to someone who uses bitcoin, when the person owed can be paid there', () => {
    const o = resolveSettlementOptions({ recipient: everything, walletAvailable: false, mode: 'real', currency, ways: payWays(['BTC', 'INR'], currency) });
    expect(o.rails.map((r) => r.rail)).toEqual(['invoice', 'manual']);
    expect(o.blocked).toBeUndefined();
  });

  it('blocks nobody when they can’t be: there’s still marking it', () => {
    for (const recipient of [ghost, joined]) {
      const o = resolveSettlementOptions({ recipient, walletAvailable: false, mode: 'real', currency, ways: payWays(['BTC'], currency) });
      expect(o.rails.map((r) => r.rail)).toEqual(['manual']);
      expect(o.blocked).toBeUndefined();
    }
  });
});

describe('resolveSettlementOptions for someone who chose what they use', () => {
  const both = member({ status: 'nwc_linked', claimedByUserId: 'u-aman', upi: true, receivable: true });
  const walletOnly = member({ status: 'nwc_linked', claimedByUserId: 'u-aman', receivable: true });
  const upiOnly = member({ status: 'joined', claimedByUserId: 'u-aman', upi: true });
  const options = (recipient: Member, uses: string[], mode: 'real' | 'simulated' = 'real', currency = 'INR') =>
    resolveSettlementOptions({ recipient, walletAvailable: true, mode, currency, ways: payWays(uses, currency) });
  const offered = (...args: Parameters<typeof options>) => options(...args).rails.map((r) => r.rail);

  it('offers only UPI to someone who doesn’t use bitcoin', () => {
    expect(offered(both, ['INR'])).toEqual(['upi', 'manual']);
    expect(options(both, ['INR']).blocked).toBeUndefined();
  });

  it('offers them no Lightning under simulated payments either', () => {
    expect(offered(member({ status: 'joined', claimedByUserId: 'u-aman', upi: true }), ['INR'], 'simulated')).toEqual([
      'upi',
      'manual',
    ]);
    expect(offered(ghostWithAddress, ['INR'], 'simulated')).toEqual(['manual']);
  });

  it('blocks them, asking for a UPI ID, when the person owed only takes Lightning', () => {
    const o = options(walletOnly, ['INR']);
    expect(o.rails.map((r) => r.rail)).toEqual(['manual']);
    expect(o.blocked?.remedies).toEqual(['remind', 'mark_settled']);
    expect(o.blocked?.message).toContain('UPI ID');
    expect(o.blocked?.message).not.toMatch(/wallet|Lightning/);
  });

  it('never asks them to add a ghost’s Lightning address', () => {
    const o = options(ghost, ['INR'], 'simulated');
    expect(o.blocked?.remedies).toEqual(['invite', 'mark_settled']);
    expect(o.blocked?.message).not.toMatch(/Lightning/);
  });

  it('offers only Lightning to someone who doesn’t use rupees, beside marking it settled', () => {
    expect(offered(both, ['BTC'])).toEqual(['invoice', 'manual']);
  });

  it('blocks them, with no word of UPI, when the person owed only takes UPI', () => {
    const o = options(upiOnly, ['BTC']);
    expect(o.blocked?.remedies).toEqual(['remind', 'mark_settled']);
    expect(o.blocked?.message).not.toContain('UPI');
    expect(o.rails.find((r) => r.rail === 'manual')?.detail).toBeUndefined();
  });

  it('offers Lightning in a group kept in bitcoin even to someone who only uses rupees', () => {
    expect(offered(both, ['INR'], 'real', 'BTC')).toEqual(['invoice', 'manual']);
    expect(options(both, ['INR'], 'real', 'BTC').blocked).toBeUndefined();
  });

  it('tells someone who uses both that a UPI ID would do, in a rupee group only', () => {
    const waiting = member({ status: 'joined', claimedByUserId: 'u-aman' });
    expect(options(waiting, ['INR', 'BTC']).blocked?.message).toContain('add a UPI ID, connect a wallet');
    expect(options(waiting, ['INR', 'BTC'], 'real', 'BTC').blocked?.message).not.toContain('UPI');
  });
});

describe('resolveSettlementOptions with simulated payments', () => {
  it('keeps the address and in-app routes', () => {
    expect(rails(ghostWithAddress, 'simulated')).toContain('lightning_address');
    expect(rails(joined, 'simulated')).toEqual(expect.arrayContaining(['in_app', 'invoice']));
    const options = resolveSettlementOptions({ recipient: ghost, walletAvailable: false });
    expect(options.blocked?.remedies).toEqual(['add_address', 'invite', 'mark_settled']);
  });
});

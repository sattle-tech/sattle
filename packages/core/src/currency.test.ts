import { describe, expect, it } from 'vitest';

import {
  SUPPORTED_CURRENCIES,
  amountAsTyped,
  conversionRate,
  convertForeign,
  currencySign,
  currencyWord,
  foreignAmountProblem,
  foreignCurrenciesFor,
  foreignPaymentProblem,
  formatAmount,
  formatConversion,
  formatFiat,
  formatSats,
  isSupportedCurrency,
  minorDigits,
  parseAmount,
  payInstead,
  settledByMarking,
} from './currency';

describe('formatFiat', () => {
  it('formats rupees in Indian grouping', () => {
    expect(formatFiat(12000000)).toBe('₹1,20,000');
    expect(formatFiat(150)).toBe('₹1.50');
  });
});

describe('formatAmount', () => {
  it('shows a rupee group in rupees', () => {
    expect(formatAmount(120_000, 'INR')).toBe('₹1,200');
    expect(formatAmount(120_000)).toBe('₹1,200');
  });

  it('shows a dollar group in dollars, with cents only when there are some', () => {
    expect(formatAmount(120_000, 'USD')).toBe('$1,200');
    expect(formatAmount(4_050, 'USD')).toBe('$40.50');
    expect(formatAmount(1_200_000_00, 'USD')).toBe('$1,200,000');
  });

  it('shows a rial group with three decimals, and with none for whole rials', () => {
    // Intl puts a no-break space after a code.
    const shown = (baisa: number) => formatAmount(baisa, 'OMR').replace(/\u00a0/g, ' ');
    expect([330, 489, 765, 1_005, 5_000, 1_234_567].map(shown)).toEqual([
      'OMR 0.330', 'OMR 0.489', 'OMR 0.765', 'OMR 1.005', 'OMR 5', 'OMR 1,234.567',
    ]);
  });

  it('shows a bitcoin group in whole sats, never as a fraction of a coin', () => {
    expect(formatAmount(15_000, 'BTC')).toBe('15,000 sats');
    expect(formatAmount(100_000_000, 'BTC')).toBe('100,000,000 sats');
  });
});

describe('formatSats', () => {
  it('says "sat" for one and "sats" for everything else', () => {
    expect(formatSats(1)).toBe('1 sat');
    expect(formatAmount(1, 'BTC')).toBe('1 sat');
    expect(formatSats(0)).toBe('0 sats');
    expect(formatSats(2)).toBe('2 sats');
    expect(formatSats(1_001)).toBe('1,001 sats');
  });

  it('goes by the whole number shown, not the one passed in', () => {
    expect(formatSats(1.2)).toBe('1 sat');
    expect(formatSats(1.6)).toBe('2 sats');
  });
});

describe('parseAmount', () => {
  it('reads rupees into paise', () => {
    expect(parseAmount('1200', 'INR')).toBe(120_000);
    expect(parseAmount('12.5', 'INR')).toBe(1_250);
    expect(parseAmount('₹1,200.75', 'INR')).toBe(120_075);
  });

  it('reads dollars into cents', () => {
    expect(parseAmount('40', 'USD')).toBe(4_000);
    expect(parseAmount('$1,200.75', 'USD')).toBe(120_075);
  });

  it('reads rials into baisa, all three decimals of them', () => {
    expect(['0.330', '0.33', '0.489', '0.765', '1.005', '12', '1,250.5'].map((t) => parseAmount(t, 'OMR'))).toEqual([
      330, 330, 489, 765, 1_005, 12_000, 1_250_500,
    ]);
  });

  it('reads sats as they are', () => {
    expect(parseAmount('15000', 'BTC')).toBe(15_000);
    expect(parseAmount('15,000 sats', 'BTC')).toBe(15_000);
  });

  it('stops at the most a number can hold to the paisa, for a digit held down', () => {
    for (const digits of [15, 30, 400]) expect(parseAmount('9'.repeat(digits), 'INR')).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseAmount('9'.repeat(30), 'BTC')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('is nothing for what isn’t a number', () => {
    expect(parseAmount('', 'INR')).toBe(0);
    expect(parseAmount('abc', 'BTC')).toBe(0);
    expect(parseAmount('1.2.3', 'INR')).toBe(0);
  });

  it('refuses a minus rather than dropping it: a negative expense isn’t a positive one', () => {
    expect(parseAmount('-50', 'INR')).toBe(0);
    expect(parseAmount(' -50', 'INR')).toBe(0);
    expect(parseAmount('₹-1,200', 'INR')).toBe(0);
    expect(parseAmount('5-0', 'BTC')).toBe(0);
    // Pasted text: the minus sign, an en dash, a fullwidth hyphen.
    expect(parseAmount('\u221250', 'INR')).toBe(0);
    expect(parseAmount('\u201350', 'INR')).toBe(0);
    expect(parseAmount('\uFF0D50', 'INR')).toBe(0);
  });

  it('reads back what amountAsTyped wrote, so an edit opens on the amount saved', () => {
    for (const [minor, currency] of [[120_075, 'INR'], [120_000, 'INR'], [4_050, 'USD'], [330, 'OMR'], [1_005, 'OMR'], [15_000, 'BTC']] as const) {
      expect(parseAmount(amountAsTyped(minor, currency), currency)).toBe(minor);
    }
    expect(amountAsTyped(120_000, 'INR')).toBe('1200');
    expect(amountAsTyped(15_000, 'BTC')).toBe('15000');
  });
});

describe('isSupportedCurrency', () => {
  it('knows rupees, dollars, rials and bitcoin, and nothing else', () => {
    expect(isSupportedCurrency('INR')).toBe(true);
    expect(isSupportedCurrency('USD')).toBe(true);
    expect(isSupportedCurrency('OMR')).toBe(true);
    expect(isSupportedCurrency('BTC')).toBe(true);
    expect(isSupportedCurrency('EUR')).toBe(false);
    expect(isSupportedCurrency('usd')).toBe(false);
    expect(isSupportedCurrency(undefined)).toBe(false);
  });
});

describe('settledByMarking', () => {
  it('is dollars and rials: rupees and bitcoin have a way to pay of their own', () => {
    expect(settledByMarking('USD')).toBe(true);
    expect(settledByMarking('OMR')).toBe(true);
    expect(settledByMarking('INR')).toBe(false);
    expect(settledByMarking('BTC')).toBe(false);
  });
});

describe('currencySign', () => {
  it('gives the sign typed before an amount, and the code where there is none', () => {
    expect(currencySign('INR')).toBe('₹');
    expect(currencySign('USD')).toBe('$');
    expect(currencySign('OMR')).toBe('OMR');
    expect(currencySign('EUR')).toBe('EUR');
    expect(currencyWord('OMR')).toBe('rials');
  });
});

describe('minorDigits', () => {
  it('is three for rials alone: sats are whole, and everything else has two', () => {
    expect(SUPPORTED_CURRENCIES.map((c) => [c, minorDigits(c)])).toEqual([['INR', 2], ['USD', 2], ['OMR', 3], ['BTC', 0]]);
    expect(minorDigits('EUR')).toBe(2);
    expect([formatAmount(1_234_567, 'INR'), formatAmount(1_234_567, 'USD'), formatAmount(1_234_567, 'BTC')]).toEqual([
      '₹12,345.67', '$12,345.67', '1,234,567 sats',
    ]);
    expect([parseAmount('0.765', 'INR'), parseAmount('0.765', 'USD'), parseAmount('765', 'BTC')]).toEqual([77, 77, 765]);
  });
});

describe('an expense paid in another currency', () => {
  /** What a dollar is worth in each. */
  const perUsd = { USD: 1, INR: 93.63, OMR: 0.3845, BTC: 0.00002 };
  const paid = (currency: string, amount: number, to: string) => ({ currency, amount, rate: conversionRate(currency, to, perUsd)! });
  const said = (text: string) => text.replace(/\u00a0/g, ' ');

  it('can be in any of the app’s other currencies, but not in sats', () => {
    expect(foreignCurrenciesFor('INR')).toEqual(['USD', 'OMR']);
    expect(foreignCurrenciesFor('OMR')).toEqual(['INR', 'USD']);
    expect(foreignCurrenciesFor('BTC')).toEqual(['INR', 'USD', 'OMR']);
  });

  it('is converted between each two of them, whatever decimals they have', () => {
    const cases: [string, number, string, string][] = [
      ['USD', 10_00, 'INR', '₹936.30'],
      ['INR', 936_30, 'USD', '$10'],
      ['USD', 10_00, 'OMR', 'OMR 3.845'],
      ['OMR', 3_845, 'USD', '$10'],
      ['OMR', 10_000, 'INR', '₹2,435.11'],
      ['INR', 2_435_11, 'OMR', 'OMR 10'],
      ['OMR', 330, 'INR', '₹80.36'],
      ['USD', 10_00, 'BTC', '20,000 sats'],
    ];
    for (const [from, amount, to, comesTo] of cases) {
      expect(said(formatAmount(convertForeign(paid(from, amount, to)), to))).toBe(comesTo);
    }
  });

  it('has no rate when either end is missing', () => {
    expect(conversionRate('OMR', 'INR', { INR: 93.63 })).toBeNull();
    expect(conversionRate('OMR', 'BTC', { OMR: 0.3845 })).toBeNull();
  });

  it('says the rate of whichever is worth more, both ways round', () => {
    expect(said(formatConversion(paid('OMR', 1, 'INR'), 'INR'))).toBe('1 OMR = ₹243.51');
    expect(said(formatConversion(paid('INR', 1, 'OMR'), 'OMR'))).toBe('1 OMR = ₹243.51');
    expect(said(formatConversion(paid('USD', 1, 'OMR'), 'OMR'))).toBe('1 OMR = $2.60');
    expect(formatConversion(paid('INR', 1, 'USD'), 'USD')).toBe('1 USD = ₹93.63');
    expect(formatConversion(paid('USD', 1, 'BTC'), 'BTC')).toBe('1 USD = 2,000 sats');
  });

  it('is refused in the group’s own currency, in one not offered, and when it doesn’t come to the amount', () => {
    const ten = paid('OMR', 10_000, 'INR');
    expect(foreignAmountProblem(2_435_11, ten, 'INR')).toBeNull();
    expect(foreignAmountProblem(2_435_11, undefined, 'INR')).toBeNull();
    expect(foreignAmountProblem(2_435_12, ten, 'INR')).toMatch(/doesn’t match/);
    expect(foreignAmountProblem(10_000, ten, 'OMR')).toBe('An expense here can’t be paid in rials.');
    expect(foreignAmountProblem(10_000, { ...ten, currency: 'EUR' }, 'INR')).toBe('An expense here can’t be paid in EUR.');
  });
});

describe('a debt paid in another currency', () => {
  const said = (minor: number, currency: string) => formatAmount(minor, currency).replace(/\u00a0/g, ' ');

  it('comes to what is owed at that rate, whatever decimals either has', () => {
    const cases: [number, string, string, number, string][] = [
      [1_545, 'OMR', 'USD', 384.5, '$4.02'],
      [1_545, 'OMR', 'INR', 4.10659, '₹376.22'],
      [100_00, 'USD', 'OMR', 260.08, 'OMR 38.450'],
      [100_00, 'INR', 'OMR', 24_351.1, 'OMR 0.411'],
      [20_000, 'BTC', 'USD', 2_000, '$10'],
    ];
    for (const [owed, group, currency, rate, comesTo] of cases) {
      const original = payInstead(owed, currency, rate);
      expect(said(original.amount, currency)).toBe(comesTo);
      expect(foreignPaymentProblem(owed, original, group)).toBeNull();
    }
  });

  it('is never nothing, however little is owed', () => {
    expect(payInstead(1, 'USD', 384.5).amount).toBe(1);
    expect(foreignPaymentProblem(1, payInstead(1, 'USD', 384.5), 'OMR')).toBeNull();
  });

  it('is taken with either end rounded, for all of it or any part', () => {
    const pairs: [string, string, number][] = [['OMR', 'USD', 384.5], ['OMR', 'INR', 4.10659], ['USD', 'INR', 1.06803], ['INR', 'OMR', 24_351.1], ['INR', 'USD', 9_363]];
    for (const [group, currency, rate] of pairs) {
      for (let owed = 1; owed < 200_000; owed = Math.ceil(owed * 1.07) + 1) {
        const all = payInstead(owed, currency, rate);
        expect(foreignPaymentProblem(owed, all, group)).toBeNull();
        for (const amount of [1, Math.floor(all.amount / 3), all.amount - 1]) {
          if (amount < 1 || amount >= all.amount) continue;
          const part = { ...all, amount };
          const settles = convertForeign(part);
          expect(settles).toBeLessThanOrEqual(owed);
          if (settles > 0) expect(foreignPaymentProblem(settles, part, group)).toBeNull();
        }
      }
    }
  });

  it('is refused in the group’s own currency, in sats, and when it isn’t what was owed', () => {
    const paid = payInstead(1_545, 'USD', 384.5);
    expect(foreignPaymentProblem(1_545, undefined, 'OMR')).toBeNull();
    expect(foreignPaymentProblem(1_600, paid, 'OMR')).toMatch(/doesn’t match/);
    expect(foreignPaymentProblem(1_545, { ...paid, amount: 1 }, 'OMR')).toMatch(/doesn’t match/);
    expect(foreignPaymentProblem(402, paid, 'USD')).toBe('A debt here can’t be paid in dollars.');
    expect(foreignPaymentProblem(1_545, { ...paid, currency: 'BTC' }, 'OMR')).toBe('A debt here can’t be paid in sats.');
  });
});

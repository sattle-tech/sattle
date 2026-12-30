/**
 * The currencies a group can be kept in, and how an amount in each is typed
 * and shown.
 *
 * Every amount is a whole number of the currency's smallest unit: paise for
 * rupees, cents for dollars, baisa for Omani rials, sats for bitcoin. Most
 * currencies have a hundred of them in one; a rial has a thousand baisa, so
 * its amounts have three decimals (minorDigits). A bitcoin group is counted in
 * sats from end to end. That is the unit people who use it think in, and
 * whole coins would put eight decimals on a dinner.
 *
 * Sattle moves neither dollars nor rials (settledByMarking), so a debt in one
 * is paid outside the app and marked settled, or turned into sats and paid
 * over Lightning.
 *
 * An expense can be paid in another currency than its group's (ForeignAmount),
 * and so can a debt that's marked settled. It's converted once, at the rate of
 * the day, and what anyone owes stays in the group's currency.
 */

import { numberFormat } from './formats';
import type { ForeignAmount } from './types';

/** What the app offers, in the order it lists them. The first is what a group was kept in before there was a choice. */
export const SUPPORTED_CURRENCIES = ['INR', 'USD', 'OMR', 'BTC'] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const BITCOIN = 'BTC';

export const DOLLARS = 'USD';

export const RIALS = 'OMR';

export const isBitcoin = (currency: string) => currency === BITCOIN;

/**
 * Whether nothing here moves this currency itself, so that marking a debt in it
 * settled is an ordinary way to settle it and not a fallback. Dollars and rials:
 * there is no UPI for them. Such a debt can still be paid over Lightning, in
 * sats at the rate of the moment, by someone who uses bitcoin to someone who
 * can be paid there. Nobody is ever stuck for want of that.
 */
export const settledByMarking = (currency: string) => currency === DOLLARS || currency === RIALS;

/** What a currency is called in a sentence: "kept in dollars". The code for one the app doesn't offer. */
export const currencyWord = (currency: string): string => WORDS[currency] ?? currency;

const WORDS: Record<string, string> = { INR: 'rupees', USD: 'dollars', OMR: 'rials', BTC: 'sats' };

/** The sign written before an amount typed in a currency kept in coins and notes. Sats are written after, as a word. */
const SIGNS: Record<string, string> = { INR: '₹', USD: '$' };

/** "₹", "$". The code itself for a currency without one here, which is how rials are written in English: "OMR 0.330". */
export const currencySign = (currency: string): string => SIGNS[currency] ?? currency;

export const isSupportedCurrency = (value: unknown): value is SupportedCurrency =>
  SUPPORTED_CURRENCIES.includes(value as SupportedCurrency);

/** Decimals an amount has, for a currency that hasn't two: a rial is a thousand baisa. Sats are counted whole. */
const DIGITS: Record<string, number> = { OMR: 3, BTC: 0 };

/** How many decimals an amount in this currency is typed and shown with. */
export const minorDigits = (currency: string): number => DIGITS[currency] ?? 2;

/** How many of the smallest unit make one of what people type: 100 paise in a rupee, 1,000 baisa in a rial. Sats are typed as they are. */
export const minorPerTyped = (currency: string): number => 10 ** minorDigits(currency);

/** ₹1,200 rather than ₹1,200.00, and OMR 0.330 rather than OMR 0.33: paise, or baisa, all of them or none. */
export function formatFiat(minor: number, currency = 'INR'): string {
  const digits = minorDigits(currency);
  const major = minor / minorPerTyped(currency);
  const hasFraction = minor % minorPerTyped(currency) !== 0;
  return numberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: hasFraction ? digits : 0,
    maximumFractionDigits: digits,
  }).format(major);
}

/** "15,000 sats", and "1 sat" for the one amount that isn't plural. */
export function formatSats(sats: number): string {
  const whole = Math.round(sats);
  return `${numberFormat('en-US').format(whole)} ${Math.abs(whole) === 1 ? 'sat' : 'sats'}`;
}

/** An amount in a group's own currency: "₹1,200", or "15,000 sats" for a group kept in bitcoin. */
export function formatAmount(minor: number, currency = 'INR'): string {
  return isBitcoin(currency) ? formatSats(minor) : formatFiat(minor, currency);
}

/**
 * An amount as typed, in minor units; 0 for anything that isn't a clean
 * number. Separators and a currency sign are let through ("1,250.50"), a minus
 * is not: an expense can't be negative, and dropping the sign would save it as
 * if it were. A minus is any hyphen or dash, and the minus sign itself (U+2212): pasted text
 * and some keyboards don't use the ASCII one.
 *
 * It stops at the most a number holds to the paisa, which is also the most the server takes: a
 * digit held down goes past that in a second, and sharing it out would never come to an end.
 */
const MINUS = /[-\u2010-\u2015\u2212\uFE63\uFF0D]/;

export function parseAmount(text: string, currency = 'INR'): number {
  if (MINUS.test(text)) return 0;
  const n = Number(text.replace(/[^0-9.]/g, ''));
  return Number.isNaN(n) ? 0 : Math.min(Math.round(n * minorPerTyped(currency)), Number.MAX_SAFE_INTEGER);
}

/** The reverse, for a field that opens on an amount already saved. */
export const amountAsTyped = (minor: number, currency = 'INR') => String(minor / minorPerTyped(currency));

// ---------------------------------------------------------------------------
// An expense paid in another currency
// ---------------------------------------------------------------------------

/** What an expense in this group can be paid in besides its own currency. Not sats: nobody's receipt is in them. */
export const foreignCurrenciesFor = (groupCurrency: string): SupportedCurrency[] =>
  SUPPORTED_CURRENCIES.filter((c) => c !== groupCurrency && !isBitcoin(c));

const SATS_PER_BTC = 100_000_000;

/**
 * What one whole unit of `from` (a dollar, a rial) is worth in the smallest unit of `to`, given
 * what a dollar is worth in each: `perUsd` has OMR at 0.3845 and BTC at 0.00002. Null when it
 * hasn't both. Both come from one table, so two sources that disagree can't skew it.
 */
export function conversionRate(from: string, to: string, perUsd: Record<string, number>): number | null {
  const inOne = isBitcoin(to) ? SATS_PER_BTC : minorPerTyped(to);
  const rate = (perUsd[to]! / perUsd[from]!) * inOne;
  // Six figures: the sources agree on no more than that.
  return Number.isFinite(rate) && rate > 0 ? Number(rate.toPrecision(6)) : null;
}

/** What was paid, in the group's smallest unit, at the rate it was added at. */
export const convertForeign = (paid: ForeignAmount): number =>
  Math.min(Math.round((paid.amount / minorPerTyped(paid.currency)) * paid.rate), Number.MAX_SAFE_INTEGER);

/**
 * What `amount` of a debt comes to for someone paying it in `currency`: the other way round from
 * convertForeign, with the same rate, so both are said of it the same way. Never nothing, however
 * little is owed.
 */
export const payInstead = (amount: number, currency: string, rate: number): ForeignAmount => ({
  currency,
  amount: Math.min(Math.max(Math.round((amount / rate) * minorPerTyped(currency)), 1), Number.MAX_SAFE_INTEGER),
  rate,
});

/** What's wrong with an expense's `original`, in a group kept in `groupCurrency`, or null. The server and the mock refuse what this names. */
export function foreignAmountProblem(amount: number, original: ForeignAmount | undefined, groupCurrency: string): string | null {
  if (!original) return null;
  if (!foreignCurrenciesFor(groupCurrency).includes(original.currency as SupportedCurrency)) {
    return `An expense here can’t be paid in ${currencyWord(original.currency)}.`;
  }
  // What everyone owes is what was paid, at that rate: the two can't tell different stories.
  return convertForeign(original) === amount ? null : MISMATCH;
}

const MISMATCH = 'The amount doesn’t match what was paid at that rate.';

/**
 * The same for a settlement's. All of a debt is converted into what to pay (payInstead), and a part
 * typed in as it was paid is converted back, so either may be the one that was rounded.
 */
export function foreignPaymentProblem(amount: number, original: ForeignAmount | undefined, groupCurrency: string): string | null {
  if (!original) return null;
  if (!foreignCurrenciesFor(groupCurrency).includes(original.currency as SupportedCurrency)) {
    return `A debt here can’t be paid in ${currencyWord(original.currency)}.`;
  }
  const same = payInstead(amount, original.currency, original.rate).amount === original.amount || convertForeign(original) === amount;
  return same ? null : MISMATCH;
}

/**
 * "1 USD = ₹93.63". Said of whichever is worth more, whichever way it was converted: a rupee is
 * four baisa and a bit, and "1 INR = OMR 0.004" would tell nobody the rate.
 */
export function formatConversion({ currency: from, rate }: Pick<ForeignAmount, 'currency' | 'rate'>, to: string): string {
  if (isBitcoin(to)) return `1 ${from} = ${formatSats(rate)}`;
  const worth = rate / minorPerTyped(to);
  return worth >= 1
    ? `1 ${from} = ${formatFiat(Math.round(rate), to)}`
    : `1 ${to} = ${formatFiat(Math.round(minorPerTyped(from) / worth), from)}`;
}

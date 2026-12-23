/**
 * The currencies a group can be kept in, and how an amount in each is typed
 * and shown.
 *
 * Every amount is a whole number of the currency's smallest unit: paise for
 * rupees, cents for dollars, sats for bitcoin. A bitcoin group is counted in
 * sats from end to end. That is the unit people who use it think in, and
 * whole coins would put eight decimals on a dinner.
 *
 * A group kept in dollars is only counted here (settledByMarking): Sattle
 * moves no dollars, so its debts are paid outside the app and marked settled.
 */

import { numberFormat } from './formats';

/** What the app offers, in the order it lists them. The first is what a group was kept in before there was a choice. */
export const SUPPORTED_CURRENCIES = ['INR', 'USD', 'BTC'] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const BITCOIN = 'BTC';

export const DOLLARS = 'USD';

export const isBitcoin = (currency: string) => currency === BITCOIN;

/**
 * Whether a debt in this currency is only ever settled by someone marking it
 * settled. Dollars are: Sattle moves no dollars, and doesn't turn a dollar
 * debt into sats over Lightning either. Nothing in such a group settles by
 * itself; a balance moves only when someone in the group says it was paid.
 */
export const settledByMarking = (currency: string) => currency === DOLLARS;

/** The sign written before an amount typed in a currency kept in coins and notes. Sats are written after, as a word. */
const SIGNS: Record<string, string> = { INR: '₹', USD: '$' };

/** "₹", "$". The code itself for a currency without one here. */
export const currencySign = (currency: string): string => SIGNS[currency] ?? currency;

export const isSupportedCurrency = (value: unknown): value is SupportedCurrency =>
  SUPPORTED_CURRENCIES.includes(value as SupportedCurrency);

/** ₹1,200 rather than ₹1,200.00; paise shown only when there are some. */
export function formatFiat(minor: number, currency = 'INR'): string {
  const major = minor / 100;
  const hasFraction = minor % 100 !== 0;
  return numberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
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

/** How many of the smallest unit make one of what people type. Rupees are typed with paise after the point; sats as they are. */
const minorPerTyped = (currency: string) => (isBitcoin(currency) ? 1 : 100);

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

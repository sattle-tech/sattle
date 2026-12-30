/**
 * Which currencies someone uses. The first screen asks, with rupees ticked
 * (RUPEES_ONLY), and Account changes it later. Someone new who joins from a
 * group's link isn't asked: they start on that group's currency (onlyIn). A
 * device that has never said uses rupees, dollars and bitcoin (NEVER_SAID): one
 * signed in before the question existed, or signed in to an account from the
 * first screen without the chips touched.
 *
 * It decides three things. A new group starts in `newGroups`. The app only
 * shows the ways to pay that go with what they use: UPI with rupees,
 * Lightning with bitcoin (payWays in @sattle/core). Dollars and rials bring no way
 * to pay of their own: such a debt is marked settled, or paid with bitcoin. And Nostr goes with bitcoin
 * (showsNostr): without it, nothing of Nostr is shown either.
 *
 * It is kept on this device and the server never sees it. It changes what
 * the app shows, not what anyone is allowed to do.
 *
 * Nothing here imports React Native, so it runs under vitest.
 */

import {
  BITCOIN,
  SUPPORTED_CURRENCIES,
  UPI_CURRENCY,
  isSupportedCurrency,
  payWays,
  type SupportedCurrency,
} from '@sattle/core';

export interface CurrencyPrefs {
  /** In the order the app lists them. Never empty. */
  uses: SupportedCurrency[];
  /** What a new group is kept in. One of `uses`. */
  newGroups: SupportedCurrency;
}

/** A device that has never said: no way to pay is hidden, and a new group opens in rupees. Rials are for someone who ticks them. */
export const NEVER_SAID: CurrencyPrefs = { uses: ['INR', 'USD', 'BTC'], newGroups: 'INR' };

/** What the first screen starts with ticked. The others are a tap away. */
export const RUPEES_ONLY: CurrencyPrefs = { uses: ['INR'], newGroups: 'INR' };

/**
 * One currency alone: what someone new starts on after joining a group kept
 * in it. Null for a currency the app doesn't offer, which leaves them as
 * they are.
 */
export function onlyIn(currency: string): CurrencyPrefs | null {
  return isSupportedCurrency(currency) ? { uses: [currency], newGroups: currency } : null;
}

/**
 * Whether to show anything of Nostr once they're in: linking a Nostr key, a
 * group's backup on relays and reading it back. It goes with bitcoin, so
 * someone who only uses rupees doesn't meet it. The backup itself goes on
 * either way, on the server. The first screen's ways back in, Nostr and a
 * backup key among them, show whatever is ticked: hiding a way back would
 * strand whoever has no other.
 */
export const showsNostr = (prefs: CurrencyPrefs): boolean => prefs.uses.includes(BITCOIN);

/**
 * Turns one currency on or off. What new groups start in follows along: it
 * stays put while it is still one they use, and otherwise becomes one that is.
 * The last one stays on, since a group has to be kept in something.
 */
export function toggleCurrency(prefs: CurrencyPrefs, currency: SupportedCurrency): CurrencyPrefs {
  const on = !prefs.uses.includes(currency);
  const uses = SUPPORTED_CURRENCIES.filter((c) => (c === currency ? on : prefs.uses.includes(c)));
  if (uses.length === 0) return prefs;
  return { uses, newGroups: uses.includes(prefs.newGroups) ? prefs.newGroups : uses[0] };
}

/**
 * The currency that setting up getting paid in a group turns on, when the
 * group is paid in one they don't use, or null. Account shows a way to be
 * paid only to someone who uses its currency, so without this the button would
 * open on nothing to set up. Bitcoin, for a group kept in it. Rupees, for a
 * rupee group that shows UPI to someone who uses neither rupees nor bitcoin
 * (payWays): someone who uses bitcoin is paid there over Lightning already.
 */
export function turnsOnToGetPaid(groupCurrency: string, prefs: CurrencyPrefs): SupportedCurrency | null {
  if (groupCurrency === BITCOIN) return prefs.uses.includes(BITCOIN) ? null : BITCOIN;
  const showsUpi = groupCurrency === UPI_CURRENCY && payWays(prefs.uses, groupCurrency).upi;
  return showsUpi && !prefs.uses.includes(UPI_CURRENCY) ? UPI_CURRENCY : null;
}

/** Sets what new groups start in. Ignored for a currency they don't use. */
export function startNewGroupsIn(prefs: CurrencyPrefs, currency: SupportedCurrency): CurrencyPrefs {
  return prefs.uses.includes(currency) ? { ...prefs, newGroups: currency } : prefs;
}

export const serializeCurrencyPrefs = (prefs: CurrencyPrefs) => JSON.stringify(prefs);

/**
 * What was saved, or null for nothing usable: never saved, garbled, or none
 * of the currencies it names is one the app still offers. Null leaves the
 * person where a device that never said is.
 */
export function parseCurrencyPrefs(raw: string | null): CurrencyPrefs | null {
  if (!raw) return null;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof saved !== 'object' || saved === null) return null;
  const { uses: savedUses, newGroups } = saved as { uses?: unknown; newGroups?: unknown };
  if (!Array.isArray(savedUses)) return null;
  const uses = SUPPORTED_CURRENCIES.filter((c) => savedUses.includes(c));
  if (uses.length === 0) return null;
  return { uses, newGroups: isSupportedCurrency(newGroups) && uses.includes(newGroups) ? newGroups : uses[0] };
}

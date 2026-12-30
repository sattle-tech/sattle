/**
 * What currencies are worth in each other, for an expense paid in one its
 * group isn't kept in (routes/rates.ts).
 *
 * Not rates.ts, which prices a bitcoin to quote a payment. Going from rials to
 * rupees through two prices of a bitcoin is off by whatever the markets for it
 * are: rupees on Coinbase are some 4% over the rest. These are tables of what a
 * dollar is worth in everything, and both ends of a conversion are read off one.
 *
 * They're tried in order until one has both. A table is kept for ten minutes,
 * and for a day when no source can be had since: currencies move little in one.
 * Bitcoin doesn't stand still like that, so for sats an old one isn't used.
 */

import { conversionRate, isBitcoin, type ConversionRate } from '@sattle/core';

type Table = Record<string, number>;

export interface FxSource {
  name: string;
  url: string;
  /** What a dollar is worth in each currency. Throws, or returns nothing usable, when it has none. */
  read: (body: any) => Record<string, unknown>;
}

export const FX_SOURCES: FxSource[] = [
  // Its numbers are strings, to keep their decimals. The only one of the two with bitcoin.
  { name: 'Coinbase', url: 'https://api.coinbase.com/v2/exchange-rates?currency=USD', read: (body) => body.data.rates },
  { name: 'ExchangeRate-API', url: 'https://open.er-api.com/v6/latest/USD', read: (body) => body.rates },
];

export const FX_TTL_MS = 10 * 60_000;
export const FX_STALE_MS = 24 * 60 * 60_000;

export interface FxService {
  /** Null when no source has both currencies and none did lately. */
  convert(from: string, to: string): Promise<ConversionRate | null>;
}

export interface FxOptions {
  sources?: FxSource[];
  timeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

export function createFxService(opts: FxOptions = {}): FxService {
  const { sources = FX_SOURCES, timeoutMs = 3_000, now = Date.now } = opts;
  const doFetch = opts.fetch ?? fetch;
  const kept = new Map<string, { table: Table; at: number }>();
  // One request to a source at a time; everyone waiting shares its answer.
  const pending = new Map<string, Promise<void>>();

  async function refresh(source: FxSource): Promise<void> {
    const res = await doFetch(source.url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const table: Table = {};
    for (const [code, worth] of Object.entries(source.read(await res.json()))) {
      const n = Number(worth);
      if (Number.isFinite(n) && n > 0) table[code] = n;
    }
    kept.set(source.name, { table, at: now() });
  }

  /** The rate as this source has it, if what's kept of it is no older than `maxAge`. */
  function read(source: FxSource, from: string, to: string, maxAge: number): ConversionRate | null {
    const have = kept.get(source.name);
    if (!have || now() - have.at >= maxAge) return null;
    const rate = conversionRate(from, to, have.table);
    return rate === null ? null : { from, to, rate, provider: source.name, fetchedAt: new Date(have.at).toISOString() };
  }

  return {
    async convert(from, to) {
      for (const source of sources) {
        const have = kept.get(source.name);
        if (!have || now() - have.at >= FX_TTL_MS) {
          let asking = pending.get(source.name);
          if (!asking) {
            asking = refresh(source).finally(() => pending.delete(source.name));
            pending.set(source.name, asking);
          }
          await asking.catch((e) => console.warn(`fx: ${source.name} ${e instanceof Error ? e.message : e}`));
        }
        const rate = read(source, from, to, FX_TTL_MS);
        if (rate) return rate;
      }
      if (isBitcoin(to)) return null;
      return sources.map((source) => read(source, from, to, FX_STALE_MS)).find((rate) => rate !== null) ?? null;
    },
  };
}

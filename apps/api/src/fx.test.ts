import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FX_SOURCES, FX_STALE_MS, FX_TTL_MS, createFxService } from './fx';

const COINBASE = { data: { currency: 'USD', rates: { USD: '1', INR: '93.73', OMR: '0.384625', BTC: '0.00002' } } };
const ER_API = { result: 'success', rates: { USD: 1, INR: 93.63, OMR: 0.384497 } };

/** The two sources, each answering with what `answers` has for it, or failing for null. */
function service(answers: { coinbase: unknown; erApi: unknown }) {
  let time = 0;
  const asked: string[] = [];
  const fx = createFxService({
    now: () => time,
    fetch: (async (url: string) => {
      const [coinbase] = FX_SOURCES;
      asked.push(url === coinbase!.url ? 'coinbase' : 'er-api');
      const body = url === coinbase!.url ? answers.coinbase : answers.erApi;
      return body === null ? new Response('', { status: 500 }) : Response.json(body);
    }) as typeof fetch,
  });
  return { fx, asked, answers, wait: (ms: number) => void (time += ms) };
}

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

describe('exchange rates', () => {
  it('reads both ends off one table, whichever decimals they have', async () => {
    const { fx, asked } = service({ coinbase: COINBASE, erApi: ER_API });
    // 93.73 / 0.384625 rupees, in paise; and a rupee in baisa.
    expect(await fx.convert('OMR', 'INR')).toMatchObject({ from: 'OMR', to: 'INR', rate: 24369.2, provider: 'Coinbase' });
    expect((await fx.convert('INR', 'OMR'))!.rate).toBe(4.10354);
    expect((await fx.convert('USD', 'OMR'))!.rate).toBe(384.625);
    expect((await fx.convert('USD', 'BTC'))!.rate).toBe(2000);
    expect(asked).toEqual(['coinbase']);
  });

  it('asks a source once for everyone waiting, and again after ten minutes', async () => {
    const { fx, asked, wait } = service({ coinbase: COINBASE, erApi: ER_API });
    await Promise.all([fx.convert('USD', 'INR'), fx.convert('OMR', 'INR')]);
    expect(asked).toHaveLength(1);
    wait(FX_TTL_MS);
    await fx.convert('USD', 'INR');
    expect(asked).toHaveLength(2);
  });

  it('goes on to the next source when one is down, or hasn’t the currency', async () => {
    const down = service({ coinbase: null, erApi: ER_API });
    expect(await down.fx.convert('OMR', 'USD')).toMatchObject({ provider: 'ExchangeRate-API', rate: 260.080 });
    const without = service({ coinbase: { data: { rates: { USD: '1', INR: '93.73' } } }, erApi: ER_API });
    expect(await without.fx.convert('OMR', 'USD')).toMatchObject({ provider: 'ExchangeRate-API' });
  });

  it('uses a rate up to a day old when every source is down, but not for bitcoin', async () => {
    const { fx, answers, wait } = service({ coinbase: COINBASE, erApi: null });
    await fx.convert('USD', 'INR');
    answers.coinbase = null;
    wait(FX_TTL_MS);
    expect(await fx.convert('USD', 'INR')).toMatchObject({ rate: 9373, fetchedAt: '1970-01-01T00:00:00.000Z' });
    expect(await fx.convert('USD', 'BTC')).toBeNull();
    wait(FX_STALE_MS);
    expect(await fx.convert('USD', 'INR')).toBeNull();
  });

  it('has none when a source answers with something else', async () => {
    const { fx } = service({ coinbase: { error: 'busy' }, erApi: { rates: { USD: 1, INR: 0, OMR: 'n/a' } } });
    expect(await fx.convert('OMR', 'INR')).toBeNull();
  });
});

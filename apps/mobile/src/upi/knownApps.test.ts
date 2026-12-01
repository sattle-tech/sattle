import { describe, expect, it } from 'vitest';

import { createUpiAppsCache, sameApps } from './knownApps';
import type { UpiApp } from './upiApps';

const app = (name: string, takesLink = false, icon: string | null = null): UpiApp => ({
  packageName: `com.example.${name.toLowerCase()}`,
  name,
  icon,
  takesLink,
});

/** A phone the test answers by hand. */
function phone() {
  const asked: Array<{ resolve: (apps: UpiApp[] | null) => void; reject: (e: unknown) => void }> = [];
  const list = () => new Promise<UpiApp[] | null>((resolve, reject) => asked.push({ resolve, reject }));
  let t = 1_000_000;
  return { asked, list, now: () => t, pass: (ms: number) => (t += ms) };
}

describe('the phone’s UPI apps, asked for ahead', () => {
  it('keeps what the phone said for the sheet to open on', async () => {
    const p = phone();
    const cache = createUpiAppsCache(p.list, p.now);
    expect(cache.recent(60_000)).toBeUndefined();

    const ahead = cache.warm(60_000);
    p.asked[0]!.resolve([app('CRED', true), app('Google Pay')]);
    expect((await ahead)?.apps?.map((a) => a.name)).toEqual(['CRED', 'Google Pay']);
    expect(cache.recent(60_000)?.apps?.map((a) => a.name)).toEqual(['CRED', 'Google Pay']);
  });

  it('asks the phone once at a time, and not at all while its answer is fresh', async () => {
    const p = phone();
    const cache = createUpiAppsCache(p.list, p.now);
    const a = cache.warm(60_000);
    const b = cache.ask();
    expect(p.asked).toHaveLength(1);
    p.asked[0]!.resolve([app('CRED', true)]);
    await Promise.all([a, b]);

    p.pass(59_000);
    await cache.warm(60_000);
    expect(p.asked).toHaveLength(1);

    p.pass(2000);
    expect(cache.recent(60_000)).toBeUndefined();
    void cache.warm(60_000);
    expect(p.asked).toHaveLength(2);
  });

  it('asks again when the sheet does, whatever is kept, and keeps the newer answer', async () => {
    const p = phone();
    const cache = createUpiAppsCache(p.list, p.now);
    const ahead = cache.warm(60_000);
    p.asked[0]!.resolve([app('CRED', true), app('Google Pay')]);
    await ahead;

    // Google Pay was removed from the phone meanwhile.
    p.pass(5000);
    const now = cache.ask();
    expect(p.asked).toHaveLength(2);
    p.asked[1]!.resolve([app('CRED', true)]);
    expect((await now)?.apps?.map((a) => a.name)).toEqual(['CRED']);
    expect(cache.recent(60_000)?.apps?.map((a) => a.name)).toEqual(['CRED']);
  });

  it('keeps "can’t list them" as an answer, and a phone that couldn’t be asked as none', async () => {
    const p = phone();
    const cache = createUpiAppsCache(p.list, p.now);
    const none = cache.ask();
    p.asked[0]!.resolve(null);
    expect(await none).toEqual({ apps: null, at: expect.any(Number) });
    expect(cache.recent(60_000)?.apps).toBeNull();

    p.pass(100);
    const failed = cache.ask();
    p.asked[1]!.reject(new Error('module gone'));
    expect(await failed).toBeUndefined();
    // What it said before stands until it says something else.
    expect(cache.recent(60_000)?.apps).toBeNull();
  });

  it('has nothing to ask where apps can’t be opened at all', async () => {
    const cache = createUpiAppsCache(null);
    expect(await cache.ask()).toBeUndefined();
    expect(await cache.warm(60_000)).toBeUndefined();
    expect(cache.recent(60_000)).toBeUndefined();
  });

  it('a launcher that throws is a phone that couldn’t be asked', async () => {
    const cache = createUpiAppsCache(() => {
      throw new Error('no module');
    });
    expect(await cache.ask()).toBeUndefined();
  });
});

describe('sameApps', () => {
  it('is true for the same apps in the same order, paid the same way', () => {
    expect(sameApps([app('CRED', true), app('Paytm')], [app('CRED', true), app('Paytm')])).toBe(true);
    expect(sameApps(null, null)).toBe(true);
    expect(sameApps([], [])).toBe(true);
  });

  it('is false when an app came or went, changed how it’s paid, or got its icon', () => {
    expect(sameApps([app('CRED', true), app('Paytm')], [app('CRED', true)])).toBe(false);
    expect(sameApps([app('CRED', true)], [app('CRED', false)])).toBe(false);
    expect(sameApps([app('CRED', true)], [app('CRED', true, 'https://example.com/i.png')])).toBe(false);
    expect(sameApps(null, [])).toBe(false);
    expect(sameApps([], null)).toBe(false);
  });
});

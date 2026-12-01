import { afterEach, describe, expect, it, vi } from 'vitest';

import { CARRIED_FRESH_MS, carriedRead, carryRead, readCarried } from './carriedRead';

const NOW = 1_700_000_000_000;
const view = { groupName: 'Goa trip', members: [{ ref: 'r1', name: 'Priya' }] };
const raw = (over: Record<string, unknown> = {}) => JSON.stringify({ key: 'join:tok', value: view, at: NOW - 1000, ...over });

describe('a read carried across a page load', () => {
  it('is taken in while it’s recent', () => {
    expect(readCarried(raw(), NOW)).toEqual({ key: 'join:tok', value: view, at: NOW - 1000 });
    expect(readCarried(raw({ at: NOW - CARRIED_FRESH_MS }), NOW)).not.toBeNull();
  });

  it('isn’t once it’s old, or says it was read in the future', () => {
    expect(readCarried(raw({ at: NOW - CARRIED_FRESH_MS - 1 }), NOW)).toBeNull();
    expect(readCarried(raw({ at: NOW + 60_000 }), NOW)).toBeNull();
  });

  it('keeps an answer of null as an answer', () => {
    expect(readCarried(raw({ value: null }), NOW)).toEqual({ key: 'join:tok', value: null, at: NOW - 1000 });
  });

  it('is nothing when nothing was kept, or what’s there isn’t one', () => {
    expect(readCarried(null, NOW)).toBeNull();
    expect(readCarried(undefined, NOW)).toBeNull();
    expect(readCarried('', NOW)).toBeNull();
    expect(readCarried('not json', NOW)).toBeNull();
    expect(readCarried('null', NOW)).toBeNull();
    expect(readCarried('[]', NOW)).toBeNull();
    expect(readCarried(JSON.stringify({ key: 7, value: view, at: NOW }), NOW)).toBeNull();
    expect(readCarried(JSON.stringify({ key: 'join:tok', value: view, at: 'now' }), NOW)).toBeNull();
    expect(readCarried(JSON.stringify({ key: 'join:tok', at: NOW }), NOW)).toBeNull();
  });
});

describe('where it’s kept', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('does nothing where there’s no sessionStorage, as in the installed app', () => {
    vi.stubGlobal('sessionStorage', undefined);
    expect(() => carryRead('join:tok', view, NOW)).not.toThrow();
    expect(carriedRead(NOW)).toBeNull();
  });

  it('is kept for the tab, and only the last one', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    });
    carryRead('join:one', { groupName: 'One' }, NOW - 5000);
    carryRead('join:two', view, NOW - 1000);
    expect(carriedRead(NOW)).toEqual({ key: 'join:two', value: view, at: NOW - 1000 });
    expect(kept.size).toBe(1);
  });

  it('is nothing when storage is blocked, and the page carries on', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => carryRead('join:tok', view, NOW)).not.toThrow();
    expect(carriedRead(NOW)).toBeNull();
  });
});

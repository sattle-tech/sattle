import { describe, expect, it } from 'vitest';

import { FEEDBACK_LIMITS } from '@sattle/core';

import { shrink, type Size } from './shrink';

/** `n` bytes of nothing, in base64. */
const ofBytes = (n: number) => 'AAAA'.repeat(Math.floor(n / 3)) + ['', 'AA==', 'AAA='][n % 3]!;

/** Draws JPEGs of these sizes in bytes, in turn, and keeps what it was asked for. */
function drawing(...bytes: number[]) {
  const asked: { size: Size | null; quality: number }[] = [];
  const draw = async (size: Size | null, quality: number) => {
    asked.push({ size, quality });
    return ofBytes(bytes[asked.length - 1]!);
  };
  return { asked, draw };
}

const MOST = FEEDBACK_LIMITS.pictureBytes;

describe('shrink', () => {
  it('goes by the shorter side, so a long scrolled screenshot keeps its width', async () => {
    const tall = drawing(1000);
    expect(await shrink({ width: 1440, height: 9000 }, tall.draw)).toBe(ofBytes(1000));
    expect(tall.asked).toEqual([{ size: { width: 1080 }, quality: 0.8 }]);
    const wide = drawing(1000);
    await shrink({ width: 4000, height: 3000 }, wide.draw);
    expect(wide.asked[0]!.size).toEqual({ height: 1080 });
  });

  it('leaves one that’s small already at its own size', async () => {
    const { asked, draw } = drawing(MOST);
    expect(await shrink({ width: 720, height: 1600 }, draw)).toBe(ofBytes(MOST));
    expect(asked).toEqual([{ size: null, quality: 0.8 }]);
  });

  it('tries again, smaller, until the server would take it, and gives up when it never would', async () => {
    const third = drawing(MOST + 3, MOST + 3, MOST);
    expect(await shrink({ width: 1179, height: 2556 }, third.draw)).toBe(ofBytes(MOST));
    expect(third.asked.map((a) => a.size)).toEqual([{ width: 1080 }, { width: 1080 }, { width: 720 }]);
    expect(await shrink({ width: 1179, height: 90_000 }, drawing(MOST * 4, MOST * 3, MOST * 2, MOST + 3).draw)).toBeNull();
  });
});

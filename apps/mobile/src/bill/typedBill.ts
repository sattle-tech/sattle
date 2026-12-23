/**
 * For the tests: a bill typed out, as the words a phone's reader would find on
 * a picture of it. `gap` is how many spaces it takes to break a run of words,
 * which is one of the things readers differ in, and the rest is how the picture
 * was taken: 0.05 is one down for every twenty across.
 */

import type { BillPage, Word } from './rows';

/** A letter's width, a row's height and a letter's height, in pixels, as a scan of a bill has them. */
const [ACROSS, DOWN, TALL] = [14, 34, 22];

interface How {
  gap?: number;
  /** How far the picture is off straight. */
  lean?: number;
  /** How much more it leans at the foot than in the middle, and less at the top, as one taken from above does. */
  fan?: number;
  /** How far the middle of the paper is down from its sides, in pixels, as paper that curls is. */
  curl?: number;
}

export function typedBill(text: string, { gap = 2, lean = 0, fan = 0, curl = 0 }: How = {}): BillPage {
  const rows = text.split('\n');
  const wide = Math.max(...rows.map((r) => r.length)) * ACROSS;
  const lines: Array<{ words: Word[] }> = [];
  rows.forEach((row, r) => {
    const foot = (2 * r) / Math.max(1, rows.length - 1) - 1;
    let end = -Infinity;
    for (const m of row.matchAll(/\S+/g)) {
      // The rules between its parts are lines, not words.
      if (/^[-_=.*]{4,}$/.test(m[0])) continue;
      if (m.index - end >= gap) lines.push({ words: [] });
      const [x, width] = [m.index * ACROSS, m[0].length * ACROSS];
      const across = (x + width / 2) / wide;
      const y = r * DOWN + (lean + fan * foot) * x + curl * 4 * across * (1 - across);
      lines[lines.length - 1]!.words.push({ text: m[0], x, y, width, height: TALL });
      end = m.index + m[0].length;
    }
  });
  return { lines };
}

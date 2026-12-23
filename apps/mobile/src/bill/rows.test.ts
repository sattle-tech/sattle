import { describe, expect, it } from 'vitest';

import { rowsOf, type BillPage, type Word } from './rows';
import { typedBill } from './typedBill';

const texts = (page: BillPage) => rowsOf(page).map((r) => r.words.map((w) => w.text).join(' '));
const run = (x: number, y: number, ...words: string[]): { words: Word[] } => {
  let at = x;
  return {
    words: words.map((text) => {
      const word = { text, x: at, y, width: text.length * 14, height: 22 };
      at += word.width + 14;
      return word;
    }),
  };
};

const BILL = `
Masala Dosa         2    80.00      160.00
Filter Coffee       3    30.00       90.00
Butter Naan         4    45.00      180.00
`;
const ROWS = ['Masala Dosa 2 80.00 160.00', 'Filter Coffee 3 30.00 90.00', 'Butter Naan 4 45.00 180.00'];

describe('rowsOf', () => {
  it('puts a row back together from its parts, whatever order they come in', () => {
    const { lines } = typedBill(BILL);
    expect(texts({ lines })).toEqual(ROWS);
    expect(texts({ lines: [...lines].reverse() })).toEqual(ROWS);
  });

  it('follows the way the picture leans', () => {
    for (const lean of [0.08, 0.03, -0.03, -0.08]) expect(texts(typedBill(BILL, { lean })), String(lean)).toEqual(ROWS);
  });

  it('follows it from leaning one way at the top to the other at the foot', () => {
    // As a bill looks photographed from above. The names say little of how they lean: they're short, and the amounts are far off.
    const rows = Array.from({ length: 14 }, (_, i) => [`Item ${'ABCDEFGHIJKLMN'[i]}`, `${i + 1}0.00`]);
    const fan = (y: number) => 0.05 - (0.1 * y) / (13 * 40);
    const page = { lines: rows.flatMap(([name, amount], i) => [run(0, i * 40, ...name!.split(' ')), run(700, i * 40 + 700 * fan(i * 40), amount!)]) };
    expect(texts(page)).toEqual(rows.map((r) => r.join(' ')));
  });

  it('follows it when there’s no run long enough to say, only single words', () => {
    for (const lean of [0.05, -0.05]) expect(texts(typedBill(BILL, { gap: 1, lean })), String(lean)).toEqual(ROWS);
  });

  it('takes a page for flat and straight when there’s nothing on it to say otherwise', () => {
    const small = 'Item     Amount\nDosa     80.00\nTotal    80.00';
    expect(texts(typedBill(small))).toEqual(['Item Amount', 'Dosa 80.00', 'Total 80.00']);
  });

  it('doesn’t put one thing over another on the same row', () => {
    expect(texts({ lines: [run(0, 0, 'Paneer', 'Butter'), run(0, 26, 'Masala'), run(400, 2, '240.00')] })).toEqual(['Paneer Butter 240.00', 'Masala']);
  });

  it('passes over an empty word, and a page with nothing on it', () => {
    expect(texts({ lines: [{ words: [] }, run(0, 0, ' '), run(0, 40, 'Total')] })).toEqual(['Total']);
    expect(rowsOf({ lines: [] })).toEqual([]);
  });

  it('has letters from another alphabet that look like ours as ours', () => {
    expect(texts({ lines: [run(0, 0, 'Каарі')] })).toEqual(['Kaapi']);
  });
});

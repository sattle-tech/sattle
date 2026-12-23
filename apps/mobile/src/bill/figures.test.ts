import { describe, expect, it } from 'vitest';

import { mendWords, readFigure } from './figures';
import type { Word } from './rows';

const value = (text: string) => readFigure(text)?.value ?? null;

describe('readFigure', () => {
  it('reads an amount however it’s written', () => {
    for (const text of ['160.00', '₹160.00', 'Rs.160.00', 'Rs160', '160/-', '160/=', '160.00/-', '160-00', '·160.00', '*160.00', '160.00*', ':160.00']) expect(value(text), text).toBe(160);
    expect(value('1,250.00')).toBe(1250);
    expect(value('1,67,250.00')).toBe(167250);
    expect(value('1.250.00')).toBe(1250);
  });

  it('knows a percent, and an amount that’s taken off', () => {
    expect(readFigure('2.5%')).toMatchObject({ value: 2.5, percent: true });
    expect(readFigure('-26.36')).toMatchObject({ value: 26.36, minus: true });
    expect(readFigure('(26.36)')).toMatchObject({ value: 26.36, minus: true });
    // In brackets, a whole number is how many.
    expect(readFigure('(2)')).toMatchObject({ value: 2, minus: false });
  });

  it('puts right a letter that can only have been a digit', () => {
    expect(value('l6O.00')).toBe(160);
    expect(value('8O.OO')).toBe(80);
    // A point that came back as two dots, where it can't be the time.
    expect(value('162:00')).toBe(162);
    expect(value('22:47')).toBeNull();
    expect(value('S0.00')).toBe(50);
  });

  it('reads through what a slashed zero comes back as', () => {
    expect(value('80.0ął')).toBe(80);
    expect(value('630.00Šś₴')).toBe(630);
    expect(value('1320.0îŚ')).toBe(1320);
    expect(value('285.00v')).toBe(285);
    expect(value('996332îŘ')).toBe(996332);
    expect(readFigure('420.00%')).toMatchObject({ value: 420, percent: false });
  });

  it('reads a slashed seven, but not in a date', () => {
    expect(value('2/0.00')).toBe(270);
    expect(value('12/10/2026')).toBeNull();
  });

  it('isn’t for words with a number in them, sizes, or phone numbers', () => {
    for (const text of ['7up', 'B2B', '300ml', '2.25L', '15s', '300g', 'Table', 'Sl', 'S1', '9800000000', '-', '₹', '']) expect(value(text), text).toBeNull();
  });

  it('isn’t for a rule across the page, however long, and says so at once', () => {
    const at = performance.now();
    for (const text of ['1'.repeat(5000), '1.'.repeat(5000), '-'.repeat(5000), `1${'/'.repeat(5000)}a`]) expect(value(text)).toBeNull();
    expect(performance.now() - at).toBeLessThan(200);
  });

  it('says when it was written as rupees', () => {
    for (const text of ['₹160', 'Rs.160', 'INR160', '·160.00']) expect(readFigure(text)?.rupees, text).toBe(true);
    expect(readFigure('160.00')?.rupees).toBe(false);
  });
});

describe('mendWords', () => {
  /** Words side by side, a letter ten wide, with the gaps given in letters. */
  const row = (...parts: Array<string | number>): Word[] => {
    let x = 0;
    return parts.flatMap((p) => {
      if (typeof p === 'number') {
        x += p * 10;
        return [];
      }
      const word = { text: p, x, y: 0, width: p.length * 10, height: 20 };
      x += word.width;
      return [word];
    });
  };
  const mended = (...parts: Array<string | number>) => mendWords(row(...parts)).map((w) => w.text);

  it('puts back together a number that came in two', () => {
    expect(mended('160', 0.2, '.00')).toEqual(['160.00']);
    expect(mended('1,', 0.3, '250.00')).toEqual(['1,250.00']);
    expect(mended('5', 1, '%')).toEqual(['5%']);
  });

  it('leaves two numbers in two columns apart', () => {
    expect(mended('2', 3, '80.00', 3, '160.00')).toEqual(['2', '80.00', '160.00']);
  });

  it('takes a label from its number, and a times sign from both', () => {
    expect(mended('CGST@2.5%')).toEqual(['CGST', '@2.5%']);
    expect(mended('Total:704.00')).toEqual(['Total', '704.00']);
    expect(mended('2x80.00')).toEqual(['2', 'x', '80.00']);
  });

  it('takes how many from a name, on either side of it', () => {
    expect(mended('4xldli')).toEqual(['4', 'x', 'ldli']);
    expect(mended('Friesx2')).toEqual(['Fries', 'x', '2']);
    expect(mended('lx')).toEqual(['1', 'x']);
    expect(mended('Tex')).toEqual(['Tex']);
  });

  it('keeps each part where it was', () => {
    const [two, times, eighty] = mendWords(row('2x80.00'));
    expect([two!.x, times!.x, eighty!.x]).toEqual([0, 10, 20]);
  });
});

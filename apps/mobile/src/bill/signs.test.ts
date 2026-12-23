import { describe, expect, it } from 'vitest';

import { level, nothing, picked, plus, readings, type Option } from './signs';

const read = (said: string, value: number, rupees = false, none = false) => readings({ value, said, rupees }, none).map((o) => o.value / 100);
const likeliest = (options: readonly Option[]) => options.reduce((a, b) => (b.cost < a.cost ? b : a)).value / 100;

describe('what an amount could have been', () => {
  it('is what it says, and next to that without a 7 in front', () => {
    const options = readings({ value: 7553, said: '7553', rupees: false });
    expect(likeliest(options)).toBe(7553);
    expect(likeliest(options.filter((o) => o.value !== 7553_00))).toBe(553);
  });

  it('is what it says when the sign was seen, if anything is', () => {
    const [first, ...rest] = readings({ value: 7553, said: '₹7553', rupees: true });
    expect(first).toEqual({ value: 7553_00, cost: 0 });
    for (const o of rest) expect(o.cost).toBeGreaterThan(4);
  });

  it('is what’s after the letter, when one was read as a digit', () => {
    expect(likeliest(readings({ value: 2475, said: 'Z475', rupees: false }))).toBe(475);
  });

  it('has the 2 back that went with the sign', () => {
    expect(read('117', 117)).toContain(2117);
  });

  it('doesn’t leave a nought in front, or nothing at all', () => {
    expect(read('7053', 7053)).not.toContain(53);
    expect(read('70', 70)).not.toContain(0);
    // Unless it's a fee, which can be nothing.
    expect(read('70', 70, false, true)).toContain(0);
  });

  it('doesn’t take a digit from in front of a comma that was read', () => {
    expect(read('7,553', 7553)).not.toContain(553);
  });
});

describe('the sums they come to', () => {
  const options = (...values: Array<[number, number]>): Option[] => values.map(([value, cost]) => ({ value, cost }));

  it('each have the likeliest way there, and the next', () => {
    const { sums, cut } = plus(nothing(), [options([1, 0], [2, 1]), options([1, 0], [2, 3])], 10);
    expect([...sums.keys()].sort()).toEqual([2, 3, 4]);
    expect(sums.get(3)!.cost).toBe(1);
    expect(picked(sums.get(3)!.picks)).toEqual([2, 1]);
    expect(sums.get(3)!.next!.cost).toBe(3);
    expect(picked(sums.get(3)!.next!.picks)).toEqual([1, 2]);
    expect(cut).toBe(Infinity);
  });

  it('leave out what’s less likely than the limit', () => {
    expect([...plus(nothing(), [options([1, 0], [2, 5])], 4).sums.keys()]).toEqual([1]);
  });

  it('say how likely the first of those is that there were too many of to keep', () => {
    const many = Array.from({ length: 14 }, (_, i) => options([0, 0], [2 ** i, i + 1]));
    const { sums, cut } = plus(nothing(), many, 1000);
    expect(sums.size).toBe(3000);
    expect(Math.max(...[...sums.values()].map((s) => s.cost))).toBeLessThanOrEqual(cut);
  });
});

it('levels options against the likeliest, each amount once', () => {
  expect(level([{ value: 5, cost: 3 }, { value: 7, cost: 2 }, { value: 5, cost: 4 }])).toEqual([{ value: 5, cost: 1 }, { value: 7, cost: 0 }]);
});

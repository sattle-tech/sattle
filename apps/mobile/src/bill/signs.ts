/**
 * The rupee sign, where the reader took it for something else.
 *
 * Google's text reader doesn't know the sign. On a screen of an order, "₹553"
 * comes back as "553" most of the time, as "7553" one time in five, and as
 * "Z553" or "T553" now and then; and "₹2,117" can lose the 2 along with it.
 * No amount can be told by itself, but a bill says everything twice: the items
 * come to its subtotal, and with what's under them they come to its total. So
 * this lists what each amount could have been, with how unlikely each of those
 * is, and finds the likeliest that makes both of those true. When two of them
 * are about as likely, it doesn't know, and says so.
 *
 * How unlikely is in nats: what's a tenth as likely costs 2.3 more.
 */

/** What an amount could have been, in paise. */
export interface Option {
  value: number;
  cost: number;
}

/** What was picked, from the last back to the first. */
interface Picks {
  value: number;
  before: Picks | null;
}

interface State {
  cost: number;
  picks: Picks | null;
  /** The next likeliest way to the same sum. */
  next: { cost: number; picks: Picks | null } | null;
}

/** More sums than this aren't gone on with, only the likeliest of them. */
const MOST = 3000;

/** Every sum these can come to, with the likeliest way to it. `cut` is what the likeliest of those that were dropped would have cost. */
export interface Sums {
  sums: Map<number, State>;
  cut: number;
}

export const nothing = (): Sums => ({ sums: new Map([[0, { cost: 0, picks: null, next: null }]]), cut: Infinity });

/** The same options with the likeliest at nothing, so that a cost is by how much it's less likely than the best there is. */
export function level(options: readonly Option[]): Option[] {
  const least = Math.min(...options.map((o) => o.cost));
  const by = new Map<number, number>();
  for (const o of options) by.set(o.value, Math.min(by.get(o.value) ?? Infinity, o.cost - least));
  return [...by].map(([value, cost]) => ({ value, cost }));
}

/** Keeps the two likeliest ways to a sum. */
function keep(sums: Map<number, State>, sum: number, cost: number, value: number, before: Picks | null) {
  const same = sums.get(sum);
  if (!same) sums.set(sum, { cost, picks: { value, before }, next: null });
  else if (cost <= same.cost) {
    same.next = { cost: same.cost, picks: same.picks };
    same.cost = cost;
    same.picks = { value, before };
  } else if (!same.next || cost <= same.next.cost) same.next = { cost, picks: { value, before } };
}

/** Adds amounts to sums, each as every one of its options. */
export function plus(from: Sums, amounts: ReadonlyArray<readonly Option[]>, limit: number): Sums {
  let { sums, cut } = from;
  for (const options of amounts) {
    const next = new Map<number, State>();
    for (const [sum, state] of sums) {
      for (const o of options) {
        const cost = state.cost + o.cost;
        if (cost > limit) continue;
        if (state.next) keep(next, sum + o.value, state.next.cost + o.cost, o.value, state.next.picks);
        keep(next, sum + o.value, cost, o.value, state.picks);
      }
    }
    if (next.size > MOST) {
      const all = [...next].sort((a, b) => a[1].cost - b[1].cost);
      cut = Math.min(cut, all[MOST]![1].cost);
      sums = new Map(all.slice(0, MOST));
    } else sums = next;
  }
  return { sums, cut };
}

export const picked = (picks: Picks | null): number[] => {
  const out: number[] = [];
  for (let p = picks; p; p = p.before) out.push(p.value);
  return out.reverse();
};

/** What the sign comes back as when it's taken for a digit, and how unlikely each of those is. */
const AS_DIGIT: Record<string, number> = { '7': 1.4, '1': 5, '2': 5.3 };
const AS_ANOTHER = 6.5;
/** With the first digit of the amount gone along with it, a 2. */
const LOST_TWO = 3.7;
/** With the amount that's crossed out before it. */
const RUN_ON = 6;

/** With that digit being one after all, on a bill where the sign comes back as something each time. */
const A_DIGIT = 2.5;

/** What an amount could have been, by how it was read: with its sign seen, lost, or taken for the digit in front. `none` is whether it can be nothing. */
export function readings({ value, whole: all, said, rupees }: { value: number; whole?: number; said: string; rupees: boolean }, none = false): Option[] {
  const paise = Math.round(value * 100);
  if (all !== undefined) return [{ value: paise, cost: 0 }, { value: Math.round(all * 100), cost: A_DIGIT }];
  const whole = String(Math.floor(value));
  const part = paise % 100;
  const [, lead = '', run = ''] = /^[-–−(+]*(\D?)([\d,]*)/.exec(said) ?? [];
  const front = run.replace(/,/g, '');
  const rest = whole.slice(1);
  const less = (rest === '' ? false : rest === '0' ? none : !rest.startsWith('0')) && !(front.length === whole.length && /^\D*\d,/.test(said)) ? Number(rest) * 100 + part : null;
  // "Z475" was read as 2475, for want of anything else a Z could be.
  if (lead !== '' && !rupees) return less !== null && whole.length > front.length && !/^[.,]/.test(lead) ? [{ value: less, cost: 0.3 }, { value: paise, cost: 3 }] : [{ value: paise, cost: 0 }];
  // A fee can have what it was before run together with it: "₹50 ₹30" as "5030".
  const ends = none && whole.length > 1 ? [1, 2, 3].flatMap((n) => (n < whole.length && (n === 1 || whole.at(-n) !== '0') && Number(whole.slice(0, -n)) > Number(whole.slice(-n)) ? [{ value: Number(whole.slice(-n)) * 100 + part, cost: RUN_ON }] : [])) : [];
  if (rupees) return [{ value: paise, cost: 0 }, ...(less === null ? [] : [{ value: less, cost: whole[0] === '7' ? 4.5 : 7 }]), ...ends];
  const out: Option[] = [{ value: paise, cost: 0.5 }, ...ends];
  if (less !== null) out.push({ value: less, cost: AS_DIGIT[whole[0]!] ?? AS_ANOTHER });
  if (value >= 1 && value < 10_000) out.push({ value: paise + 2 * 10 ** (whole.length + 2), cost: LOST_TWO });
  return out;
}

/** How unlikely an amount is by its size alone, where most are about `usual` rupees. */
export const size = (paise: number, usual: number, spread: number) => {
  const rupees = Math.abs(paise) / 100;
  return rupees < 0.01 ? 1.9 : Math.log(Math.max(1, rupees)) + (Math.log(rupees / usual) / spread) ** 2 / 2 + Math.log(2.5 * spread);
};

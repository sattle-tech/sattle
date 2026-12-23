/**
 * What each person comes to on a bill split by item, or on a few of them
 * together: the food's and the bar's.
 *
 * A line is shared equally between whoever had it. What's under the lines,
 * GST, a service charge, a discount, a round off, is on that bill as a whole,
 * so each person takes it in proportion to what they had on it: someone who
 * had a ₹100 juice pays the GST on that, not a part of the GST on someone
 * else's ₹900 fish, and nothing of the VAT on the bar's bill. Where one bill
 * has GST on the food and VAT on the drinks, it doesn't say which line has
 * which, so there both go by what everyone had.
 *
 * Nothing is rounded until each person's parts are all together. Then
 * whoever is owed the most of a paisa gets the odd ones, and between equals
 * the first in the group's order, so the shares add up to the bills exactly
 * and nobody is a whole paisa out. While a line still has nobody on it, what
 * the others come to doesn't wait for it, and doesn't change once it's given
 * to someone: the charges on that line are its own.
 *
 * All amounts are whole paise (or cents, or sats). Pure, so it runs under
 * vitest.
 */

export interface BillLine {
  price: number;
  /** The members who had it. */
  who: readonly string[];
}

export interface BillToShare {
  lines: readonly BillLine[];
  /** What's added below the lines, and what's taken off as a negative. */
  under: readonly number[];
}

export interface BillShares {
  /** The lines alone, of all of them, before anything under them. */
  lines: number;
  /** What it all comes to. What's under a bill with no line over it is on nothing, and isn't in it. */
  total: number;
  /** What each member comes to. They add up to `total` once every line with a price has someone on it. */
  each: Map<string, number>;
}

/** Less of a paisa than this is the arithmetic's, and nobody's. */
const HAIR = 1e-6;

/** `memberIds` are in the group's order. */
export function shareBills(bills: readonly BillToShare[], memberIds: readonly string[]): BillShares {
  const exact = new Map<string, number>(memberIds.map((id) => [id, 0]));
  let lines = 0;
  let total = 0;
  let given = true;
  for (const bill of bills) {
    const priced = bill.lines.filter((l) => l.price > 0);
    const sum = priced.reduce((a, l) => a + l.price, 0);
    if (sum === 0) continue;
    const comes = sum + bill.under.reduce((a, b) => a + b, 0);
    lines += sum;
    total += comes;
    for (const line of priced) {
      const who = memberIds.filter((id) => line.who.includes(id));
      if (who.length === 0) given = false;
      for (const id of who) exact.set(id, exact.get(id)! + (line.price * comes) / sum / who.length);
    }
  }

  const each = new Map([...exact].map(([id, amount]) => [id, Math.floor(amount + HAIR)]));
  // Only once it's all given out: until then what's left over belongs to the lines nobody has yet.
  if (given) {
    const part = (id: string) => Math.round((exact.get(id)! - each.get(id)!) / HAIR);
    const most = memberIds.filter((id) => exact.get(id) !== 0).map((id) => ({ id, part: part(id) })).sort((a, b) => b.part - a.part);
    let left = total - [...each.values()].reduce((a, b) => a + b, 0);
    for (const { id } of most) {
      if (left <= 0) break;
      each.set(id, each.get(id)! + 1);
      left--;
    }
    // There's never this much left of any amount a person could pay. Of one that's past what numbers hold whole, someone has it.
    if (left !== 0 && most[0]) each.set(most[0].id, each.get(most[0].id)! + left);
  }
  return { lines, total, each };
}

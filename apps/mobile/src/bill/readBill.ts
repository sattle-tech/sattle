/**
 * A bill's items, and what's under them, from the words a phone read off a
 * picture of it.
 *
 * Indian bills all say the same things in a hundred layouts: columns in any
 * order or none, a name over two rows, how many before it or after it or on a
 * row of its own, GST in one line or two or only as a percent, two rows called
 * Total. And no reader gets every figure right. So nothing here leans on one
 * thing being where it's expected. What it leans on is that a bill adds up:
 *
 *   2 × 80.00 is 160.00             which figure on a row is the price
 *   the items come to the subtotal  whether they were all read, and read right
 *   items and charges come to the   which charges are on top, and which are
 *   total                           only said, as with GST already in the prices
 *
 * Where a figure doesn't fit, and there's one likely way for it to have been
 * misread, it's put right. Where the bill can't be made to add up, what was
 * read is given as it was, with the total the bill says, and the page it's
 * shown on says that they differ.
 *
 * Amounts are whole paise. Pure, so it runs under vitest.
 */

import { letterWidth, mendWords, readFigure, type Figure } from './figures';
import { level, nothing, picked, plus, readings, size, type Option } from './signs';
import { columnOf, kindOf, nearly, plain, type Column, type Kind } from './labels';
import { median, right, rowsOf, type BillPage, type Row, type Word } from './rows';

export interface BillItem {
  /** Empty when only its figures could be read. */
  name: string;
  quantity: number;
  /** For all of them: the row's amount, not each one's. */
  price: number;
}

/** What's under the items: GST, a service charge, a discount, a round off. */
export interface BillCharge {
  /** "GST 5%", "Service charge 10%", "Discount". */
  label: string;
  /** Below nothing for what's taken off. */
  amount: number;
}

export interface Bill {
  /** Who it's from, as printed at the top. */
  place: string | null;
  items: BillItem[];
  charges: BillCharge[];
  /** What it says it comes to, when that could be read. */
  total: number | null;
  /** It shows GST that its prices already have in them, so there's none in `charges`. */
  taxInside: boolean;
}

const TAXES: readonly Kind[] = ['gst', 'vat', 'cess', 'tax'];
const CHARGES: readonly Kind[] = [...TAXES, 'service', 'discount', 'charge', 'tip', 'round'];
const SUMS: readonly Kind[] = ['subtotal', 'total'];

const add = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const paise = (f: Figure) => Math.round(f.value * 100);

// ---------------------------------------------------------------------------
// Rows as lines: a name, and the figures after it.

/** What can stand among a row's figures without ending them: a times sign, the rupee sign, what a quantity is in. */
const FILLER = /^(?:x|×|\*|@|=|₹|rs?\.?|inr|nos?\.?|pcs?\.?|p[l1i|]ts?\.?|ea\.?|kgs?\.?|gms?\.?|ltr?s?\.?|btls?\.?|[^\p{L}\p{N}(]+|.?[^\x00-\x7F\u0900-\u0DFF].?)$/iu;

/** A date or a time. And not a half of something, or a quarter: "Tandoori Chicken 1/2". */
const WHEN = /^(?![13]\/[24]$)\d{1,2}[:/-]\d{1,2}(?:[:/-]\d{2,4})?(?:[ap]m?)?$|^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|^\d{1,2}-?[a-z]{3,9}[-,']*\d{2,4}$/i;

/** What's called by a number. */
const NUMBERED = /^(?:7 up|8 pm|100 pipers|5 star|50 50|3 roses)\b/i;

interface Line {
  /** Its words before the figures it ends in, without the numbers in front of them. */
  name: Word[];
  /** Numbers in front of the name: its place in the list, or how many. */
  leads: Figure[];
  /** Whether a times sign says that the last of those is how many. */
  times: boolean;
  /** The figures it ends in. */
  figures: Figure[];
  /** All its words from the first of those on, each with its figure if it is one. */
  rest: Array<{ text: string; figure: Figure | null }>;
  /** The gap before the first of those, in letters. */
  gap: number;
  /** Every figure on it, wherever. */
  all: Figure[];
  /** All of it, as it was read. */
  text: string;
  kind: Kind | null;
  /** The columns it names, when it's the row over them, and where each begins. */
  columns: Array<{ column: Column; x: number; left: number }> | null;
  /** How far down the page it is, and how tall its letters are. */
  y: number;
  height: number;
}

function toLine(words: readonly Word[], figures: ReadonlyArray<Figure | null>, { at: y, height }: Row): Line {
  let from = words.length;
  while (from > 0 && (figures[from - 1] || FILLER.test(words[from - 1]!.text))) from--;
  let start = 0;
  let times = false;
  // "[8 Pcs]" is the rest of a name, not eight of something.
  while (start < Math.min(from, 2) && figures[start] && !figures[start]!.percent && !/^[[(]/.test(words[start]!.text) && !NUMBERED.test(`${words[start]!.text} ${words[start + 1]?.text}`)) {
    start++;
    for (; start < from && FILLER.test(words[start]!.text); start++) times ||= /^[x×*]$/i.test(words[start]!.text);
  }
  // A shop's own number for a thing, before its name: 8901491100001.
  const name = words.slice(start, from).filter((w) => !/^\d{8,14}$/.test(w.text));
  const last = name[name.length - 1];
  const first = figures.findIndex((f, i) => i >= from && f !== null);
  const all = figures.filter((f): f is Figure => f !== null);
  const columns = words.flatMap((w, i) => {
    const column = figures[i] ? null : columnOf(w.text);
    return column ? [{ column, x: w.x + w.width / 2, left: w.x, word: i }] : [];
  });
  const kinds = new Set(columns.map((c) => c.column).filter((c) => !['number', 'code', 'tax', 'batch'].includes(c)));
  // "Item Total" is a subtotal whose amount couldn't be read, and not two columns: those stand apart.
  const apart = () => {
    const [from, to] = [columns[0]!.word, columns[columns.length - 1]!.word];
    return words.slice(from, to).some((w, i) => words[from + i + 1]!.x - right(w) > 2 * letterWidth(w));
  };
  return {
    name,
    leads: figures.slice(0, start).filter((f): f is Figure => f !== null),
    times,
    figures: figures.slice(from).filter((f): f is Figure => f !== null),
    rest: words.slice(from).map((w, i) => ({ text: w.text, figure: figures[from + i]! })),
    gap: last && first >= 0 ? (words[first]!.x - right(last)) / letterWidth(last) : Infinity,
    all,
    text: textOf(words.map((w) => w.text)),
    kind: kindOf(words.filter((_, i) => !figures[i]).map((w) => w.text)) ?? (words.some((w, i) => !figures[i] && WHEN.test(w.text)) ? 'about' : null),
    // "Tax details (included in price)" has two such words in it as well.
    columns: kinds.size >= 2 && (kinds.has('amount') || kinds.has('quantity')) && all.length === 0 && (kinds.size > 2 || apart()) ? columns : null,
    y,
    height,
  };
}

/**
 * An amount that came back as no number at all, put right from what's before
 * it: "2 | 60 | 1:20" is 120, and so is "60 | 1:20".
 */
function mendAmount(words: readonly Word[], figures: Array<Figure | null>) {
  const n = words.length - 1;
  const last = words[n];
  const [q, rate] = [figures[n - 2], figures[n - 1]];
  if (!last || figures[n] || !/^\d\D*\d.*\d$/.test(last.text) || last.text.length > 12 || /\p{L}/u.test(last.text) || !rate || rate.percent || rate.value < 5) return;
  const said = Number(last.text.replace(/\D/g, ''));
  const value = q && isCount(q) && q.places === 0 ? q.value * rate.value : said % rate.value === 0 ? said : null;
  if (value !== null) figures[n] = { ...rate, value: Math.round(value * 100) / 100, said: '', x: last.x, right: right(last) };
}

/** How many, run together with what one costs: "2295.00  590.00" is two at 295.00. */
function partCount(words: Word[], figures: Array<Figure | null>) {
  const n = words.length - 1;
  const [glued, amount] = [figures[n - 1], figures[n]];
  const m = /^(\d{1,2})(\d+[.,]\d\d)$/.exec(words[n - 1]?.text ?? '');
  if (!m || !glued || !amount || amount.percent || figures.slice(0, n - 1).some((f, i) => f && i > 0)) return;
  for (const cut of [1, 2]) {
    const text = words[n - 1]!.text;
    const [q, rate] = [Number(text.slice(0, cut)), readFigure(text.slice(cut))];
    if (!rate || rate.value < 1 || /^0/.test(text.slice(cut)) || q < 1 || Math.abs(q * rate.value - amount.value) > 0.006 * q) continue;
    const word = words[n - 1]!;
    const at = word.x + (cut * word.width) / text.length;
    words.splice(n - 1, 1, { ...word, text: text.slice(0, cut), width: at - word.x }, { ...word, text: text.slice(cut), x: at, width: right(word) - at });
    figures.splice(n - 1, 1, { ...glued, value: q, places: 0, said: text.slice(0, cut), right: at }, { ...glued, ...rate, said: text.slice(cut), x: at });
    return;
  }
}

/** An amount with a letter in front that a rupee sign can come back as: "T553", "Z475" and "R1,250.00". */
const LETTERED = /^([-–−]?)[EFRTZHB{](\d[\d,]*(?:[.,]\d\d)?)$/;
/** An amount with any mark in front but the sign itself, a minus or a bracket: "·280.00", "R280.00", "₴450.00". */
const MARKED = /^[^\d\s+(−–₹-]\d[\d,]*[.,]\d\d$/u;
/** And one with a digit in front that can be the sign, on a bill where the others have such marks: "7440.00", "21,395" and "244.0îŚš", and not "7,440". */
const MIXED = /^(-?)[270](\d{2,}(?:,\d{2,3})*(?:[.,]\d(?:\d|[^\x00-\x7F]{1,3}))?|\d(?:,\d{2,3})+(?:\.\d\d)?)$/;

/**
 * A row's lines. One, unless it says two things side by side: "Total Qty: 9
 * Sub Total 1973.00". What `sign` fits is read with what's in front of the
 * amount as its rupee sign, and not as the digit it is or looks like.
 */
function linesOf(row: Row, sign?: RegExp): Line[] {
  let words = mendWords(row.words);
  const figures = words.map((w): Figure | null => {
    const text = sign ? w.text.replace(sign, '$1₹$2') : w.text;
    const read = readFigure(text);
    return read && { ...read, said: w.text, x: w.x, right: right(w), ...(sign === MIXED && text !== w.text ? { whole: readFigure(w.text)?.value } : {}) };
  });
  // Which tax it's in, "Dr" on a hotel's, or the number on its packet: "45.00 A".
  if (/^(?:[A-Z]\.?|[DC]r\.?|\d{8,14})$/.test(words[words.length - 1]?.text ?? '') && figures[words.length - 2]?.places === 2) {
    words = words.slice(0, -1);
    figures.pop();
  }
  mendAmount(words, figures);
  partCount(words, figures);
  // Nobody has less than none of something. The dash is a mark on the paper: "-1  75.00  75.00".
  const lastAt = Math.max(-1, ...figures.map((f, i) => (f && !f.percent ? i : -1)));
  figures.forEach((f, i) => {
    if (f?.minus && f.places === 0 && f.value < 100 && i < lastAt) figures[i] = { ...f, minus: false };
  });
  const isWord = (i: number) => !figures[i] && !FILLER.test(words[i]!.text);
  const starts = [0];
  for (let i = 1; i < words.length; i++) {
    // "CGST 9% SVC 14.27" is one thing: a percent isn't what something comes to.
    if (!isWord(i) || isWord(i - 1) || !figures.slice(starts[starts.length - 1]!, i).some((f) => f && !f.percent)) continue;
    let end = i;
    while (end < words.length && isWord(end)) end++;
    const kind = end < words.length ? kindOf(words.slice(i, end).map((w) => w.text)) : null;
    if (kind && (SUMS.includes(kind) || CHARGES.includes(kind))) starts.push(i);
  }
  // A thing with its own GST named on its row, and then what it comes to: "Kettle 1 846.61 9% CGST 76.19 999.00".
  const names = starts.map((from, i) => words.slice(from, starts[i + 1]).filter((_, n) => isWord(from + n)).map((w) => w.text));
  const end = words.length - 1;
  if (names.length > 1 && kindOf(names[0]!) === null && names.slice(1).every((n) => TAXES.includes(kindOf(n)!)) && figures[end] && !figures[end]!.percent && figures[end - 1] && !figures[end - 1]!.percent) {
    let to = starts[1]!;
    while (figures[to - 1]?.percent) to--;
    return [toLine([...words.slice(0, to), words[end]!], [...figures.slice(0, to), figures[end]!], row)];
  }
  return starts.map((from, i) => toLine(words.slice(from, starts[i + 1]), figures.slice(from, starts[i + 1]), row));
}

// ---------------------------------------------------------------------------
// What a row's figures come to.

interface Priced {
  quantity: number | null;
  price: number;
  /** Its quantity times its rate is its amount, so all three were read right. */
  sure: boolean;
  /** Quantity times rate, when they're there and it isn't the amount. */
  byRate: number | null;
  /** What one costs, when the row says that and not how many. */
  each: number | null;
  /** How many the row's own figures come to, when it has what they cost before a discount or GST of its own. */
  many: number | null;
  /** The figure the price was read from. */
  from: Figure;
  /** The last figure on the row, when that isn't the price: what's paid after its own discount or GST. */
  last: number;
  /** What's at the front that belongs to the name: Chicken 65, Water 1 LTR. */
  inName: string[];
}

/** Whether a figure could be how many of something: a small whole number, or a weight. With a rupee sign it's what one cost before. */
const isCount = (f: Figure) => !f.percent && !f.minus && !(f.rupees && f.value > 12) && f.value > 0 && f.value < (f.places === 0 ? 500 : f.value % 1 === 0 || f.places === 3 ? 100 : 20);

/** Whether a quantity and a rate make an amount. A rate is rounded, so three at 33.33 can be 100. */
const makes = (q: Figure, r: Figure, amount: Figure) => Math.abs(q.value * r.value - amount.value) <= (r.vague ? 0.095 : 0.006) * (r.value === 1 ? 1 : Math.max(1, q.value)) + (amount.vague ? 0.095 : 0);

function priceOf(line: Line, columns: Line['columns']): Priced | null {
  let figs = line.figures.filter((f) => !f.percent);
  const money = figs.some((f) => f.places === 2);
  // A code for the kind of thing it is, as GST asks for: 996331.
  if (money || columns?.some((c) => c.column === 'code')) figs = figs.filter((f, i) => i === figs.length - 1 || f.places > 0 || f.value < 1000);
  const amount = figs[figs.length - 1];
  if (!amount) return null;
  const last = paise(amount);
  /** What's before a figure on the row, as the end of the name. */
  const upTo = (f: Figure) => line.rest.slice(0, line.rest.findIndex((w) => w.figure === f)).flatMap((w) => (/[\p{L}\p{N}]/u.test(w.text) ? [w.text] : []));

  // The columns' own names: in their order when there's a figure for each, or by what's over it. With GST in columns of its own, three figures can be any three.
  const named = columns?.filter((c) => c.column === 'quantity' || c.column === 'rate' || c.column === 'amount') ?? [];
  const columnFor = (f: Figure): Column | null => {
    if (named.length === 0) return null;
    const at = figs.indexOf(f);
    const own = at >= 0 && figs.length === named.length && !columns!.some((c) => c.column === 'tax') ? named[at]! : [...columns!].sort((a, b) => Math.abs(a.x - (f.x + f.right) / 2) - Math.abs(b.x - (f.x + f.right) / 2))[0]!;
    return own.column;
  };

  // Quantity times rate is the amount, whichever three they are. The closest to the end that fits, and a whole number for how many.
  let best: { q: Figure; rate: Figure; amount: Figure; at: number; score: number } | null = null;
  const counts = [...line.leads, ...figs];
  for (let k = 1; k < figs.length; k++) {
    for (let j = 0; j < k; j++) {
      for (const q of counts) {
        const i = figs.indexOf(q);
        if (i === j || i >= k || !isCount(q) || figs[j]!.value <= 0 || figs[k]!.value <= 0 || !makes(q, figs[j]!, figs[k]!)) continue;
        // Six percent of GST, on a row where 12.50 off comes to 75.00 with it.
        if (q.places === 2 && columnFor(q) === 'tax') continue;
        const at = i < 0 ? j : Math.min(i, j);
        // One at 279.00 is 279.00, and so is any figure that's there twice. With money before it, it's CGST and SGST.
        const twice = (q.value === 1 || figs[j]!.value === 1) && figs.slice(0, Math.max(i, j)).some((f) => f !== q && f !== figs[j] && f.places === 2);
        if (twice) continue;
        // How many is next to what one costs, mostly less than it, and mostly whole: in "Water 1 LTR  1.00  20.00  20.00" it's the second one.
        const score = 20 * k + (columnFor(q) === 'quantity' ? 6 : 0) + (q.value <= figs[j]!.value ? 4 : 0) + (Math.abs(i - j) === 1 ? 4 : 0) + (q.places === 2 ? 0 : 3);
        if (!best || score > best.score) best = { q, rate: figs[j]!, amount: figs[k]!, at, score };
      }
    }
  }
  // Cut off at the edge of the paper, the amount is what the other two make: 1.00 at 104.76 is that, and not "104.7€".
  if (best) return { quantity: best.q.value, price: best.amount.vague && !best.rate.vague ? Math.round(best.q.value * best.rate.value * 100) : paise(best.amount), sure: true, byRate: null, each: null, many: null, from: best.amount, last, inName: figs.slice(0, best.at).some((f) => f.places !== 2) ? upTo(figs[best.at]!) : [] };

  const before = figs.slice(0, -1);
  // A number closer to the name than to what's after it is part of the name: Chicken 65, Coke 300.
  let inName: string[] = [];
  const first = before[0];
  if (first && first.places === 0) {
    const letter = (first.right - first.x) / Math.max(1, String(first.value).length);
    // And there's a dish by that name.
    if ((line.gap < 0.6 * ((figs[1]!.x - first.right) / letter) && line.gap < 2 && (first.value > 12 || before.length > 1)) || (first.value === 65 && !columns && line.rest[0]?.figure === first)) {
      before.shift();
      inName = upTo(figs[1]!);
    }
  }
  // A number alone before the amount is how many in "2 | 120", and what one costs in "25 | 75": there's seldom more of a thing than the rupees it costs.
  const costs = (f: Figure) => {
    const times = amount.value / f.value;
    return before.length === 1 && Math.abs(times - Math.round(times)) < 0.01 * times && times <= f.value;
  };
  const likely = before.filter((f) => isCount(f) && !(costs(f) && f.places > 0) && (columnFor(f) === 'quantity' ? f.value !== amount.value : columnFor(f) === null && f.places !== 2 && !costs(f)));
  // The one that's under the column's name, on a bill with so many of them that others are near it.
  const under = named.find((c) => c.column === 'quantity');
  const quantity = (under ? likely.sort((a, b) => Math.abs((a.x + a.right) / 2 - under.x) - Math.abs((b.x + b.right) / 2 - under.x)) : likely)[0] ?? null;
  // What's under a third of a price before it isn't what one costs, but what comes off that or the GST on it, and
  // what's there twice is CGST and SGST. With those at 2.5%, every amount there is comes to 42 of them.
  const prices = before.filter((f) => f !== quantity && f.value > 0);
  const small = (f: Figure) => prices.slice(0, prices.indexOf(f)).some((b) => b.places === f.places && b.value > 3 * f.value && b.value < 4 * amount.value);
  const rate = [...prices].reverse().find((f) => !small(f) && prices.every((b) => b === f || b.value !== f.value));
  // 45.00 | 180.00 | 18.00 | 162.00 | 4.05 | 4.05 | 170.10 is four of them, whatever they come to in the end.
  const [one, gross] = prices;
  const many = prices.length > 2 && one!.places === 2 && gross!.places === 2 && gross!.value > 0.7 * amount.value ? countOf(paise(gross!), paise(one!)) : null;
  const byRate = quantity && rate ? Math.round(quantity.value * rate.value * 100) : null;
  const priced = rate && rate.places === amount.places && (columnFor(rate) ?? 'rate') === 'rate';
  return { quantity: quantity?.value ?? null, price: last, sure: false, byRate, each: priced ? paise(rate) : null, many, from: amount, last, inName };
}

/**
 * How many there are, from the price and what one costs, or null when that
 * doesn't come out even. A digit standing alone is what a reader misses most,
 * and that's the whole of the column that says how many.
 */
function countOf(price: number, each: number | null): number | null {
  const n = each ? Math.round(price / each) : 0;
  return n >= 1 && n < 100 && Math.abs(n * each! - price) <= 0.003 * price ? n : null;
}

// ---------------------------------------------------------------------------
// Which rows are items, and which are under them.

interface Item extends Priced {
  words: string[];
  leads: Figure[];
  times: boolean;
  /** The row its price is on. */
  at: number;
}

/** Something under the items. */
interface Under {
  kind: Kind;
  words: string[];
  percent: number | null;
  /** Never below nothing: `minus` says which way it goes. */
  amount: number | null;
  /** The last digit of it is a guess. */
  vague: boolean;
  minus: boolean;
  /**
   * What it is isn't known by its name. It's a `fee` by where it is, "Zomato Gold  30", and it can be taken off
   * instead: "Happy Hours  700.00". An `aside` is a row about something else, which can be that too: "Gift card  250".
   */
  unsure?: 'fee' | 'aside';
  /** The figure the amount was read from. */
  from: Figure | null;
  at: number;
}

/** Something the bill says it comes to. */
interface Sum {
  value: number;
  /** Named as the last word on it: Grand Total, Net Payable. */
  final: boolean;
  from: Figure | null;
  at: number;
}

interface Sorted {
  items: Item[];
  unders: Under[];
  /** Those with a name and no amount that could be read. */
  blank: Under[];
  /** Rows about something else, under the items and with an amount. */
  asides: Under[];
  subtotals: Sum[];
  totals: Sum[];
  /** Whether it has a total by name whose amount couldn't be read. */
  unread: boolean;
  /** Every amount on the rows about how it was paid. */
  paid: number[];
  /** Where the first item is, and the columns' names if they're over it. */
  start: number;
  columns: Line['columns'];
}

/** CGST and SGST side by side as the one amount they come to: "5% (673.95)  16.85  16.85". What it's on, if that's there, is left out. */
function bothHalves(figures: readonly Figure[]): Figure[] {
  const bare = figures.filter((f) => !f.percent);
  const [a, b] = bare.slice(-2);
  return a && b && a.value === b.value ? [...figures.filter((f) => f.percent), { ...b, value: a.value + b.value, minus: false }] : [...figures];
}

/** What GST is charged at, whole and halved into CGST and SGST. */
const RATES = [0.25, 1.5, 2.5, 3, 5, 6, 9, 12, 14, 18, 20, 28, 40];

/** What kinds of food and drink a bill is divided into. A row that's only one of these is over some items, not one of them. */
const SECTION =
  /^(food|foods|beverages?|drinks?|(soft|hot|cold|hard|alcoholic) (drinks?|beverages?|liquor)|liquor|alcohol|bar|kitchen|starters?|appetizers?|soups?|salads?|main ?course|mains|breads?|indian breads?|roti|rice|biryani|desserts?|sweets?|snacks?|chinese|continental|tandoor|(south|north) indian|combos?|others?|misc|wines?|beers?|cocktails?|mocktails?|spirits|whisky|tobacco)( items?| menu| sales?)?$/;

function toUnder(line: Line, kind: Kind, at: number): Under | null {
  const bare = line.all.filter((f) => !f.percent);
  // On a row of the items' table, with their columns, a percent is the GST on it.
  const inTable = kind === 'charge' && bare.length > 3;
  let percent = inTable ? null : (line.all.find((f) => f.percent)?.value ?? null);
  if (percent === null && TAXES.includes(kind) && bare.length > 1) {
    // "CGST 2.5 12.25"
    const rate = bare.find((f) => RATES.includes(f.value));
    if (rate) {
      percent = rate.value;
      bare.splice(bare.indexOf(rate), 1);
    }
  }
  if (percent !== null && (percent <= 0 || percent > 100)) percent = null;
  // With what it's charged on printed beside it, the tax is the one that's that percent of the other.
  const fits = bare.find((f) => bare.some((b) => b !== f && percent !== null && Math.abs((b.value * percent) / 100 - f.value) < 0.02));
  const amount = fits ?? bare[bare.length - 1];
  if (!amount && percent === null) return null;
  // Never ten rupees: "0.16" with its point lost.
  if (kind === 'round' && amount && amount.value >= 10) return { kind, words: [], percent: null, amount: Math.round(amount.value), vague: false, minus: amount.minus, from: amount, at };
  return {
    kind,
    words: line.name.map((w) => w.text),
    percent,
    amount: amount ? paise(amount) : null,
    vague: Boolean(amount?.vague),
    minus: kind === 'discount' || Boolean(amount?.minus),
    from: amount && fits === undefined ? amount : null,
    at,
  };
}

/** How much of a thing there is in one, and how many: "500 g x 2". On an app's order it's under the name, with what the thing cost before: "6 pieces x 1  ₹322". */
const PACK = /^\W*[\d.,l|]*\s?(?:g|gms?|kgs?|ml|l|ltrs?|litres?|pcs?|pieces?|packs?|packets?|pkts?|units?|nos?|bottles?|cans?|pouch(?:es)?|box(?:es)?|dozen|combo)(?:\s?[x×*]\s?(\S{1,4})(?:\s\S+){0,2}|(?:\s(?:₹|\S*\d\S*))*)$/i;

/** A row in among the items: a name, figures, or both. */
interface Entry {
  at: number;
  y: number;
  /** Its words, when there's a name in them. */
  words: string[] | null;
  leads: Figure[];
  times: boolean;
  /** Where it starts, and how wide a letter is, for telling what's set in under what. */
  left: number;
  letter: number;
  priced: Priced | null;
  figures: Figure[];
  /** How many, where the row under it says that, or the end of a name that went over: "Jamun x 2". */
  count: Figure | null;
}

const textOf = (words: readonly string[]) => words.join(' ');
/** Whether a row says something about others: "Stall: Madras Express" over some items, "Choose your drink: Coke" under one. */
const isNote = (words: readonly string[]) => words.some((w) => /\p{L}:$/u.test(w));
/** Whether a row with only a name is over some items: "STARTERS". */
const isHeading = (words: readonly string[]) => SECTION.test(plain(words)) || isNote(words);
const lengthOf = (words: readonly string[]) => [...textOf(words)].length;
/** What's a heading on one bill, and on another the end of a name that didn't fit: "Vegetable Fried" and "Rice" under it. */
const ENDING = /^(rice|biryani|roti|bread|soup|salad)$/;
/** Whether all of it is in capitals. */
const isLoud = (words: readonly string[]) => !/\p{Ll}/u.test(textOf(words));
/** What the shop calls a thing, for its own use: "LBFM330". */
const isCode = (words: readonly string[]) => words.length === 1 && /^[A-Z]{1,6}-?\d{3,}[A-Z\d-]*$/.test(words[0]!);

/**
 * Whether `next` can be the rest of a name that broke off at the end of
 * `line`: it wouldn't have fitted there. A name can run at least as wide as the
 * widest there is, so a word that would have fitted in that is a new name.
 * `first` is the row the name begins on, when that's further up.
 */
function carriesOn(line: Entry, next: Entry, widest: number, first = line): boolean {
  if (next.at !== line.at + 1 || next.leads.length > 0) return false;
  const full = lengthOf(line.words!) + 1 + lengthOf(next.words!.slice(0, 1)) > widest;
  const ending = full && ENDING.test(plain(next.words!)) && isLoud(line.words!) === isLoud(next.words!);
  if (!ending && [line, next].some((e) => !e.priced && isHeading(e.words!))) return false;
  if (/^[[(\p{Ll}+&-]/u.test(next.words![0]!)) return true;
  if (next.left - line.left > 1.5 * next.letter) return true;
  // With numbers down the side, the rest of a name is under the name, and a heading is further out.
  const lead = first.leads[0];
  if (lead && first.left - lead.x > 1.5 * first.letter && Math.abs(next.left - first.left) < first.letter) return true;
  return full;
}

interface Way {
  dash?: boolean;
  loose?: boolean;
}

/**
 * The bill's lines sorted into items, what's under them, and what it says they
 * come to. A row with a minus before its amount is taken off, whatever it's
 * called: "Happy Hour  -50.00". Unless it's only a `dash`, or most of them have
 * one, as on a bill somebody typed up: "Tea -20". And a row in among the items
 * with a word in it that says something else isn't one of them, unless `loose`:
 * "Date Shake  120", "Welcome Drink  160".
 */
function sort(lines: readonly Line[], { dash = false, loose = false }: Way = {}): Sorted {
  const unders: Under[] = [];
  const subtotals: Sum[] = [];
  const totals: Sum[] = [];
  const paid: number[] = [];
  const blank: Under[] = [];
  const asides: Under[] = [];
  const top = lines.findIndex((l) => l.columns);
  const columns = lines[top]?.columns ?? null;
  // Where names end, on a bill with more than prices beside them: a chemist's has the batch and when it expires.
  const names = columns?.find((c) => c.column === 'name');
  const edge = Math.min(Infinity, ...(columns ?? []).filter((c) => names && c.x > names.x && (c.column === 'batch' || c.column === 'code')).map((c) => c.left));

  // Where amounts end, near a row: as the ones that can only be amounts do. A row that ends in a
  // figure somewhere else is the address, or the table.
  const known = lines.flatMap((l, at) => {
    const last = l.figures[l.figures.length - 1];
    return last && !last.percent && (last.places === 2 || (l.kind !== null && SUMS.includes(l.kind))) ? [{ at, right: last.right, places: last.places }] : [];
  });
  const decimals = known.filter((k) => k.places === 2).length > known.length / 2;
  const off = (at: number, f: Figure) => {
    const near = [...known].sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at)).slice(0, 5);
    return near.length === 0 ? 0 : Math.abs(median(near.map((k) => k.right)) - f.right);
  };
  /** Whether a row's last figure is what it costs. On a bill with paise, a whole number that isn't in line is how many. */
  const isAmount = (at: number, { figures, height }: Line) => {
    const last = figures[figures.length - 1];
    if (!last || last.percent) return false;
    // The address ends in one of these: Bengaluru 560001.
    if (decimals && last.places === 0 && last.value >= 100_000 && last.value < 1_000_000 && !last.rupees) return false;
    return off(at, last) < (!decimals || last.places > 0 || last.value >= 1000 || last.rupees ? 2.5 : 1) * height;
  };

  const entries: Entry[] = [];
  const payments: Sum[] = [];
  /** Where it says how many items there are, once there's been one. */
  let counted = 0;
  /** A sum or a charge whose figure is on the row under it. */
  let owed: { kind: Kind; line: Line; at: number } | null = null;
  const sum = (kind: Kind, line: Line, at: number): boolean => {
    const said = plain(line.name.map((w) => w.text));
    // "Rounded amount 0.35" is by how much, and "Rounded amount 708.00" is to what.
    if (kind === 'total' && /round/.test(said) && line.figures.every((f) => f.value < 10)) return sum('round', line, at);
    if (!SUMS.includes(kind)) {
      const under = toUnder(line, kind, at);
      if (under) unders.push(under);
      return under !== null;
    }
    const figure = [...line.figures].reverse().find((f) => !f.percent && f.value > 0);
    if (figure) (kind === 'total' ? totals : subtotals).push({ value: paise(figure), final: /grand|net|pay|due|bill|invoice|final|round/.test(said), from: figure, at });
    return Boolean(figure);
  };

  for (let at = top + 1; at < lines.length; at++) {
    const line = lines[at]!;
    if (line.columns) continue;
    const { kind } = line;
    const after = owed;
    owed = null;
    const skipped = blank.length;
    const last = line.figures[line.figures.length - 1];
    // "Delivery fee  35  FREE". That's what it was.
    if (/\bfree\W*$/i.test(line.text) && (line.all.length > 0 || (kind && CHARGES.includes(kind)))) continue;
    if (kind === 'paid') {
      paid.push(...line.all.map(paise));
      if (last && !last.percent && last.value > 0) payments.push({ value: paise(last), final: true, from: last, at });
      continue;
    }
    const among = kind !== null && (top >= 0 || entries.length > 0) && subtotals.length + totals.length === 0;
    const dish = among && (isDish(line, kind, columns) || (loose && LOOSE.includes(kind) && isAmount(at, line) && line.all.every((f) => !f.minus && !f.percent)));
    if (kind && (SUMS.includes(kind) || CHARGES.includes(kind)) && !isItem(line, kind) && !dish) {
      if (!sum(kind, line, at)) {
        owed = { kind, line, at };
        if (CHARGES.includes(kind)) blank.push({ kind, words: line.name.map((w) => w.text), percent: null, amount: null, vague: false, minus: kind === 'discount', from: null, at });
      }
      continue;
    }
    if (after && line.leads.length === 0 && !line.name.some((w) => /\p{L}/u.test(w.text))) {
      const figures = TAXES.includes(after.kind) ? bothHalves(line.figures) : line.figures;
      if (figures.filter((f) => !f.percent).length === 1) {
        sum(after.kind, { ...after.line, figures, all: figures }, after.at);
        if (blank[skipped - 1]?.at === after.at) blank.pop();
        continue;
      }
    }
    // What GST is charged at, on a row of its own under the item it's for.
    if (line.name.length === 0 && line.all.length > 1 && line.all.every((f) => f.value === 0 || (RATES.includes(f.value) && (f.percent || f.places === 2)) || f.value >= 100_000)) continue;
    // What the kitchen was told: "* less spicy".
    if (line.name[0]?.text.startsWith('*') && line.figures.length === 0) continue;
    // "Order: Second floor 19", over the first of them. No dish starts with a colon after a word.
    if (decimals && last?.places === 0 && !last.rupees && !entries.some((e) => e.priced) && /\p{L}:$/u.test(line.name[0]?.text ?? '')) continue;
    const amounts = isAmount(at, line) || (line.all.length > 2 && priceOf(line, columns)?.sure === true);
    if (kind === 'aside' && !dish) {
      paid.push(...line.all.map(paise));
      if (last && !last.percent && last.value > 0 && isAmount(at, line)) asides.push({ kind: 'charge', words: line.name.map((w) => w.text), percent: null, amount: paise(last), vague: false, minus: true, unsure: 'aside', from: last, at });
      if (counted === 0 && entries.some((e) => e.priced) && line.all.length > 0 && /\b(items?|itm|qty|quantity)\b/.test(plain(line.name.map((w) => w.text)))) counted = at;
    }
    if (!dish && (kind === 'aside' || (kind === 'about' && !(amounts && (last?.places === 2 || last?.minus))))) continue;

    const above = entries[entries.length - 1];
    const pack = above && above.at === at - 1 ? PACK.exec(line.text) : null;
    if (pack) {
      // A mark after it says nothing: "x 1ł" is one, and not ten.
      const many = readFigure((pack[1] ?? '').replace(/^(\d+)[^\x00-\x7F]+$/, '$1'));
      const count = many && isCount({ ...many, said: '', x: 0, right: 0 }) ? { ...many, said: '', x: 0, right: 0 } : null;
      // The name is over it, and what it comes to is here: "500 ml x 2  ₹68".
      const priced = above!.priced || !isAmount(at, line) ? null : priceOf(line, columns);
      if (priced) entries.push({ ...above!, at, y: line.y, words: null, leads: count ? [count] : [], times: count !== null, priced: { ...priced, quantity: null, sure: false, byRate: null, each: null, many: null, inName: [] }, figures: [], count: null });
      else if (above!.priced || entries[entries.length - 2]?.at === above!.at - 1) above!.count = count;
      if (above!.priced || priced || above!.count) continue;
    }

    const words = line.name.filter((w) => w.x < edge - letterWidth(w)).map((w) => w.text);
    const first = line.name[0];
    const named = first !== undefined && /[\p{L}\p{M}]{2}/u.test(textOf(words));
    const priced = amounts || (top >= 0 && !decimals) ? priceOf(line, columns) : null;
    // A name can break off inside a bracket: "Tossed [10" and "Pcs]" under it.
    if (!priced && /^[[(]/.test(line.rest[0]?.text ?? '')) words.push(...line.rest.map((w) => w.text));
    if (!named && !priced) continue;
    entries.push({ at, y: line.y, words: named ? words : null, leads: line.leads, times: line.times, left: first?.x ?? 0, letter: first ? letterWidth(first) : 1, priced, figures: line.figures, count: !priced && line.rest.length === 2 && /^[x×*]$/i.test(line.rest[0]!.text) ? line.rest[1]!.figure : null });
  }

  // What was paid is what it comes to where nothing else is called that, or where more was taken off under the last that is. Not with change to give.
  const lowest = totals[totals.length - 1]?.at ?? -1;
  if (!lines.some((l) => l.kind === 'aside' && /\b(change|bal|balance|refund|returned)\b/.test(plain([l.text])))) {
    totals.push(...payments.filter((p) => lowest < 0 || unders.some((u) => u.at > lowest && u.at < p.at) || entries.some((e) => e.priced?.from.minus && e.at > lowest && e.at < p.at)));
  }
  // Under what it all comes to is how it was paid. That's the grand total, or the last of the totals: a bar's food has its own.
  const last = totals.find((t) => t.final) ?? totals[totals.length - 1];
  const upTo = last?.at ?? (subtotals.length === 0 && counted > 0 ? counted : Infinity);
  const over = entries.filter((e) => e.at < upTo);
  const less = over.filter((e) => e.words !== null && e.priced?.from.minus);
  const isLess = !dash && 2 * less.length < over.filter((e) => e.priced).length;
  if (isLess) for (const e of less) unders.push({ kind: 'charge', words: e.words!, percent: null, amount: e.priced!.price, vague: false, minus: true, from: e.priced!.from, at: e.at });
  // And what's taken off after that, before what was paid.
  for (const e of entries) if (e.at > upTo && e.words && e.priced?.from.minus && payments.some((p) => totals.includes(p) && p.at > e.at)) unders.push({ kind: 'charge', words: e.words, percent: null, amount: e.priced.price, vague: false, minus: true, from: e.priced.from, at: e.at });
  const own = isLess ? over.filter((e) => !less.includes(e)) : over;
  // What the items come to can go by the name of what they are: "Food 8500.00".
  let before = 0;
  for (const e of own) {
    if (!e.priced) continue;
    if (before > 0 && e.words && SECTION.test(plain(e.words)) && Math.abs(e.priced.price - before) <= 1) {
      subtotals.push({ value: e.priced.price, final: false, from: e.priced.from, at: e.at });
      before = 0;
    } else before += e.priced.price;
  }
  // The items were all over what they come to, so what's under that and isn't one of so many is a fee, by whatever name: "Zomato Gold 30".
  const all = Math.max(-1, ...subtotals.filter((s) => own.some((e) => e.priced && e.at < s.at)).map((s) => s.at));
  const come = subtotals.find((s) => s.at === all)?.value ?? 0;
  const isFee = (e: Entry) => all >= 0 && e.at > all && e.priced !== null && e.words !== null && !e.priced.sure && e.priced.quantity === null && e.leads.length === 0;
  for (const e of own.filter(isFee)) {
    const { price } = e.priced!;
    // Unless it's what all of that comes to: then it's the total, by whatever is left of its name, "tal 50.38", and there's only payment under it.
    const on = come + add(charge(come, unders.filter((u) => u.at < e.at)).map((c) => c.amount));
    if (totals.length === 0 && on > come && Math.abs(price - on) < RUPEE) {
      totals.push({ value: price, final: false, from: e.priced!.from, at: e.at });
      break;
    }
    // More than all the items isn't a fee for them, either, but what was paid.
    if (price < come) unders.push({ kind: 'charge', words: e.words!, percent: null, amount: price, vague: false, minus: false, unsure: 'fee', from: e.priced!.from, at: e.at });
  }
  unders.sort((a, b) => a.at - b.at);
  // CGST and SGST are the same amount, so when the last digit of one is lost it's the other's.
  for (const u of unders) if (u.kind === 'gst' && u.vague) u.amount = unders.find((o) => o.kind === 'gst' && !o.vague && o.amount !== null && Math.abs(o.amount - u.amount!) < 10)?.amount ?? u.amount;
  const { items, start, end } = itemsOf(own.filter((e) => !isFee(e) && !subtotals.some((s) => s.at === e.at)), top >= 0);
  // Over the first item, "Gst 4" is four guests. A slip from a card machine has no items, and a total all the same.
  // And a percent with no amount, in among the items, is a heading: "1) CGST @ 2.50%, SGST @ 2.50%".
  const under = (x: { at: number; amount?: number | null }) => items.length === 0 || (x.at > start && !(x.amount === null && x.at < end));
  const unread = totals.length === 0 && lines.some((l, at) => at > start && (l.kind === 'total' || (l.kind === 'paid' && l.all.length === 0)) && !l.columns);
  return { items, unders: unders.filter(under), blank: blank.filter((b) => b.at > start), asides: asides.filter((a) => a.at > end), subtotals: subtotals.filter(under), totals: totals.filter(under), unread, paid, start, columns };
}

/** Whether the numbers in front of the names are their places in the list, and not how many. */
function isNumbered(items: readonly Item[], columns: Line['columns']): boolean {
  const order = columns?.map((c) => c.column) ?? [];
  const name = order.indexOf('name');
  if (order.slice(0, Math.max(name, 0)).includes('number')) return true;
  if (order.slice(0, Math.max(name, 0)).includes('quantity')) return false;
  const leads = items.filter((i) => !i.times && i.leads.length > 0).map((i) => i.leads[0]!.value);
  const steps = leads.filter((v, i) => i > 0 && v === leads[i - 1]! + 1).length;
  return leads.length > 1 && leads[0] === 1 && steps >= 0.7 * (leads.length - 1) && (leads.length > 2 || items.every((i) => i.quantity !== null));
}

/** What a thing on the menu can be taken for, by a word in its name. */
const LOOSE: readonly Kind[] = ['about', 'aside', 'discount', 'round'];

/** Whether a row with a word in it that says something else is an item: "Date Shake  2  120  240". Packing can be charged by the piece too, and is still packing. */
function isDish(line: Line, kind: Kind, columns: Line['columns']): boolean {
  if (kind === 'service' || kind === 'charge' || SUMS.includes(kind) || line.all.some((f) => f.minus || f.percent)) return false;
  if (kindOf(line.name.slice(0, 1).map((w) => w.text)) === kind && kind !== 'about' && kind !== 'vat') return false;
  return line.all.length > 2 && priceOf(line, columns)?.sure === true;
}

/** Whether a row that reads like a charge is an item after all: Vat 69, or a figure too big to be a round off. */
function isItem(line: Line, kind: Kind): boolean {
  if (kind === 'vat') return line.all[0]?.value === 69 && !line.all[0].percent;
  // "Egg Round". What's called a round off is one.
  return kind === 'round' && (line.figures[line.figures.length - 1]?.value ?? 0) >= 10 && !/\bo\S{0,2}$/.test(plain(line.name.map((w) => w.text)));
}

/**
 * The items on these rows. A name can go over two of them, with its figures on
 * the first or the last, or on one of their own under it. So a row that's only
 * a name is the rest of the one above, the start of the one below, or a
 * heading, and which is told by what would have fitted, and then by what's
 * closer, and then by how the rest of the bill does it.
 */
function itemsOf(given: readonly Entry[], headed: boolean): { items: Item[]; start: number; end: number } {
  // A name with only the shop's code beside its figures, under it: on most rows, or it's a name.
  const priced = given.filter((e) => e.priced);
  const coded = priced.filter((e) => e.words && isCode(e.words)).length > priced.length / 2;
  const entries = coded ? given.map((e) => (e.priced && e.words && isCode(e.words) ? { ...e, words: null } : e)) : given;
  const groups: Array<{ names: Entry[]; row: Entry | null }> = [{ names: [], row: null }];
  for (const entry of entries) {
    const group = groups[groups.length - 1]!;
    if (!entry.priced) group.names.push(entry);
    else {
      group.row = entry;
      groups.push({ names: [], row: null });
    }
  }
  const alone = (g: number) => {
    const { row, names } = groups[g]!;
    return row && !row.words && names[names.length - 1]?.at === row.at - 1 ? names[names.length - 1]! : null;
  };
  /**
   * How many rows of names over a row of figures alone are for it, where the
   * row before has no name of its own either, so none can be the rest of that:
   * all there are, down from a heading or a gap. With neither, over the first
   * of them is who the bill's from, so it's the last row that isn't a note.
   */
  const over = (g: number) => {
    const { row, names } = groups[g]!;
    let n = 1;
    let parted = g > 0 || headed;
    for (let low = names[names.length - 1]!; n < names.length; low = names[names.length - ++n]!) {
      const up = names[names.length - 1 - n]!;
      if (up.at !== low.at - 1 || low.y - up.y > 1.5 * (row!.y - names[names.length - 1]!.y) || SECTION.test(plain(up.words!))) {
        parted = true;
        break;
      }
    }
    if (parted) return n;
    const note = names.slice(-n).findIndex((e) => isNote(e.words!));
    return note > 0 ? n - note + 1 : 1;
  };
  const widest = Math.max(0, ...groups.map(({ row }, g) => (row?.words ? lengthOf(row.words) : lengthOf(alone(g)?.words ?? []))));

  // First what each could be, from each side.
  let above = 0;
  let below = 0;
  const could = groups.map(({ names, row }, g) => {
    let up = 0;
    const first = groups[g - 1]?.row?.words ? groups[g - 1]!.row! : null;
    let line = first;
    while (first && line && up < names.length && carriesOn(line, names[up]!, widest, first)) line = names[up++]!;
    let down = 0;
    let under = row?.words ? row : alone(g);
    if (under && under !== row) down = groups[g - 1]?.row?.words ? 1 : over(g);
    // Without the columns named, what's over the first item is the address.
    if (under && down < 2 && (g > 0 || headed)) while (down < names.length && !/^[[(+&-]/.test(names[names.length - 1 - down]!.words![0]!) && carriesOn(names[names.length - 1 - down]!, under, widest)) under = names[names.length - 1 - down++]!;
    if (up + down <= names.length) {
      above += up;
      below += row?.words ? down : 0;
    }
    return { up, down };
  });

  const items: Item[] = [];
  let start = Infinity;
  groups.forEach(({ names, row }, g) => {
    let { up, down } = could[g]!;
    const last = items[items.length - 1];
    if (up + down > names.length) {
      const over = groups[g - 1]!.row!;
      const near = names[0]!.y - over.y;
      const far = row!.y - names[names.length - 1]!.y;
      const least = alone(g) ? 1 : 0;
      // What's carried over is mostly shorter than what it's carried over from.
      const toOver = lengthOf(over.words!) - lengthOf(names[0]!.words!);
      const toRow = lengthOf(names[names.length - 1]!.words!) - lengthOf(row!.words ?? []);
      if (near < 0.8 * far ? true : far < 0.8 * near ? false : above === below ? toOver >= toRow : above > below) down = Math.max(least, names.length - up);
      up = names.length - down;
    }
    for (const n of last ? names.slice(0, up) : []) {
      last!.words.push(...n.words!);
      if (n.count && last!.quantity === null && last!.leads.length === 0) Object.assign(last!, { leads: [n.count], times: true });
    }
    if (!row?.priced) return;
    let mine = names.slice(names.length - down);
    if (!row.words) {
      // Over the figures are the name and what was chosen with it: "Choose your drink: Coke". Or a stall's name, and then the thing's.
      while (mine.length > 1 && isNote(mine[0]!.words!)) mine = mine.slice(1);
      const note = mine.findIndex((n, i) => i > 0 && isNote(n.words!));
      if (note > 0) mine = mine.slice(0, note);
    }
    const words = [...mine.flatMap((n) => n.words!), ...(row.words ?? []), ...row.priced.inName];
    if (words.length === 0) {
      // Figures alone, right under an item: how its price is made up.
      const [q, r] = row.figures;
      if (last && groups[g - 1]!.row!.at === row.at - 1 && q && r && isCount(q) && Math.abs(q.value * r.value * 100 - last.price) < 1) {
        Object.assign(last, { quantity: q.value, sure: true });
        return;
      }
      if (!row.priced.sure) return;
    }
    start = Math.min(start, (mine[0] ?? row).at);
    const count = [row, ...mine].find((e) => e.count)?.count;
    const { leads, times } = mine[0]?.leads.length ? mine[0] : row.leads.length === 0 && count && row.priced.quantity === null ? { leads: [count], times: true } : row;
    items.push({ ...row.priced, words, leads, times, at: row.at });
  });
  return { items: items.filter((i) => i.price > 0), start, end: Math.max(-1, ...entries.filter((e) => e.priced).map((e) => e.at)) };
}

// ---------------------------------------------------------------------------
// Making it add up.

interface Charge {
  kind: Kind;
  words: string[];
  percent: number | null;
  /** Below nothing for what's taken off. */
  amount: number;
}

interface Settled {
  items: Item[];
  charges: Charge[];
  total: number | null;
  worth: Worth;
}

/** Whether the bill adds up as it was read, or once something in it was put right, or not at all. */
type Worth = 0 | 1 | 2;
const [OFF, MENDED, ASREAD] = [0, 1, 2] as const;

/** How the charges are worked out: as the bill gives them, or by their percent, and with that on the service charge as well or on the items alone. */
type How = 'said' | 'percent' | 'alone';

/** The charges as amounts. Those given only as a percent are worked out, and all that have one are unless it's as `said`. */
function charge(items: number, unders: readonly Under[], how: How = 'said'): Charge[] {
  const plainly = unders.filter((u) => u.kind !== 'round');
  const known = (u: Under, on: number) => (u.amount === null || (how !== 'said' && u.percent !== null) ? Math.round((on * u.percent!) / 100) : u.amount);
  const off = add(plainly.filter((u) => u.minus).map((u) => known(u, items)));
  const onTop = how === 'alone' ? 0 : add(plainly.filter((u) => !u.minus && (u.kind === 'service' || u.kind === 'charge')).map((u) => known(u, items - off)));
  return plainly.map((u) => {
    // GST is on what's paid for: the items less the discount, and the service charge.
    const amount = known(u, u.minus ? items : TAXES.includes(u.kind) ? items - off + onTop : items - off);
    return { kind: u.kind, words: u.words, percent: u.percent, amount: u.minus ? -amount : amount };
  });
}

/**
 * The charges without one that's there twice: "GST 18%" and the CGST and SGST
 * it's made of, a summary under the bill with each of them again, or "Total
 * discount" under the discounts.
 */
function once(unders: readonly Under[]): Under[] {
  const named = (u: Under) => plain(u.words).replace(/\b(total|add|output)\b/g, '').trim();
  const twice = (kind: Kind) => kind === 'gst' || kind === 'discount';
  const single = unders.filter((u, i) => !twice(u.kind) || u.amount === null || !unders.slice(0, i).some((o) => o.kind === u.kind && o.amount === u.amount && named(o) === named(u)));
  const wholes = (['gst', 'discount'] as const).map((kind) => {
    const all = single.filter((u) => u.kind === kind && u.amount !== null);
    return all.length > 2 ? all.find((u) => Math.abs(2 * u.amount! - add(all.map((o) => o.amount!))) <= 2) : undefined;
  });
  return single.filter((u) => !wholes.includes(u));
}

/** What a total is rounded to: the rupee, up or down. One with paise in it hasn't been. */
const RUPEE = 100;

/** No bill has more charges than this under it. */
const MOST_UNDERS = 40;

/** Which of the charges there can be: all of them, each once, or without one kind or another. The first three are the likeliest. */
function waysOf(unders: readonly Under[]): Under[][] {
  // "Total tax" after CGST and SGST is their sum, not a third one.
  const parts = unders.some((u) => u.kind === 'gst' || u.kind === 'vat');
  const all = unders.filter((u) => u.kind !== 'tax' || !parts);
  const without = (...kinds: Kind[]) => all.filter((u) => !kinds.includes(u.kind));
  if (unders.length > MOST_UNDERS) return [all, once(all), []];
  return [all, once(all), without(...TAXES), without('tip'), without('discount'), without('service'), without('discount', ...TAXES), without('service', ...TAXES), []];
}
/** Those, for charges they've been worked out for already: the same ones are tried with many sums of the items. */
const waysWorked = new WeakMap<readonly Under[], Under[][]>();

/** The charges that make these items come to this total, or null when none do. `closely` is for when the items are a guess. */
function reach(items: number, unders: readonly Under[], total: number, closely = false): Charge[] | null {
  const all = waysWorked.get(unders) ?? waysOf(unders);
  waysWorked.set(unders, all);
  const ways = closely ? all.slice(0, 3) : all;
  const rounds = unders.filter((u) => u.kind === 'round' && u.amount !== null).map((u) => u.amount!);
  for (const how of closely ? (['said'] as const) : (['said', 'percent', 'alone'] as const)) {
    for (const way of ways) {
      const charges = charge(items, way, how);
      const left = total - items - add(charges.map((c) => c.amount));
      // That takes less than a rupee, or a whole one when each of the charges was rounded by itself.
      const most = closely || total % RUPEE !== 0 ? 2 : charges.length > 0 ? RUPEE : RUPEE - 1;
      if (Math.abs(left) > most && !rounds.some((r) => Math.abs(Math.abs(left) - r) <= 2)) continue;
      // Whatever's left is the round off, whether or not the bill's own could be read.
      return left === 0 ? charges : [...charges, { kind: 'round', words: [], percent: null, amount: left }];
    }
  }
  return null;
}

/** Whether tax under a total is on top of it, so that it's a total of the items and not of the bill. */
function taxedAfter(total: Sum, unders: readonly Under[]): boolean {
  const after = once(unders.filter((u) => u.at > total.at && TAXES.includes(u.kind) && u.kind !== 'tax'));
  const tax = add(after.map((u) => u.amount ?? 0));
  if (tax === 0) return false;
  // The same tax is a little less of the total when it's already in it: 12.38 of 260, not 13.
  const said = after.every((u) => u.percent !== null) ? add(after.map((u) => u.percent!)) : null;
  const rates = said === null ? [5, 12, 18, 28] : [said];
  const off = (base: number) => Math.min(...rates.map((r) => Math.abs((base * r) / 100 - tax)));
  return off(total.value) < off(total.value - tax);
}

/** How a price can have been misread: the amount on the row, the point in it, or the sign in front of it. */
type Slip = 'amount' | 'point' | 'sign';

/** What else an item's price could have been, had it been misread. */
function others(item: Item): Array<{ price: number; slip: Slip }> {
  const { from } = item;
  const could: Array<{ price: number; slip: Slip }> = [];
  if (item.byRate) could.push({ price: item.byRate, slip: 'amount' });
  // 16000 for 160.00.
  if (!item.sure && from.places === 0 && from.value >= 1000) could.push({ price: Math.round(from.value), slip: 'point' });
  return could.filter((c) => c.price > 0 && c.price !== item.price);
}

/** With more ways than this for prices to have been misread, there are two of them that come to anything. */
const MOST_SLIPS = 40;

/** The items with one price put right so that they come to what they should, or two that were misread the same way. */
function repair(items: readonly Item[], works: (sum: number) => boolean): Item[] | null {
  const sum = add(items.map((i) => i.price));
  const swaps = items.flatMap((item, i) => others(item).map((o) => ({ ...o, i, by: o.price - item.price })));
  const apply = (...picked: typeof swaps) => items.map((item, i) => ({ ...item, price: picked.find((s) => s.i === i)?.price ?? item.price }));
  for (const s of [...swaps.filter((w) => w.slip === 'amount'), ...swaps.filter((w) => w.slip !== 'amount')]) if (works(sum + s.by)) return apply(s);
  if (swaps.length > MOST_SLIPS) return null;
  for (const [n, a] of swaps.entries()) {
    for (const b of swaps.slice(n + 1)) if (a.i !== b.i && a.slip === b.slip && works(sum + a.by + b.by)) return apply(a, b);
  }
  return null;
}

/**
 * What the bill comes to, when it's the total that was misread: the largest
 * print on the bill, with a rupee sign against it, comes back as "56" for 546
 * and "71566" for ₹1,566. What says so is the rest of it:
 *
 *   it's the very amount that was paid; or
 *   the items come to the bill's own subtotal, so none is missing, and the
 *   total is a digit too long or too short; or it's less than the items
 *   alone, with nothing taken off them; or a digit is wrong, or it's nowhere
 *   near, and the tax is right for what it's on; or
 *   the total has lost its first digit, and with it is what the items come to,
 *   with nothing taken off them. That's the last thing to try: "7180.00" for
 *   ₹180.00 among the items looks the same from here.
 *
 * Otherwise it's left as it was read, and the page says that they differ.
 */
function retotal(items: readonly Item[], unders: readonly Under[], said: number, sums: readonly Sum[], paid: readonly number[], lost = false): Settled | null {
  // What was paid is the same, so it was read right.
  if (paid.includes(said)) return null;
  const sum = add(items.map((i) => i.price));
  const known = items.length > 0 && sums.some((s) => Math.abs(s.value - sum) <= 1);
  const parts = unders.some((u) => u.kind === 'gst' || u.kind === 'vat');
  const charges = charge(sum, once(unders.filter((u) => u.kind !== 'tax' || !parts)));
  const tax = charges.filter((c) => TAXES.includes(c.kind));
  const on = sum + add(charges.filter((c) => !tax.includes(c)).map((c) => c.amount));
  const rates = tax.every((c) => c.percent !== null) ? [add(tax.map((c) => c.percent!))] : [5, 12, 18, 28, 40];
  // Tax can be on the items alone, too, and not on what was charged for serving them.
  const checked = tax.length > 0 && [on, sum].some((base) => rates.some((r) => Math.abs((base * r) / 100 - add(tax.map((c) => c.amount))) <= 3));
  const exact = on + add(tax.map((c) => c.amount));
  const rounded = Math.round(exact / RUPEE) * RUPEE;
  for (const total of said % RUPEE === 0 ? [rounded, exact] : [exact, rounded]) {
    const [a, b] = [String(total), String(said)];
    const longer = nearly(a, b) && a.length !== b.length;
    const nowhere = said > 0 && (2 * said < total || said > 2 * total);
    const tooLittle = said > 0 && said < sum && !unders.some((u) => u.minus);
    const short = lost && said > 0 && a.slice(1) === b && !unders.some((u) => u.minus);
    if (!paid.includes(total) && !(known && (longer || (tooLittle && nowhere) || (checked && (nearly(a, b) || nowhere)))) && !short) continue;
    const left = total - exact;
    return { items: [...items], charges: left === 0 ? charges : [...charges, { kind: 'round', words: [], percent: null, amount: left }], total, worth: MENDED };
  }
  return null;
}

/** What tax comes to of what it's on, at the rates there are. */
const USUAL = [5, 12, 18, 28];
/** A reading that takes more than this isn't one to believe: with the items' own subtotal to go by, and without. */
const MOST = [11, 6] as const;
/** And where none of the bill's signs was seen as one, so that there may not be any. */
const MOST_UNSEEN = [5, 2] as const;
/** No order has more rows than this, and a bank's statement does, which would take a while. */
const MOST_ROWS = 80;
/** The next likeliest has to be this much less so. */
const CLEAR = 1.5;
/** And this much likelier than what it says as it is, where that adds up too. */
const FAR = 5;

/** For an amount to have been misread, where what one costs says that it was. */
const BY_RATE = 1.5;
/** For a row under the items to be something taken off, where nothing says that it is. */
const OTHERWISE = 1.5;

interface Solved {
  cost: number;
  prices: number[];
  /** What each of the charges it counts comes to, by where they are. */
  amounts: Map<number, number>;
  unders: Under[];
  /** Which of the bill's totals it comes to, the first being its last word. */
  rank: number;
  total: number;
  sum: number;
}

/** Whether two ways to read a bill say the same of everything that's in both. */
const agree = (a: Solved, b: Solved) => a.prices.every((p, i) => p === b.prices[i]) && [...a.amounts].every(([at, amount]) => (b.amounts.get(at) ?? amount) === amount) && (a.rank !== b.rank || a.total === b.total);

/** The bill with its amounts read again where the rupee sign was taken for something else, so that both of its sums come out (signs.ts). */
function bySigns(items: readonly Item[], unders: readonly Under[], subtotals: readonly Sum[], totals: readonly Sum[], blank: readonly Under[], asides: readonly Under[]): { settled: Settled; by: number } | null {
  if (items.length === 0 || items.length + unders.length + asides.length > MOST_ROWS || totals.length === 0) return null;
  // It can come back as the same digit every time. There's no bill where all there is starts with a 7.
  const figures = [...items, ...unders, ...subtotals, ...totals].flatMap((x) => x.from ?? []);
  const always = figures.length > 3 && figures.every((f) => /^7[\d,]*\d/.test(f.said));
  const read = (f: Figure, none = false) => readings(always ? { ...f, value: Number(String(f.value).slice(1)), whole: f.value } : f, none);
  const optionsFor = (item: Item): Option[] => {
    const [asRead, ...more] = item.price === paise(item.from) ? read(item.from) : [{ value: item.price, cost: 0 }];
    // A digit in it can be wrong too, where what one costs says so.
    if (item.byRate && item.byRate !== item.price) more.push({ value: item.byRate, cost: BY_RATE });
    const certain = item.sure && (item.quantity ?? 1) > 1 ? 5 : 0;
    const q = item.quantity ?? 1;
    const uneven = (v: number) => (q > 1 && q < 20 && q % 1 === 0 && v % 100 === 0 && v % (q * 100) !== 0 ? 1.5 : 0);
    return level([asRead!, ...more.map((o) => ({ ...o, cost: o.cost + certain }))].filter((o) => o.value > 0).map((o) => ({ value: o.value, cost: o.cost + size(o.value, 250, 0.9) + uneven(o.value) })));
  };
  // What a thing cost before, crossed out beside the second row of its name, isn't another thing.
  const own = items.map((item, i) => {
    const over = items[i - 1];
    const options = optionsFor(item);
    const isBefore = over && item.at === over.at + 1 && !item.sure && item.price > 0 && Math.max(...options.map((o) => o.value)) > Math.min(...optionsFor(over).map((o) => o.value));
    return isBefore ? [...options, { value: 0, cost: item.quantity === null && item.leads.length === 0 ? 2 : 3 }] : options;
  });
  /** What tax can be on: the items, or what's left of them with something taken off, and with what's charged on top. */
  const basesOf = (on: number, w: readonly Under[]) => {
    const off = add(w.map((u) => (u.minus && u.unsure === undefined ? (u.amount ?? Math.round((on * u.percent!) / 100)) : 0)));
    const more = add(w.map((u) => (!u.minus && (u.kind === 'service' || u.kind === 'charge') && u.unsure === undefined ? (u.amount ?? Math.round((on * u.percent!) / 100)) : 0)));
    return [on - off + more, on - off, on, ...w.flatMap((u) => (u.unsure ? [on - off - u.amount!] : []))].filter((b) => b > 0);
  };
  const underOptions = (u: Under, on: number, bases: readonly number[]): Option[] => {
    const way = u.minus ? -1 : 1;
    const isTax = TAXES.includes(u.kind);
    const dues = u.percent === null ? [] : (isTax ? bases : [on, ...bases]).map((b) => Math.round((b * u.percent!) / 100));
    if (u.amount === null) return [{ value: way * dues[0]!, cost: 0 }];
    if (u.kind === 'round') return level([{ value: u.amount, cost: u.from?.places === 0 ? 0.5 : 6 }, ...(u.from ? read(u.from, true) : [])].filter((o) => o.value < 1000).flatMap((o) => [{ value: way * o.value, cost: o.cost }, { value: -way * o.value, cost: o.cost + 1.5 }]));
    const said = u.from && paise(u.from) === u.amount ? read(u.from, true) : [{ value: u.amount, cost: 0 }];
    const off = (v: number) => size(v, (0.12 * on) / 100, 1) + (v > on ? 8 : 0);
    const cost = (v: number) => {
      const part = (100 * v) / on;
      if (dues.length > 0) return dues.some((due) => Math.abs(v - due) <= 0.06 * due + 2) ? 0 : 4;
      if (isTax) return part > 35 ? 8 : u.kind !== 'gst' ? 2 : bases.some((b) => USUAL.some((r) => Math.abs((100 * v) / b - r / 2) < 0.03 || Math.abs((100 * v) / b - r) < 0.03)) ? 0 : 4;
      // Nobody prints a discount or a tip of nothing.
      if (v === 0 && (u.minus || u.kind === 'tip')) return 9;
      if (u.minus) return off(v);
      if (u.kind === 'service') return part > 25 ? 8 : 2;
      return size(v, 25, 1);
    };
    if (u.unsure === 'aside') return [{ value: 0, cost: 0 }, ...said.filter((o) => o.value > 0).map((o) => ({ value: -o.value, cost: o.cost + OTHERWISE }))];
    const options = said.map((o) => ({ value: way * o.value, cost: o.cost + cost(o.value) }));
    if (u.unsure === 'fee') options.push(...said.filter((o) => o.value > 0).map((o) => ({ value: -o.value, cost: o.cost + off(o.value) + OTHERWISE })));
    return isTax ? options : level(options);
  };

  const found: Solved[] = [];
  let cut = Infinity;
  // CGST and SGST are the same amount, and were read the same way.
  const twin = (w: readonly Under[], i: number) => (w[i]!.kind === 'gst' && w[i]!.amount ? w.findIndex((o, n) => n !== i && o.kind === 'gst' && o.amount === w[i]!.amount) : -1);
  const look = (on: number, before: number, prices: number[], next: { cost: number; prices: number[] } | null, limit: number, from: number) => {
    totals.forEach((t, rank) => {
      const could = level(t.from ? read(t.from) : [{ value: t.value, cost: 0 }]);
      const plain = (us: readonly Under[]) => us.filter((u) => u.kind !== 'tax' || !us.some((o) => o.kind === 'gst' || o.kind === 'vat'));
      const over = unders.filter((u) => u.at < t.at);
      const aside = asides.filter((u) => u.at < t.at && u.at > from);
      const groups = [over.filter((u) => u.at > from), over, ...(over.length < unders.length ? [[...unders]] : [])].flatMap((us) => [plain(us), once(plain(us))]).map((us) => (aside.length > 0 ? [...us, ...aside] : us));
      const ways = [...groups, ...groups.map((us) => us.filter((u) => !TAXES.includes(u.kind)))].filter((w, i, all) => all.findIndex((o) => o.length === w.length && o.every((u, n) => u === w[n])) === i);
      const taxes = Math.max(...ways.map((w) => w.filter((u) => TAXES.includes(u.kind)).length));
      const unread = blank.filter((u) => u.at < t.at && u.at > from);
      for (const w of ways) {
        const more = taxes > 0 && !w.some((u) => TAXES.includes(u.kind)) ? 2.5 : 0;
        const bases = basesOf(on, w);
        const { sums, cut: lost } = plus({ sums: new Map([[on, { cost: before + more, picks: null, next: null }]]), cut: Infinity }, w.map((u, i) => (twin(w, i) < 0 ? underOptions(u, on, bases) : i < twin(w, i) ? underOptions(u, on, bases).map((o) => ({ ...o, value: 2 * o.value })) : [{ value: 0, cost: 0 }])), limit);
        cut = Math.min(cut, lost);
        const hasRound = w.some((u) => u.kind === 'round');
        for (const total of could) {
          for (const [sum, state] of sums) {
            const left = total.value - sum;
            const isRound = Math.abs(left) < (total.value % RUPEE === 0 && !hasRound ? RUPEE : 3);
            // One charge that has a name and no amount that could be read is whatever is missing.
            const fills = !isRound && unread.length === 1 && left > 0 && left < 0.3 * on && !unread[0]!.minus;
            if (!isRound && !fills) continue;
            const extra = total.cost + (fills ? size(left, 25, 1) - size(1000, 25, 1) + (left % RUPEE === 0 ? 2.5 : 4) : Math.abs(left) <= 2 ? 0 : 2.5);
            const push = (cost: number, own: readonly number[], picks: number[]) => {
              if (cost > limit) return;
              const amounts = new Map(picks.map((_, i) => [w[i]!.at, twin(w, i) < 0 ? picks[i]! : picks[Math.min(i, twin(w, i))]! / 2]));
              if (fills) amounts.set(unread[0]!.at, left);
              found.push({ cost, prices: [...own], amounts, unders: fills ? [...w, { ...unread[0]!, amount: left }].sort((a, b) => a.at - b.at) : w, rank, total: total.value, sum: on });
            };
            push(state.cost + extra, prices, picked(state.picks));
            if (state.next) push(state.next.cost + extra, prices, picked(state.next.picks));
            if (next) push(state.cost - before + next.cost + extra, next.prices, picked(state.picks));
          }
        }
      }
    });
  };
  const seen = always || figures.some((f) => f.rupees || /^[-–−(]?\p{L}/u.test(f.said));
  const [most, least] = MOST;
  const all = plus(nothing(), own, most);
  for (const s of subtotals) {
    // The one thing on the bill, and what it all comes to: the same amount twice, read the same way twice.
    const same = items.length === 1 && s.value === items[0]!.price;
    for (const o of same ? own[0]!.map((o) => ({ ...o, cost: 0 })) : level(s.from ? read(s.from) : [{ value: s.value, cost: 0 }])) {
      for (const by of [0, -1, 1]) {
        const state = all.sums.get(o.value + by);
        if (state) look(o.value + by, state.cost + o.cost, picked(state.picks), state.next && { cost: state.next.cost + o.cost, prices: picked(state.next.picks) }, most, s.at);
      }
    }
  }
  cut = Math.min(cut, all.cut);
  if (subtotals.length === 0) for (const [sum, state] of plus(nothing(), own, least).sums) look(sum, state.cost, picked(state.picks), state.next && { cost: state.next.cost, prices: picked(state.next.picks) }, least, -1);
  found.sort((a, b) => a.cost - b.cost);
  const best = found[0];
  if (!best) return null;
  // Something taken off is that whether or not there's a sign on the bill.
  const again = best.prices.some((p, i) => p !== items[i]!.price) || best.unders.some((u) => u.amount !== null && best.amounts.get(u.at) !== 0 && Math.abs(best.amounts.get(u.at)!) !== u.amount) || best.total !== totals[best.rank]!.value;
  if (again && !seen && best.cost > MOST_UNSEEN[subtotals.length > 0 ? 0 : 1]) return null;
  const next = found.find((f) => !agree(best, f));
  // The same amounts can come to more than one of its totals, and its last word is what's to pay.
  const { prices, unders: counted, amounts, total, sum, cost } = found.filter((f) => f.cost < best.cost + CLEAR && agree(best, f)).sort((a, b) => a.rank - b.rank || a.cost - b.cost)[0]!;
  const asRead = found.find((f) => f.prices.every((p, i) => p === items[i]!.price) && f.unders.every((u) => u.amount === null || Math.abs(f.amounts.get(u.at)!) === u.amount) && totals[f.rank]!.value === f.total);
  const clear = Math.min(next?.cost ?? Infinity, cut) - best.cost >= CLEAR;
  // Where there are two ways to it, what's the same in both is right, and the rest is left as it was read.
  const known = prices.map((p, i) => clear || next!.prices[i] === p);
  const charges: Charge[] = [...counted].sort((a, b) => a.at - b.at).flatMap((u) => (u.kind === 'round' || (u.unsure === 'aside' && !(clear && amounts.get(u.at))) ? [] : [{ kind: u.kind, words: u.words, percent: u.percent, amount: clear || next?.amounts.get(u.at) === amounts.get(u.at) || u.amount === null ? amounts.get(u.at)! : (u.minus ? -1 : 1) * u.amount }]));
  const left = clear ? total - sum - add(charges.map((c) => c.amount)) : 0;
  const right: Item[] = [];
  items.forEach((item, i) => {
    const last = right[right.length - 1];
    if (prices[i] !== 0 || !known[i] || !last) right.push({ ...item, price: known[i] ? prices[i]! : item.price });
    else right[right.length - 1] = { ...last, words: [...last.words, ...item.words], ...(last.quantity === null && last.leads.length === 0 ? { quantity: item.quantity, leads: item.leads, times: item.times } : {}) };
  });
  return { settled: { items: right, charges: left === 0 ? charges : [...charges, { kind: 'round', words: [], percent: null, amount: left }], total, worth: clear ? MENDED : OFF }, by: (asRead?.cost ?? (subtotals.length > 0 ? most : least)) - cost };
}

/** Makes the bill add up, or leaves it as it was read. */
function settle({ items, unders, blank, asides, subtotals, totals, unread, paid }: Sorted): Settled {
  // The one named as the last word first, then from the bottom up.
  // With none called a total, a bill's "Items total" is it. When there's one that couldn't be read, it isn't.
  // No bill has more than a few. A page with a total in every other row, which can be shared too, would take a minute.
  const order: Sum[] = [];
  for (const t of [...(totals.length > 0 || unread ? totals : subtotals)].sort((a, b) => Number(b.final) - Number(a.final) || b.at - a.at)) {
    if (order.length < 6 && !taxedAfter(t, unders)) order.push(t);
  }
  const tries = order.flatMap((t) => {
    const above = unders.filter((u) => u.at < t.at);
    return above.length < unders.length ? [{ t, on: above }, { t, on: unders }] : [{ t, on: unders }];
  });
  const fit = (own: readonly Item[], worth: Worth, closely = false): Settled | null => {
    const sum = add(own.map((i) => i.price));
    // What's over the bill's own word for what the items come to is in their prices already: "Product discount".
    const inside = Math.max(-1, ...subtotals.filter((s) => Math.abs(s.value - sum) <= 1).map((s) => s.at));
    for (const { t, on } of tries) {
      const charges = (inside < 0 ? null : reach(sum, on.filter((u) => u.at > inside), t.value, closely)) ?? reach(sum, on, t.value, closely);
      // Its last word is what it has to come to. Another of its totals is something to go by, and less.
      if (charges) return { items: [...own], charges, total: t.value, worth: t === order[0] ? worth : MENDED };
    }
    return null;
  };

  // As read. Then with each price as the last figure on its row, or as the price of one.
  // Then without a row that's what those before it come to, which is a subtotal whatever it's called.
  const signs = bySigns(items, unders, subtotals, order, blank, asides);
  let before = 0;
  const readings: Item[][] = [
    items,
    items.map((i) => ({ ...i, price: i.last })),
    items.map((i) => ({ ...i, price: Math.round((i.quantity ?? 1) * i.price) })),
    items.filter((i, n) => {
      const own = n < 2 || i.price !== before;
      if (own) before += i.price;
      return own;
    }),
    // The customer's copy under the shop's, or the same picture twice.
    ...(items.length % 2 === 0 && items.every((i, n) => i.price === items[(n + items.length / 2) % items.length]!.price) ? [items.slice(0, items.length / 2)] : []),
  ];
  for (const reading of readings) {
    const settled = fit(reading, reading === items ? ASREAD : MENDED);
    if (settled && signs?.settled.worth === MENDED && signs.by >= (settled.worth < ASREAD || (subtotals.length > 0 && !subtotals.some((s) => Math.abs(s.value - add(reading.map((i) => i.price))) <= 1)) ? 0 : FAR)) return signs.settled;
    if (settled) return settled;
  }

  if (signs?.settled.worth === MENDED) return signs.settled;

  // With the total put right, and then with a price or two: against the items' own subtotal, or the total.
  for (const { t, on } of tries) {
    const settled = retotal(items, on, t.value, [...subtotals, ...totals.filter((o) => o !== t)], paid);
    if (settled) return settled;
  }
  const sum = add(items.map((i) => i.price));
  // Not on a page of nothing but charges, which no bill is: every price is tried with all of them.
  const mendable = unders.length <= MOST_UNDERS;
  for (const s of mendable ? subtotals : []) {
    const mended = Math.abs(s.value - sum) > 1 ? repair(items, (n) => Math.abs(n - s.value) <= 1) : null;
    const settled = mended && fit(mended, MENDED);
    if (settled) return settled;
  }
  for (const { t, on } of mendable ? tries : []) {
    const mended = repair(items, (n) => reach(n, on, t.value, true) !== null);
    if (mended) return fit(mended, MENDED, true)!;
  }

  for (const { t, on } of tries) {
    const settled = retotal(items, on, t.value, [], paid, true);
    if (settled) return settled;
  }
  if (tries.length === 0) {
    // Nothing on it is called a total. Then it's what was paid, or a row at the foot that's what those over it come to.
    for (const own of [unders, unders.filter((u) => !TAXES.includes(u.kind))]) {
      const settled = retotal(items, own, 0, subtotals, paid);
      if (settled) return settled;
    }
    const foot = items[items.length - 1];
    const over = items.slice(0, -1);
    if (foot && over.length > 1 && !foot.sure && foot.quantity === null && over.some((i) => i.quantity !== null) && foot.price === add(over.map((i) => i.price))) return { items: over, charges: [], total: foot.price, worth: ASREAD };
  }

  if (signs) return signs.settled;

  // It doesn't add up. What's on top is then what takes the bill's own subtotal to its total, or else all it says is.
  for (const { t, on } of tries) {
    for (const s of [...subtotals, ...totals].filter((o) => o.at < t.at)) {
      const charges = reach(s.value, on, t.value);
      if (charges) return { items, charges, total: t.value, worth: OFF };
    }
  }
  return { items, charges: charge(sum, once(tries[0]?.on ?? unders)), total: tries[0]?.t.value ?? null, worth: OFF };
}

// ---------------------------------------------------------------------------
// How it's put.

/** "PANEER BUTTER MASALA" as "Paneer Butter Masala". Anything not all in capitals is left as it is. */
const calm = (text: string) => (/\p{Ll}{2}/u.test(text) ? text : text.replace(/[\p{L}’']+/gu, (w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase()));

/** Words as a name to show, without the dots and dashes a bill pads with, or what's after a bar. A bracket at the end stays if it was opened. */
const tidy = (words: readonly string[]) => {
  // The mark that says it's vegetarian comes back as a letter by itself.
  const text = textOf(words)
    .replace(/(\S)\s*\|.*$/, '$1')
    .replace(/^[a-z] (?=\p{Lu})/u, '')
    // The day, on a hotel's, and the code for the kind of thing it is.
    .replace(/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4} (?=\p{L})/u, '')
    .replace(/(\S) hsn(?: ?\d*)$/i, '$1')
    // "ldli": no word starts like that, and an I looks the same.
    .replace(/(^|[^\p{L}\p{N}])l(?=[bcdfgkmnpqrstvz]\p{Ll})/gu, '$1I');
  const end = text.includes('[') ? /^[^\p{L}\p{N}([]+|[^\p{L}\p{N})%\]]+$/gu : /^[^\p{L}\p{N}(]+|[^\p{L}\p{N})%]+$/gu;
  return calm(text.replace(end, '').replace(/\s+/g, ' '));
};

/** Their names, without that mark where it's a letter they start with. */
function namesOf(items: readonly Item[]): string[] {
  const names = items.map((i) => tidy(i.words));
  const marked = names.filter((n) => /^[OD] \p{Lu}/u.test(n));
  return names.map((n) => (marked.length > 1 || /^O /.test(n) ? n.replace(/^[OD] (?=\p{Lu})/u, '') : n));
}

const percentText = (n: number) => `${Math.round(n * 100) / 100}%`;

/** The charges as they're shown: CGST and SGST as the one GST they are, and the rest under their own names. */
function put(charges: readonly Charge[], items: number): BillCharge[] {
  const isGst = (c: Charge) => c.kind === 'gst' || c.kind === 'tax';
  const gst = charges.filter(isGst);
  const amount = add(gst.map((g) => g.amount));
  // CGST and SGST are half each. A bill with things at different rates has no one percent to give.
  const rates = gst.map((g) => g.percent);
  const said = gst.length <= 2 && new Set(rates).size === 1 && rates[0] ? rates[0] * gst.length : null;
  const worked = [5, 12, 18, 28, 40].find((r) => Math.abs((amount * 100) / items - r) < 0.06);
  const percent = said !== null && [5, 12, 18, 28, 40].includes(said) ? said : (worked ?? null);
  const names: Partial<Record<Kind, string>> = { vat: 'VAT', cess: 'Cess', service: 'Service charge', discount: 'Discount', tip: 'Tip', round: 'Round off' };
  return charges
    .filter((c) => !isGst(c) || c === gst[0])
    .map((c) => {
      if (isGst(c)) return { label: percent === null ? 'GST' : `GST ${percentText(percent)}`, amount };
      const name = names[c.kind] ?? (tidy(c.words) || 'Charge');
      return { label: c.percent === null ? name : `${name} ${percentText(c.percent)}`, amount: c.amount };
    })
    .filter((c) => c.amount !== 0);
}

/** Who the bill is from: the first name at the top set as large as any, that isn't what kind of bill it is. */
function placeOf(rows: readonly Row[]): string | null {
  const names = rows.slice(0, 7).filter((r) => {
    const texts = r.words.map((w) => w.text);
    const said = plain(texts);
    return (
      said.replace(/ /g, '').length >= 3 &&
      !texts.some((t) => /\d{3}/.test(t)) &&
      // The Harbour Room is a place. "Room 204" isn't.
      (kindOf(texts) !== 'about' || /\b(room|table)$/.test(said)) &&
      !texts.some((t) => /^\d+$/.test(t)) &&
      !/\b(invoice|receipt|memo|bill|estimate|duplicate|original|copy|welcome|om|shree ganesh|namaha?)\b/.test(said)
    );
  });
  const tallest = Math.max(0, ...names.map((r) => r.height));
  const row = names.find((r) => r.height > 0.8 * tallest);
  return row ? tidy(row.words.map((w) => w.text)).slice(0, 60) || null : null;
}

// ---------------------------------------------------------------------------
// Whether it's a bill at all.

/**
 * What to make of a page with no total on it that could be read, no tax and no
 * columns with names, only rows that end in a number. Any picture can be shared
 * with the app, and a chat, a visiting card and a kitchen's ticket have such
 * rows as well. These are things with a price, or else there are none here.
 *
 * A row says so itself when it's so many times what one costs, and it's enough
 * that the page has a total or a tax by name. Otherwise it takes two of them:
 * with the sign or the paise that make it money, or whole numbers one under the
 * other, as on a menu. One alone is a year, or a pin code.
 *
 * And when all the money there is on it is one amount, however often it's said,
 * it's a payment that went through. That's what it came to, and it has no items.
 */
function onlyPrices(items: readonly Item[], lines: readonly Line[]): { items: readonly Item[]; total: number | null } {
  const named = lines.some((l) => l.kind !== null && (SUMS.includes(l.kind) || TAXES.includes(l.kind)));
  const isMoney = ({ from }: Item) => from.rupees || from.places === 2;
  const inLine = (a: Figure, b: Figure) => Math.abs(a.right - b.right) < (2 * (a.right - a.x)) / String(a.value).length;
  const likely = items.filter((i) => i.price >= 5 * RUPEE && i.price < 10_000 * RUPEE && /\p{L}{2}/u.test(textOf(i.words)) && !isCode(i.words));
  const priced = likely.filter((i) => named || i.sure || likely.some((o) => o !== i && (isMoney(i) ? isMoney(o) : inLine(i.from, o.from))));
  const isBill = priced.length > items.length / 2;
  const said = [...new Set(lines.flatMap((l) => l.all.filter((f) => f.rupees && !f.percent && f.value > 0).map(paise)))];
  if (said.length === 1 && (!isBill || items.every((i) => i.price === said[0]))) return { items: [], total: said[0]! };
  return { items: isBill ? items : [], total: null };
}

interface Reading {
  bill: Bill;
  worth: Worth;
  /** How many of its rows add up by themselves, which is what says that a price is beside its own name. */
  sure: number;
  /** Whether its total goes by that name, and isn't what the items come to for want of one. */
  final: boolean;
}

/** The bill's lines sorted, and made to add up. */
function sortOut(lines: readonly Line[], way?: Way): { sorted: Sorted; settled: Settled } {
  const sorted = sort(lines, way);
  const numbered = isNumbered(sorted.items, sorted.columns);
  const led = sorted.items.filter((i) => i.leads.length > 0).length > sorted.items.length / 2;
  for (const item of sorted.items) {
    const lead = item.times ? item.leads[item.leads.length - 1] : item.leads[numbered ? 1 : 0];
    if ((item.quantity === null || (item.times && !item.sure)) && lead && isCount(lead)) item.quantity = lead.value;
    // One name with a number in front where the rest have none, and it isn't how many: 7 Up.
    else if (lead && !led && item.quantity !== lead.value) item.words = [String(lead.value), ...item.words];
  }
  return { sorted, settled: settle(sorted) };
}

/** No bill is longer than this. Pages that are get read the one way, as the others would take a while. */
const MOST_LINES = 250;

function read(rows: readonly Row[], sign?: RegExp): Reading {
  const lines = rows.map((r) => linesOf(r, sign));
  let { sorted, settled } = sortOut(lines.flat());
  const ways: Way[] = [...(lines.flat().some((l) => l.figures.some((f) => f.minus)) ? [{ dash: true }] : []), ...(lines.flat().some((l) => l.kind && LOOSE.includes(l.kind)) ? [{ loose: true }] : [])];
  for (const way of ways) {
    if (settled.worth === ASREAD || rows.length > MOST_LINES) break;
    const other = sortOut(lines.flat(), way);
    if (other.settled.worth > settled.worth && (way.dash || other.settled.worth === ASREAD)) ({ sorted, settled } = other);
  }
  const { charges, worth } = settled;
  const isBill = settled.total !== null || charges.length > 0 || sorted.columns !== null;
  const { items, total } = isBill ? settled : onlyPrices(settled.items, lines.flat());
  // All there is on it is one fee: "Toll  125.00".
  if (items.length === 0 && total === null && charges.length === 1 && charges[0]!.amount > 0) return { bill: { place: placeOf(rows.slice(0, 1)), items: [], charges: [], total: charges[0]!.amount, taxInside: false }, worth, sure: 0, final: false };
  const names = namesOf(items);
  // The rows over the first item, or over the columns' names.
  let start = 0;
  let line = 0;
  const first = lines.flat().findIndex((l) => l.columns);
  const until = first >= 0 ? first : sorted.start;
  while (start < rows.length && line < until) line += lines[start++]!.length;
  return {
    bill: {
      place: items.length > 0 || isBill ? placeOf(rows.slice(0, start)) : null,
      items: items.map((i, n) => ({ name: names[n]!, quantity: (i.sure ? null : (i.many ?? countOf(i.price, i.each))) ?? i.quantity ?? 1, price: i.price })),
      charges: put(charges, add(items.map((i) => i.price))),
      total,
      taxInside: total !== null && sorted.unders.some((u) => TAXES.includes(u.kind) && u.amount !== 0) && !charges.some((c) => TAXES.includes(c.kind)),
    },
    worth,
    sure: items.filter((i) => i.sure).length,
    final: sorted.totals.length > 0,
  };
}

/** How far what's on a bill is from what it says it comes to. */
const missing = ({ items, charges, total }: Bill) => (total === null ? Infinity : Math.abs(total - add(items.map((i) => i.price)) - add(charges.map((c) => c.amount))));

/**
 * The best of the ways to read it. The rows are put together one way and the
 * other (rows.ts). The one that adds up is right, or the one with more rows that
 * do. When neither adds up as it was read, it's tried once more with the letters
 * in front of amounts as the rupee sign, which is then taken if it's better.
 *
 * And a reader can see something there each time and not know what: a stray mark
 * in front of some amounts, and a 2 or a 7 in front of all the others. Then
 * that's the sign, whether it adds up or not.
 */
function best(ways: ReadonlyArray<readonly Row[]>): Reading {
  const better = (a: Reading, b: Reading) => ((b.worth - a.worth || b.sure - a.sure || missing(a.bill) - missing(b.bill)) > 0 ? b : a);
  const plainly = ways.map((rows) => read(rows)).reduce(better);
  if (plainly.worth === ASREAD || ways[0]!.length > MOST_LINES) return plainly;
  const words = ways[0]!.flatMap((r) => r.words.map((w) => w.text));
  const amounts = words.filter((w) => /\d[.,]\d\d$/.test(w));
  // One is a smudge.
  if (amounts.filter((w) => MARKED.test(w)).length > 1 && amounts.every((w) => MARKED.test(w) || MIXED.test(w))) {
    const mixed = ways.map((rows) => read(rows, MIXED)).reduce(better);
    if (mixed.worth >= plainly.worth) return mixed;
  }
  if (!words.some((w) => LETTERED.test(w))) return plainly;
  const lettered = ways.map((rows) => read(rows, LETTERED)).reduce(better);
  if (lettered.worth !== plainly.worth) return lettered.worth > plainly.worth ? lettered : plainly;
  return lettered.final && !plainly.final ? lettered : better(plainly, lettered);
}

// ---------------------------------------------------------------------------
// More than one picture of it.

const pairsOf = (name: string) => new Set([...name].slice(1).map((c, i) => [...name][i]! + c));
/** Whether two names in pairs of letters are much the same, as the same one is when it's read twice. */
const isAlike = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size > 0 && b.size > 0 && 2 * [...a].filter((p) => b.has(p)).length >= 0.6 * (a.size + b.size);

/** What there is to know a row by when it's seen twice: the amount it ends in, and its name in pairs of letters. */
interface Known {
  amount: number | undefined;
  /** Whether it's a row with an amount, or only words and small numbers. */
  priced: boolean;
  pairs: Set<string>;
}

function known({ words }: Row): Known {
  const figures = words.flatMap((w) => readFigure(w.text) ?? []);
  return { amount: figures[figures.length - 1]?.value, priced: figures.some((f) => f.places === 2 || f.value >= 10), pairs: pairsOf(plain(words.map((w) => w.text))) };
}

/** Whether two rows are the same one: they end in the same amount, after much the same name. */
const isSame = (a: Known, b: Known) => !!a.amount && a.amount === b.amount && isAlike(a.pairs, b.pairs);

/** A page's rows without those at its top that the page before ends in, as when two pictures of a long bill share a few so as not to miss one. */
function after(before: readonly Row[], page: readonly Row[]): readonly Row[] {
  if (page.length === 0) return page;
  const [own, others] = [before.slice(-page.length).map(known), page.map(known)];
  let most = { same: 0, drop: 0 };
  for (let drop = 1; drop <= own.length; drop++) {
    const end = own.slice(-drop);
    const same = end.filter((row, i) => isSame(row, others[i]!)).length;
    if (same > most.same && 2 * same >= end.filter((row) => row.priced).length) most = { same, drop };
  }
  return page.slice(most.drop);
}

/** The orders the pages could be in, first the one they came in. A phone's files come as they were tapped. */
function orders<T>(pages: readonly T[]): T[][] {
  if (pages.length > 3) return [[...pages], [...pages].reverse()];
  return pages.length < 2 ? [[...pages]] : pages.flatMap((p, i) => orders([...pages.slice(0, i), ...pages.slice(i + 1)]).map((rest) => [p, ...rest]));
}

/** A page's rows, put together the one way and the other (rows.ts). */
type Page = ReadonlyArray<readonly Row[]>;

/** Pages as the one bill: every row of them, or without the ones that seem to be on two of them when that's what adds up. */
function join(pages: readonly Page[]): Reading {
  const rowsBy = (more: (rows: readonly Row[], page: readonly Row[]) => readonly Row[]) => pages[0]!.map((_, how) => pages.reduce<readonly Row[]>((rows, p) => [...rows, ...more(rows, p[how]!)], []));
  const [every, once] = [rowsBy((_, page) => page), rowsBy(after)];
  const reading = best(every);
  if (reading.worth === ASREAD || once.every((rows, how) => rows.length === every[how]!.length)) return reading;
  const other = best(once);
  return other.worth >= reading.worth ? other : reading;
}

/** How many of a bill's items are on another too: at the same price, and by much the same name unless that's no matter. */
const onBoth = (a: Bill, b: Bill, byName: boolean) => a.items.filter((i) => b.items.some((o) => o.price === i.price && (!byName || isAlike(pairsOf(o.name), pairsOf(i.name))))).length;

/**
 * Whether two readings are of the one bill, or of a part of it. A card's slip has
 * nothing to list, so what it comes to is all there is to go by. Two bills that
 * each add up to something else are two, though the same was had both times.
 */
function isCopy(a: Reading, b: Reading): boolean {
  const [less, more] = a.bill.items.length < b.bill.items.length ? [a, b] : [b, a];
  const alike = a.bill.total === b.bill.total;
  if (less.bill.items.length === 0) return alike;
  if (!alike && a.worth === ASREAD && b.worth === ASREAD && a.final && b.final) return false;
  return 2 * onBoth(less.bill, more.bill, !alike) > less.bill.items.length;
}

const withoutCopies = (bills: readonly Reading[]) => bills.reduce<Reading[]>((kept, r) => (kept.some((k) => isCopy(k, r)) ? kept : [...kept, r]), []);

/** Whether it's a bill by itself: it says what it comes to, and that's what's on it. */
const isWhole = (r: Reading) => r.final && r.bill.items.length > (r.worth === ASREAD ? 0 : 1) && r.worth !== OFF;

/** Every so many of them, in the order they're in. */
const setsOf = <T>(all: readonly T[], size: number): T[][] => (size === 0 ? [[]] : all.flatMap((one, i) => setsOf(all.slice(i + 1), size - 1).map((rest) => [one, ...rest])));

/** How many rows are read again, all in all, to find which pictures go together. A phone takes a second or two over these, and can do nothing else. */
const MOST_TRIED = 500;

/**
 * The bills in these pictures. Mostly the one, and more than one picture is a
 * bill too long for one. When they don't add up like that, some of its rows may
 * be on two of them, or they may be in some other order. Or they're a bill
 * each, or one of them is in two and another isn't. Then all of them are given,
 * also one that doesn't add up: none is left out without a word. Or one is the
 * bill, and the other what the card said.
 */
export function readBills(pages: readonly BillPage[]): Bill[] {
  const hows = ['level', 'along'] as const;
  const read: Page[] = pages.map((p) => hows.map((how) => rowsOf(p, how)));
  let one = best(hows.map((_, h) => read.flatMap((p) => p[h]!)));
  if (pages.length < 2) return [one.bill];
  if (add(read.map(([rows]) => rows!.length)) > MOST_LINES) {
    // Too much to try together. They're a bill each if every one of them is by itself, unless they add up as the one.
    const each = read.map(best);
    const hasAll = one.worth === ASREAD && one.bill.items.length >= add(each.map((r) => r.bill.items.length));
    return each.every(isWhole) && !hasAll ? withoutCopies(each).map((r) => r.bill) : [one.bill];
  }

  const joined = new Map<string, Reading>();
  let tried = 0;
  /** Some of the pictures as one bill, in that order. */
  const together = (some: readonly number[]): Reading => {
    const key = some.join();
    if (!joined.has(key)) {
      if (some.length > 1) tried += add(some.map((n) => read[n]![0]!.length));
      joined.set(key, join(some.map((n) => read[n]!)));
    }
    return joined.get(key)!;
  };
  const numbers = pages.map((_, n) => n);
  const alone = numbers.map((n) => together([n]));
  const itemsOn = (n: number) => alone[n]!.bill.items;
  /** Whether a bill made of some pictures has what's on each. One can add up by itself, with the next left out. */
  const hasAll = (r: Reading, some: readonly number[]) =>
    some.every((n) => 2 * itemsOn(n).filter((i) => r.bill.items.some((o) => o.price === i.price || isAlike(pairsOf(o.name), pairsOf(i.name)))).length >= itemsOn(n).length);

  // Those that are a bill by themselves, and then the ones that others make.
  const found = numbers.filter((n) => isWhole(alone[n]!)).map((n) => ({ reading: alone[n]!, of: [n] }));
  let left = numbers.filter((n) => !isWhole(alone[n]!));
  const lists = () => left.filter((n) => itemsOn(n).length > 0);
  /** The first of these that's a whole bill with its pictures in some order, one that adds up as it was read before one that had to be mended. */
  const firstOf = (sets: readonly number[][]) => {
    let mended: (typeof found)[number] | null = null;
    for (const of of sets.flatMap(orders)) {
      if (tried > MOST_TRIED) break;
      const reading = together(of);
      if (!isWhole(reading) || !hasAll(reading, of) || reading.bill.items.length <= Math.max(...of.filter((n) => isWhole(alone[n]!)).map((n) => itemsOn(n).length), 0)) continue;
      if (reading.worth === ASREAD) return { reading, of };
      mended ??= { reading, of };
    }
    return mended;
  };
  // One with a single row on it may list nothing until its total's there.
  for (let size = 2; size <= left.length; size++) {
    const next = firstOf(setsOf(left, size));
    if (!next) continue;
    found.push(next);
    left = left.filter((n) => !next.of.includes(n));
    size = 1;
  }
  // The foot of one can seem to be a bill by itself, until what's over it is there as well.
  for (const n of lists()) {
    const next = firstOf(found.filter((f) => f.of.length === 1).map((f) => [n, ...f.of]));
    if (!next) continue;
    found.splice(found.findIndex((f) => f.of.length === 1 && next.of.includes(f.of[0]!)), 1, next);
    left = left.filter((l) => l !== n);
  }
  // What's left doesn't add up. One with no total goes with another that has it. Otherwise it's a bill as it is, unless it's no more than a line.
  for (const n of lists().filter((l) => !alone[l]!.final && alone[l]!.worth === OFF)) {
    if (!left.includes(n) || tried > MOST_TRIED) continue;
    const next = left.filter((l) => l !== n).map((l) => ({ reading: together([n, l]), of: [n, l] })).find((f) => f.reading.final && hasAll(f.reading, f.of));
    if (!next) continue;
    found.push(next);
    left = left.filter((l) => !next.of.includes(l));
  }
  found.push(...lists().filter((n) => itemsOn(n).length > 1).map((n) => ({ reading: alone[n]!, of: [n] })));

  const bills = withoutCopies(found.sort((a, b) => Math.min(...a.of) - Math.min(...b.of)).map((f) => f.reading));
  const several = bills.length > 1 && bills.some(isWhole);
  // One of two can look like the whole of it, with all of the other left out. When it isn't, a part may have seemed to be a bill.
  const isAll = (r: Reading) => (several ? r.worth !== OFF && r.bill.items.length >= add(bills.map((b) => b.bill.items.length)) : r.worth === ASREAD);
  if (isAll(one)) return [one.bill];
  if (several && bills.every((r) => r.worth !== OFF)) return bills.map((r) => r.bill);
  for (const order of orders(numbers)) {
    const other = together(order);
    if (isAll(other)) return [other.bill];
    if (other.worth > one.worth) one = other;
  }
  return several ? bills.map((r) => r.bill) : [(alone.find((r) => r.worth > one.worth) ?? one).bill];
}

/** The first of them. */
export const readBill = (pages: readonly BillPage[]): Bill => readBills(pages)[0]!;

/**
 * The rows of a bill, from the words a phone's text reader found on a picture
 * of it.
 *
 * A reader hands back runs of words, each word with where it is. It splits a
 * row wherever there's a wide gap, so "Masala Dosa", "2" and "160.00" can come
 * as three runs, in no useful order, or two of them as one. A row is put back
 * together from where its runs are: level with each other, side by side.
 *
 * A picture is never quite straight, and paper isn't quite flat, so "level" is
 * along the way the text itself runs, and that can change from the top of the
 * page to the foot, and from one side to the other. There are two ways to go
 * from there, and each gets photos right that the other doesn't. One levels the
 * whole page and takes what's then at one height. The other goes from left to
 * right, and puts each run after the one it follows on from. Which was right is
 * for the bill's own sums to say (readBill.ts).
 */

/** One word, and where it is on the picture, in pixels from its top left. */
export interface Word {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What was read off one picture: runs of words, each run never more than one row of the bill. */
export interface BillPage {
  lines: ReadonlyArray<{ words: readonly Word[] }>;
  /** What each QR code on it says. */
  codes?: readonly string[];
}

/** One row of the bill, left to right. */
export interface Row {
  words: Word[];
  /** How far down the page it is, once the page is level. */
  at: number;
  /** How tall its letters are. */
  height: number;
}

export const right = (w: Word) => w.x + w.width;
const middle = (w: Word) => w.y + w.height / 2;
const across = (w: Word) => w.x + w.width / 2;

export const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

interface Run {
  words: Word[];
  left: number;
  right: number;
  /** Where its middle is. */
  x: number;
  y: number;
  height: number;
  /** How far down it goes for each pixel across, when it's long enough to say. */
  lean: number | null;
}

/** Letters of other alphabets that look the same as ours. A reader that knows them all can take "Kaapi" for Russian. */
const LOOKALIKES = Object.fromEntries(
  [
    ['АВСЕНІЈКМОРЅТХУасеіјорѕхуктмвнЗз', 'ABCEHIJKMOPSTXYaceijopsxyktmbh33'],
    ['ΑΒΕΖΗΙΚΜΝΟΡΤΥΧοικν', 'ABEZHIKMNOPTYXoikv'],
  ].flatMap(([theirs, ours]) => [...theirs!].map((c, i) => [c, ours![i]!]))
);
const inOurs = (text: string) => text.replace(/[\u0370-\u04FF]/g, (c) => LOOKALIKES[c] ?? c);

/** How tall the letters of a leaning word are. The box around it is taller, by as much as the word climbs. */
function tallOf(w: Word, lean: number): number {
  const angle = Math.min(0.6, Math.atan(Math.abs(lean)));
  const tall = (w.height * Math.cos(angle) - w.width * Math.sin(angle)) / Math.cos(2 * angle);
  return Math.min(w.height, Math.max(0.3 * w.height, tall));
}

function toRun(given: readonly Word[]): Run | null {
  const words = given
    .filter((w) => w.text.trim() !== '' && w.width > 0 && w.height > 0)
    .map((w) => ({ ...w, text: inOurs(w.text) }))
    .sort((a, b) => a.x - b.x);
  const first = words[0];
  const last = words[words.length - 1];
  if (!first || !last) return null;
  const long = across(last) - across(first);
  const lean = long > 0 ? (middle(last) - middle(first)) / long : 0;
  const height = median(words.map((w) => tallOf(w, lean)));
  return {
    words,
    left: first.x,
    right: Math.max(...words.map(right)),
    x: (across(first) + across(last)) / 2,
    y: (middle(first) + middle(last)) / 2,
    height,
    lean: long > 4 * height ? lean : null,
  };
}

/** A photo taken by hand can lean by thirty degrees. More is a run read wrongly. */
const MOST_LEAN = 0.6;

/** How a page of only short runs leans: the way that puts the most of them level with one another. */
function leanBetween(runs: readonly Run[]): number {
  const pairs = runs.flatMap((a, i) =>
    runs.slice(i + 1).flatMap((b) => {
      const [dx, dy, near] = [b.x - a.x, b.y - a.y, 0.2 * Math.min(a.height, b.height)];
      return Math.abs(dx) > 4 * a.height && Math.abs(dy) < MOST_LEAN * Math.abs(dx) + near ? [{ dx, dy, near }] : [];
    })
  );
  let best = { lean: 0, level: 0 };
  for (let step = 0; step <= MOST_LEAN * 200; step++) {
    for (const lean of step === 0 ? [0] : [step / 200, -step / 200]) {
      const level = pairs.filter((p) => Math.abs(p.dy - lean * p.dx) < p.near).length;
      if (level > best.level) best = { lean, level };
    }
  }
  return best.lean;
}

/** 0, -1, 1, -2, 2 and so on. What's nearest to nothing is tried first, so of two that do as well it's the one taken. */
const outward = (most: number) => Array.from({ length: 2 * most + 1 }, (_, i) => (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2));

/** A page's shape: how it leans in the middle, how much more so at the foot and less at the top, and how far a curl has its middle down from its sides. */
interface Shape {
  lean: number;
  fan: number;
  curl: number;
}

/**
 * Where each run would be on a page that's level and flat, so that what's on
 * one row is at one height. One photographed from above or below leans one way
 * at the top, and less so, or the other way, at the foot. And paper curls, as a
 * receipt does in the hand: its middle is further down than its sides, or up.
 *
 * The runs say how they lean themselves, which is a rough guess when they're
 * short, as a tail on the last letter makes one look lower. The names on the
 * left and the amounts far off on the right say it better. So it's the shape
 * that puts the most of them level with one another, and each run's own words,
 * of those that have the runs lean much as they do.
 */
function flat(runs: readonly Run[]): (run: Run) => number {
  const say = runs.filter((r) => r.lean !== null && Math.abs(r.lean) < MOST_LEAN);
  const tall = median(runs.map((r) => r.height));
  const [top, foot] = [Math.min(...runs.map((r) => r.y)), Math.max(...runs.map((r) => r.y))];
  const [left, end] = [Math.min(...runs.map((r) => r.left)), Math.max(...runs.map((r) => r.right))];
  const [centre, half] = [(left + end) / 2, (end - left) / 2];
  /** From -1 at the top to 1 at the foot. */
  const down = (y: number) => (foot > top ? (2 * (y - top)) / (foot - top) - 1 : 0);
  /** How much of a curl there is at a place across the page, and how that has a run lean there. */
  const sag = (x: number) => 1 - ((x - centre) / half) ** 2;
  const tilt = (x: number) => (-2 * (x - centre)) / half ** 2;

  const pair = (a: { x: number; y: number }, b: { x: number; y: number }, height: number) => ({ dx: b.x - a.x, dy: b.y - a.y, off: 0.4 * height, at: down((a.y + b.y) / 2), sag: sag(b.x) - sag(a.x) });
  // A page full of print has fifty times what a bill has. So many of them say it as well as all of them do.
  const every = Math.ceil(runs.length ** 2 / 2 / 10_000);
  const pairs = runs.flatMap((a, i) => runs.slice(i + 1).flatMap((b, j) => ((i + j) % every === 0 && Math.abs(b.x - a.x) > 8 * a.height ? [pair(a, b, Math.min(a.height, b.height))] : [])));
  const middleOf = (w: Word) => ({ x: across(w), y: middle(w) });
  const known = runs.flatMap((r) => r.words.slice(1).map((w) => pair(middleOf(r.words[0]!), middleOf(w), r.height)));
  const level = (near: typeof pairs, { lean, fan, curl }: Shape) => {
    let sum = 0;
    for (const p of near) sum += Math.max(0, 1 - Math.abs(p.dy - (lean + fan * p.at) * p.dx - curl * p.sag) / p.off);
    return sum;
  };

  const between = say.length === 0 ? leanBetween(runs) : 0;
  /** How it leans in the middle, going by what the runs say, with that curl and when it leans this much more at the foot. */
  const guess = (curl: number, fan: number) => (say.length === 0 ? between : median(say.map((r) => r.lean! - curl * tilt(r.x) - fan * down(r.y))));
  const plain = { shape: { lean: guess(0, 0), fan: 0, curl: 0 }, level: 0 };
  let best = plain;
  for (const c of outward(3)) {
    const curl = (c / 2) * tall;
    const about = guess(curl, 0);
    const near = [...known, ...pairs.filter((p) => Math.abs(p.dy - curl * p.sag - about * p.dx) < 0.1 * Math.abs(p.dx) + p.off)];
    let own = plain;
    const attempt = (shape: Shape) => {
      const now = level(near, shape);
      if (now > own.level + 1e-9) own = { shape, level: now };
    };
    // Roughly, and then closer to the best of those.
    for (const j of outward(15)) {
      const lean = guess(curl, j / 100);
      for (const i of outward(4)) attempt({ lean: lean + i / 100, fan: j / 100, curl });
    }
    const rough = own.shape;
    for (const i of outward(1)) for (const j of outward(1)) for (const k of outward(1)) attempt({ lean: rough.lean + i / 200, fan: rough.fan + j / 200, curl: rough.curl + (k / 4) * tall });
    if (own.level > best.level + 1e-9) best = own;
  }
  const { lean, fan, curl } = best.shape;
  return (run) => run.y - (lean + fan * down(run.y)) * (run.x - centre) - curl * sag(run.x);
}

export type Joining = 'level' | 'along';

/** The page's rows, top to bottom. */
export function rowsOf(page: BillPage, how: Joining = 'level'): Row[] {
  const runs = page.lines.map((l) => toRun(l.words)).filter((r): r is Run => r !== null);
  if (runs.length === 0) return [];
  const rows = how === 'along' ? joinAlong(runs) : joinLevel(runs, flat(runs));
  return rows
    .sort((a, b) => a.at - b.at)
    .map(({ runs: own, at, height }) => ({ words: own.flatMap((r) => r.words).sort((a, b) => a.x - b.x), at, height }));
}

interface Joined {
  runs: Run[];
  at: number;
  height: number;
}

/** What's at one height, once the page is level. */
function joinLevel(runs: readonly Run[], place: (run: Run) => number): Joined[] {
  const level = runs.map((run) => ({ run, at: place(run) })).sort((a, b) => a.at - b.at);

  const rows: Joined[] = [];
  for (const { run, at } of level) {
    // Only the last few can be level with it: they're in order down the page.
    const row = rows
      .slice(-3)
      .filter((r) => Math.abs(r.at - at) < 0.55 * Math.min(r.height, run.height) && !r.runs.some((o) => over(o, run)))
      .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0];
    if (!row) {
      rows.push({ runs: [run], at, height: run.height });
      continue;
    }
    row.at = (row.at * row.runs.length + at) / (row.runs.length + 1);
    row.runs.push(run);
    row.height = median(row.runs.map((r) => r.height));
  }
  return rows;
}

/** From left to right: each run after the one that comes nearest to it, carried on the way the text leans between them. */
function joinAlong(runs: readonly Run[]): Joined[] {
  const say = runs.filter((r) => r.lean !== null && Math.abs(r.lean) < MOST_LEAN);
  const all = say.length === 0 ? leanBetween(runs) : 0;
  // A short run doesn't say how it leans, so it goes by the three long ones nearest to it.
  const far = (a: Run, b: Run) => Math.abs(a.y - b.y) + 0.3 * Math.abs(a.x - b.x);
  const leans = new Map(
    runs.map((run) => {
      if (say.includes(run)) return [run, run.lean!];
      return [run, say.length === 0 ? all : median([...say].sort((a, b) => far(a, run) - far(b, run)).slice(0, 3).map((r) => r.lean!))];
    })
  );
  const tall = median(runs.map((r) => r.height));

  const rows: Run[][] = [];
  for (const run of [...runs].sort((a, b) => a.left - b.left)) {
    let best: { row: Run[]; off: number } | null = null;
    for (const row of rows) {
      const last = row[row.length - 1]!;
      if (over(last, run) || run.x < last.x) continue;
      const off = Math.abs(last.y + ((leans.get(last)! + leans.get(run)!) / 2) * (run.x - last.x) - run.y);
      if (off < 0.7 * tall && (best === null || off < best.off)) best = { row, off };
    }
    if (best) best.row.push(run);
    else rows.push([run]);
  }

  // In order down the page: by where each crosses the middle of it.
  const centre = (Math.min(...runs.map((r) => r.left)) + Math.max(...runs.map((r) => r.right))) / 2;
  return rows.map((own) => {
    const near = [...own].sort((a, b) => Math.abs(a.x - centre) - Math.abs(b.x - centre))[0]!;
    return { runs: own, at: near.y + leans.get(near)! * (centre - near.x), height: median(own.map((r) => r.height)) };
  });
}

/** Whether one is over the other, so they can't be side by side on one row. */
function over(a: Run, b: Run): boolean {
  const shared = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  return shared > 0.3 * Math.min(a.right - a.left, b.right - b.left);
}

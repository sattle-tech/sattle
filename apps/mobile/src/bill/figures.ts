/**
 * The numbers on a bill, as a text reader gives them back.
 *
 * Bills are printed small and faint, often with a slash through the zeros, so
 * what comes back is close to a number more often than it is one: "80.0ął",
 * "l6O.00", "1,250-00". This puts right what can only have been a digit, and
 * says how sure the shape of it is; whether it's the right number is for the
 * bill's own arithmetic to say (readBill.ts).
 */

import { right, type Word } from './rows';

/** A number on the bill. */
export interface Figure {
  /** In rupees, or whatever it counts: 2 for a quantity, 2.5 for a percent. */
  value: number;
  /** Digits after the point. Money mostly has two; a quantity none, or three. */
  places: number;
  percent: boolean;
  /** Written with a minus, or in brackets. */
  minus: boolean;
  /** Written with a rupee sign, or Rs, or with a mark before it that can only have been one. */
  rupees: boolean;
  /** Its last digit came back as something else, so it can be off by up to nine paise: "28.5łł" for 28.57. */
  vague: boolean;
  /** What it comes to with its first digit, where that's been taken for the rupee sign (readBill.ts). */
  whole?: number;
  /** The word it was read from. */
  said: string;
  x: number;
  right: number;
}

/** What gets read in place of a digit, once the rest of the word says it's a number. */
const MISREAD: Record<string, string> = {
  O: '0', o: '0', Q: '0', D: '0', U: '0', ø: '0', Ø: '0', ó: '0', ò: '0', ö: '0', ő: '0', '°': '0', ą: '0', ę: '0', ł: '0', '๐': '0',
  I: '1', l: '1', i: '1', '|': '1', '!': '1', í: '1', ı: '1', J: '1',
  Z: '2', z: '2',
  S: '5', s: '5', $: '5',
  b: '6', G: '6',
  B: '8',
  g: '9', q: '9',
};

/** Digits, then what a slashed zero at the end of a figure came back as: "630.00Šś", "425.0îŚ", "996332îŘ", "285.00v". Not "2.25L". */
const TAIL = /^(?:(.*\d[.,]\d{1,2}|\d{3,})([^\x00-\x7F]+)|(.*\d[.,]\d\d)[^\d.,%()\-lgkm]{1,3})$/i;

/** What can stand before an amount: the sign, a letter it's been read as, and stray marks. */
const BEFORE = /^(?:[₹₨]\p{L}(?=\d)|₹|₨|rs\.?|inr|re\.?|[EFRTZ](?=\d[\d,]*[.,]\d\d$)|[^\p{L}\p{N}.%@(+-])+/iu;
/** And after one: "/-", "/=", a stray stop, or what it's the price of one of: "699/ea". */
const AFTER = /(?:\/(?:ea|each|pcs?|kgs?|nos?|unit|plate|pkt|person|pax)|\/-|[/=*:;,'"`~|_]|\.(?!\d))+$/i;

/**
 * A word as a number, or null when it isn't one. Something with no digit at
 * all in it is a word, whatever it looks like.
 */
export function readFigure(text: string): Omit<Figure, 'x' | 'right' | 'said'> | null {
  // A rule across the page, or a code.
  if (text.length > 40) return null;
  // A point can come back as a dot in the middle, "70•00", or as two of them: "162:00", which is no time of day.
  let t = text.trim().replace(/(?:(\d)[•·]|(\d{3}):)(?=\d\d$)/, '$1$2.');
  // The minus as it's printed, and the longer dash.
  t = t.replace(/^(₹|rs\.?)?[−–](?=\S)/i, '$1-');
  // An amount in brackets is one taken off. A whole number in them isn't: "(2)" is how many.
  let minus = /^\(.*[.,]\d\d\)$/.test(t);
  t = t.replace(/^[(@]+/, '').replace(/\)+$/, '');
  const rupees = /^[^\p{L}\p{N}]*(₹|₨|rs|inr|re\b)|^[·•¿]/iu.test(t);
  t = t.replace(BEFORE, '');
  const sign = /^([+-])/.exec(t);
  if (sign) {
    minus = sign[1] === '-';
    t = t.slice(1).replace(BEFORE, '');
  }
  // "420.00%" is a slashed zero too many. Nothing on a bill is that many percent.
  const percent = /%$/.test(t) && !/\d{3}[.,]\d\d%$/.test(t);
  if (/%$/.test(t)) t = t.slice(0, -1);
  t = t.replace(AFTER, '');
  const tail = TAIL.exec(t);
  // Letters that stand for zeros are counted below, and the rest say nothing. The point is two from the end all the same.
  const vague = /[.,]\d[^\x00-\x7F]+$/.test(t);
  if (tail?.[3]) t = tail[3];
  else if (tail && [...tail[2]!].some((c) => !(c in MISREAD))) t = tail[1]!.replace(/[.,]\d$/, (paise) => `${paise}0`);
  // A seven with a slash through it: "2/0.00". A date has no point in it.
  if (/^\d*\/\d+[.,]\d\d$/.test(t)) t = t.replace('/', '7');
  if (/\d-$/.test(t)) {
    // "160-" is 160 with a dash after it, as in "160/-".
    t = t.slice(0, -1);
  }
  if (!/\d/.test(t)) return null;
  // "Sl", over the numbers down the side.
  if (/^s[1l|]$/i.test(t)) return null;
  // "300g" and "15s" are how much of it, and a word of its name.
  if (/^\d+['’]?[gls]$/i.test(t)) return null;
  // More letters than digits is a word with a number in it: "7up", "B2B". But "8O.OO" is only zeros.
  if (/^\d[\dOo]*[.,][\dOo]{2}$/.test(t)) t = t.replace(/o/gi, '0');
  const digits = t.replace(/\D/g, '').length;
  const others = t.replace(/[\d.,\s-]/g, '');
  if ([...others].length > digits || [...others].some((c) => !(c in MISREAD))) return null;
  const guessed = others.length > 0;
  t = [...t].map((c) => MISREAD[c] ?? c).join('');
  // Paise after a dash or a second point: "160-00", "1.250.00".
  t = t.replace(/[-.,](\d\d)$/, (whole, paise: string, at: number) => (/\d/.test(t.slice(0, at)) ? `#${paise}` : whole));
  const [whole = '', part] = t.includes('#') ? t.split('#') : splitPoint(t);
  const units = whole.replace(/[.,-]/g, '');
  // More digits than any bill comes to is a phone number, or the bill's own.
  if (!/^\d{0,8}$/.test(units) || (units === '' && part === undefined)) return null;
  if (!/^\d*$/.test(part ?? '')) return null;
  // A slashed zero can come back as two letters, so there can be one too many after the point: "80.0ął".
  const after = (part ?? '').slice(0, guessed ? 2 : 3);
  const places = after.length;
  const value = Number(`${units || '0'}.${after || '0'}`);
  return Number.isFinite(value) ? { value, places, percent, minus, rupees, vague } : null;
}

/** What's before the point and after it, where that isn't two digits: "2.5", "0.250", "40". */
function splitPoint(t: string): [string, string | undefined] {
  const at = t.lastIndexOf('.');
  return at < 0 ? [t, undefined] : [t.slice(0, at), t.slice(at + 1)];
}

/** How wide one letter of this word is. */
export const letterWidth = (w: Word) => w.width / Math.max(1, [...w.text].length);

/** Several words as one: what a reader split a number into. */
const joined = (a: Word, b: Word): Word => {
  const y = Math.min(a.y, b.y);
  return {
    text: a.text + b.text,
    x: a.x,
    y,
    width: right(b) - a.x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

/** A part of a word, by its letters. */
const part = (w: Word, from: number, to: number): Word => {
  const each = letterWidth(w);
  return { ...w, text: [...w.text].slice(from, to).join(''), x: w.x + from * each, width: (to - from) * each };
};

/** "2x80.00", "2X", "x80", "Friesx2" and "2@80.00" as the words they are: a number, a times sign, a number. And "190.00190.00" as two amounts. */
function splitTimes(w: Word): Word[] {
  // Not "1.250.00", which is one with a point for its comma. The same one twice is two of them, whatever its points are.
  const two = /^(\d[\d,]*\.\d\d)([1-9][\d,]+\.\d\d)$/.exec(w.text) ?? /^(\d[\d.,]*[.,]\d\d)\1$/.exec(w.text);
  if (two) return [part(w, 0, two[1]!.length), part(w, two[1]!.length, w.text.length)];
  // "4xldli", "Friesx2" and ">x2", with no space, and "lx" for one of them.
  const run = /^(\d{1,2}|[lI|])([x×])(\p{L}{3,}.*)?$/u.exec(w.text) ?? /^(\p{L}{3,}|[^\p{L}\p{N}])([x×])(\d{1,2})$/u.exec(w.text);
  if (run) {
    const at = [...run[1]!].length;
    const lead = part(w, 0, at);
    const first = /^[lI|]$/.test(lead.text) ? [{ ...lead, text: '1' }] : /[\p{L}\p{N}]/u.test(lead.text) ? [lead] : [];
    return [...first, part(w, at, at + 1), ...(run[3] ? [part(w, at + 1, [...w.text].length)] : [])];
  }
  // A star can come back as a plus: "2+85". There's no "2+1" that costs that much.
  const m = /^(\d{1,3}(?:\.\d{1,3})?)?([xX×*@]|\+(?=\d\d))(\d[\d.,]*)?$/.exec(w.text);
  if (!m || (!m[1] && !m[3]) || (m[2] === '+' && !m[1])) return [w];
  const out: Word[] = [];
  let at = 0;
  for (const piece of [m[1], m[2], m[3]]) {
    if (!piece) continue;
    out.push(part(w, at, at + piece.length));
    at += piece.length;
  }
  return out;
}

/** "CGST@2.5%", "GST5%", "CGST2.5", "SGST(2.5%)" and "Total:704.00" as a label and a number, "1.Ghee" as a number and a name, and "10%(160.50)" as two numbers. */
function splitLabel(w: Word): Word[] {
  const two = /^(\d{1,2}[.)])\p{L}{2}|^(\d+(?:\.\d+)?%)\(\d|^(\p{L}{3,})\d+\.\d+:?$/u.exec(w.text);
  if (two) {
    const at = (two[1] ?? two[2] ?? two[3]!).length;
    return [part(w, 0, at), part(w, at, [...w.text].length)];
  }
  const m = /^(\p{L}[\p{L}.&/-]*)([@(]|[:=]+(?=\D{0,3}\d)|(?=\d+(?:\.\d+)?%))(\S*\d\S*)$/u.exec(w.text);
  if (!m) return [w];
  const at = [...m[1]!].length;
  return [part(w, 0, at), part(w, at + (/[:=]/.test(m[2]!) ? m[2]!.length : 0), [...w.text].length)];
}

/** A row's words, with numbers the reader ran together or broke up put right. */
export function mendWords(words: readonly Word[]): Word[] {
  const out: Word[] = [];
  for (const w of words.flatMap(splitLabel).flatMap(splitTimes)) {
    const last = out[out.length - 1];
    // "160 .00", "1, 250.00": no gap to speak of between them, and one number once they're put together.
    const gap = last ? w.x - right(last) : 0;
    if (last && w.text === '%' && gap < 2 * letterWidth(last) && /\d$/.test(last.text)) {
      out[out.length - 1] = joined(last, w);
      continue;
    }
    const letter = last ? Math.min(letterWidth(last), letterWidth(w)) : 0;
    // Large print can come back in pieces: "2037", ".", "00". And a faint one without its point: "590", "00".
    if (last && /^\d{2,}$/.test(last.text) && gap < 2 * letterWidth(last) && /^(?:[.,]|00)$/.test(w.text)) {
      out[out.length - 1] = joined(w.text === '00' ? { ...last, text: `${last.text}.` } : last, w);
      continue;
    }
    const broken =
      last &&
      ((gap < 0.6 * letter && ((/\d[.,]$/.test(last.text) && /^[\dOo]/.test(w.text)) || (/\d$/.test(last.text) && /^[.,][\dOo]{2}/.test(w.text)))) ||
        // Paise can be a letter's width off, and still be nothing else: "170 .00", "170. 00".
        (gap < 1.6 * letter && ((/\d[.,]$/.test(last.text) && /^[\dOo]{2}$/.test(w.text)) || (/\d$/.test(last.text) && (/^[.,][\dOo]{2}$/.test(w.text) || (/^[•·][\dOo]{2}$/.test(w.text) && !/^₹/.test(last.text)))))));
    if (broken && readFigure(last.text + w.text)) out[out.length - 1] = joined(last, w);
    else out.push(w);
  }
  return out;
}

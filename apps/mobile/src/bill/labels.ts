/**
 * What a row of a bill is, by its words: the total, a tax, how it was paid, or
 * nothing in particular, which is what an item is.
 *
 * Bills say these things in their own ways: "Sub Total", "SUBTOTAL:", "Item
 * Total", "Gross Amt". And a reader gets a letter wrong here and there: "T0TAL",
 * "Tota1". So the words are taken down to plain letters first, and matched as
 * whole words, so that a cashew isn't cash and Vat 69 isn't VAT.
 */

/** What a row says it is. */
export type Kind =
  | 'subtotal'
  | 'total'
  | 'gst'
  | 'vat'
  | 'cess'
  /** Taxes in one line, or what they come to. */
  | 'tax'
  | 'service'
  | 'discount'
  /** Packing, delivery, and the like. */
  | 'charge'
  | 'tip'
  | 'round'
  /** What was paid. That's what it came to, on an app's order. On paper it can be the note they handed over. */
  | 'paid'
  /** How it was paid, the change, what was saved, how many items. */
  | 'aside'
  /** About the bill, not on it: its number, the table, the date, who served. */
  | 'about';

/** Looked at in order: the first that fits is what it is. */
const KINDS: ReadonlyArray<readonly [Kind, RegExp]> = [
  ['about', /\bgst ?(in|no|num|number|regn?|registration)\b|\bfssa?i\b|\bcin\b|\b(tax|retail|cash|sales?) (invoice|bill|memo)\b|\bbill of supply\b|\b(vat|pan|tin|lic|licen[cs]e|regn?|sac|state) (no|num|number|code|tin)\b|^(hsn|sac|uom)\b/],
  ['about', /\b(bill|invoice|inv|order|ord|kot|token|table|tbl|ref|receipt|rcpt|check|chk|room|ticket|txn|transaction|counter|terminal|pos|user|customer|cust|guest|staff|session|payment|price) ?(no|nos|num|number|id|date|time|dt|type|name|by|code|ref|details?|summary|break ?up)\b|\brm no\b/],
  ['about', /\b(tax|gst|hsn|vat) (summary|details?|analysis|break ?(up|down))\b|^(px|kots?|chk|check|tbl|tb|ord|inv|op|wt|wtr|srv|crew|reg|steward|waiter|captain|cashier)$|\b(levy|charge|collect) no\b|\bno service\b/],
  // On an app's order, how it was paid is at the start of the same row.
  ['total', /^paid (via|by|using|with|online) .*\b(total|amount)$|\bto be paid\b/],
  ['paid', /^(total |amount |amt |you |net )*paid( amount| amt| total)?$/],
  ['total', /\b(bill|net|grand|total|amount|amt)\b.*\brounded$|\brounded (total|amount|amt|value)\b|^(total |net |bill |tot )?(amount|amt|total|value) (incl\w*|with) /],
  ['aside', /\badvance\b/],
  ['discount', /\bdisc(ount|ounts|t|nt|oun)?\b|\bdis\b|^less\b(?! (spicy|spice|oil|oily|salt|sugar|ice|sweet|masala|ghee|butter))|\bcoupons?\b|\bpromo\w*\b|\boffers?\b|\bvouchers?\b|\bredeem\w*\b/],
  ['aside', /\b(gst|vat) sales?\b/],
  ['gst', /^(add |plus |output |central |state )*(c|s|i|u|ut|o)?gst\b(?!.*\brounded\b| (and |other |restaurant )+charges)/],
  ['service', /\bser(v|vice|vices)?\b.*\b(charges?|chgs?|chrgs?|crg|chr|cha|contribution)\b|\bsvc\b|\bvsc\b|^srv ?c\w*$|^s ?c$|^s ?(charges?|chgs?|chrgs?)$|^ser(v(ice)?)?$|\bstaff (contribution|fund|welfare|benefit)\b|\bvoluntary (contribution|charge)\b/],
  ['tip', /^tips?$|^tip (for|to)\b|\bdelivery (partner )?tip\b|\bgratuity\b/],
  ['charge', /\b(pack(ing|aging)?|delivery|container|bag|parcel|platform|handling|convenience|surge|rain|cover|corkage|restaurant|other|extra|misc\w*|additional|addl|shipping|valet|gas|fuel|lpg) (charges?|chgs?|chrgs?|chg|fees?|amt|amount|cost)\b|\b(charges?|chgs?|chrgs?|fees?|surcharge)$|^(restaurant |order )?(packing|packaging|delivery|parcel|container)$|\bdonat(e|ion)\b|\bcost recovery\b|^other add$|^s tax$/],
  ['round', /\b(round|rnd|rounded|rounding|r) ?(off|of|ed|ing|0ff|adj\w*|amount|value)?$|\bround ?off\b/],
  ['tax', /^(total |add |all )?(tax(es)?|(c|s|i)?gst)( amount| amt| total)?$|^taxes\b|\bservice tax\b/],
  ['aside', /\bsaved?\b|\bsavings?\b|\b(total|net|t) (qty|quantity|itm|items?|nos?|pcs|count|units|pieces|covers|pax|guests?)\b|\b(no|nos|number|count) of\b|^((items?|qty|quantity|nos) ?)+$/],
  // What a petrol pump says of a litre.
  ['aside', /^(rate|volume|vol|density|nozzle|preset)( (inr|rs|per|lit(re|er)s?|ltrs?|lt|l|kgs?|m|type|value|no))*$/],
  ['aside', /^tender$|\btendered\b|\b(cash|amount|amt) tender\b|\breceived\b|\breturned\b|\bchange\b|\brefund\b|\bbal(ance)?\b(?! (due|payable))|\b(cash|cashless|card|upi|paytm|gpay|google ?pay|phone ?pe|visa|master ?card|rupay|amex|wallet|bharat ?pe)\b|\bpaid\b(?! ?by you)|\bpayment\b(?! due)|\bpay ?mode\b|\bpoints? (earned|balance)\b|\b(reward|loyalty) points?\b|\brupees\b|\bin words\b|\bonly$/],
  ['subtotal', /\bsub ?-?t[ao]?t(al|l|a)?\b|^sub$|\b(food|foods|liquor|bar|beverages?|drinks?|kitchen|snacks|tobacco|mrp|items?|basic|dish|menu|cart) (total|amount|amt|value)\b|^gross$|\bgross (total|amount|amt|value|bill|sales?)\b|\btaxable\b|\btotal (before|excl\w*|without)\b|\bbefore tax\b|\bbase (amount|price|value)\b|^(total )?mrp$/],
  ['total', /\bgrand (total|ttl|tot|amount|amt|t)\b|^grand$|\bpayable\b|\bto (be )?(pay|paid)\b|\bdue$|^nett?\b|\bnett? (total|amount|amt|payable|pay|bill|value)\b|\b(bill|invoice|inv|final|order|check) (total|amount|amt|value)\b|\btotals?\b|\btot\b|\bttl\b|^(amount|amt)$/],
  ['gst', /\b(c|s|i|u|ut)?gst\b/],
  ['vat', /^(add |plus |output |liquor |bar |state )*vat\b/],
  ['cess', /\bcess\b/],
  ['about', /\b(bill|table|token|kot|room|order|invoice)$|\b(waiter|steward|captain(?! morgan)|server|cashier|biller|served by|covers?|pax|persons?|guests?|phone|ph|tel|mob|mobile|contact|e ?mail|address|date|time|dine ?in|take ?away|pick ?up|thanks?|visit again|welcome|feedback|follow us|www|https?|com|place of supply|powered by|terms|conditions)\b/],
];

/** What a reader puts for a letter, inside a word. */
const LETTERS: Record<string, string> = { '0': 'o', '1': 'l', '5': 's', '8': 'b', '6': 'g', $: 's', '|': 'l', '!': 'l' };

/** Words as plain lower-case letters with single spaces: "C.G.S.T" is "cgst", "SUB-T0TAL :" is "sub total", "Captain’s" is "captains". */
export function plain(words: readonly string[]): string {
  return words
    .map((w) => {
      const low = w
        .toLowerCase()
        // "Captain’s", and "Päyable". An accent at the end is a mark on the paper: "Offồ".
        .replace(/(\p{L})['’`](?=\p{L})/gu, '$1')
        .replace(/([a-z])([^\x00-\x7F])(?=[a-z])/g, (_, before: string, letter: string) => before + letter.normalize('NFD')[0]!);
      return (low.match(/\p{L}/gu)?.length ?? 0) >= 2 ? low.replace(/[015868$|!]/g, (c) => LETTERS[c]!) : low;
    })
    .join(' ')
    .replace(/[^a-z]+/g, ' ')
    .trim()
    // Letters with stops between them are one word.
    .replace(/\b(?:[a-z] )+[a-z]\b/g, (run) => run.replace(/ /g, ''));
}

/** Words that say what a row is, and are long enough to be known by with one letter wrong: "lotal", "Loupon". */
const KNOWN = ['total', 'subtotal', 'amount', 'coupon', 'discount', 'service', 'payable', 'delivery', 'packing', 'packaging', 'balance'];

/** Whether two words differ by one letter: another in its place, one too many, or one too few. */
export function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let from = 0;
  while (from < a.length && a[from] === b[from]) from++;
  const [x, y] = [a.slice(from), b.slice(from)];
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y;
}

/** With the one wrong letter put right. */
const mended = (text: string) =>
  text
    .replace(/^(.?ound ?(o\S{1,2}|ff)|r[a-z]{2,4} of[a-z]?)$/, 'round off')
    .replace(/^([csiu])[ceo]s[tr]\b/, '$1gst')
    .replace(/^ne[a-z] (?=am|pay|bill|total)/, 'net ')
    .replace(/^ub$/, 'sub')
    .replace(/[a-z]{5,}/g, (word) => KNOWN.find((known) => nearly(word, known)) ?? word);

/** What a row with these words is, or null when they don't say. */
export function kindOf(words: readonly string[]): Kind | null {
  // "Amount Due : Rs."
  const text = plain(words).replace(/( (rs|inr))+$/, '');
  const says = (t: string) => KINDS.find(([, test]) => test.test(t))?.[0] ?? null;
  return text ? (says(text) ?? says(mended(text))) : null;
}

export type Column = 'number' | 'name' | 'quantity' | 'rate' | 'amount' | 'code' | 'tax' | 'batch';

const COLUMNS: ReadonlyArray<readonly [Column, RegExp]> = [
  ['number', /^(sr|sl|sn|no|sno|srno|slno)$/],
  ['name', /^(items?|itemname|particulars?|descriptions?|desc|products?|dish|dishes|menu|name|details)$/],
  ['quantity', /^(qty|qnty|qtty|quantity|quan|qt|oty|aty|gty|nos|units?)$/],
  ['rate', /^(rate|price|unitprice|mrp|each|cost)$/],
  ['amount', /^(amount|amt|value|total|amnt|netamt|amoun)$/],
  ['code', /^(hsn|sac|code)$/],
  ['tax', /^(gst|tax|cgst|sgst|igst|disc|discount)$/],
  ['batch', /^(batch|exp|expiry|mfg|mfd)$/],
];

/** Which column a word is the heading of, if it's one a bill's columns have: "Amt(Rs)" is the amount's. */
export function columnOf(word: string): Column | null {
  const text = plain([word]);
  // "Sl", as it comes back, and "S.No."
  if (/^s[1il|]\.?$/i.test(word) || /^s ?n(o|r)?$/.test(text)) return 'number';
  return COLUMNS.find(([, says]) => says.test(text.split(' ')[0]!))?.[0] ?? null;
}

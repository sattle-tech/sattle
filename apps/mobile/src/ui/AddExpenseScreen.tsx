/**
 * Add an expense, or change one.
 *
 * The amount comes first and largest, since it is what everyone checks, then
 * what it was for. Under them, one card says who paid and how it is split:
 * the ways to split, and everyone in the group with what they'd owe, worked
 * out as it is typed, including where the remainder lands. Splitwise hides
 * this and people distrust it; showing it costs one call to resolveParts and
 * removes the doubt entirely.
 *
 * It's all on the one page, already filled in the way most expenses go: paid
 * by whoever adds it, split equally between everyone. So the usual one is an
 * amount, a name and Save, and changing the split is a tap on what's there:
 * a person to leave them out or put them back, or another way to split.
 *
 *   Equal     everyone in it pays the same.
 *   Amount    each person's amount is typed, and it won't save until they
 *             add up to the total. Saved as exact amounts.
 *   Parts     someone who had twice as much has 2 parts. Saved as shares.
 *   Percent   each person's percent, reaching 100. Saved as the exact
 *             amounts they come to: the server keeps amounts, not percents.
 *
 * Split by item (ItemSplit), beside them, is for a bill with lines on it:
 * each line's price, and who had it. It comes to exact amounts too, and saves.
 * A bill scanned on the group's screen opens the form there, with its lines
 * filled in, and going back from it is to this page, to say who paid.
 *
 * Given an `expense`, the same form edits it and can delete it. An expense
 * is its payer's to change, and whoever added it (canChangeExpense), so for
 * anyone else the form is shown but can't be used, without the ways to split,
 * and it says whose it is. An expense keeps only what each person owes, not
 * the shares behind it, so editing one split unevenly opens it as amounts.
 *
 * Amounts are typed in the group's currency: rupees with paise after the
 * point, dollars with cents, rials with baisa, or whole sats in a group kept
 * in bitcoin.
 *
 * The total can be typed in another currency they use, when it was paid in
 * that: the sign beside it is a button then, and picks which. What it comes to
 * in the group's is under it, with the rate, and the expense keeps both
 * (ForeignAmount). What each person owes stays in the group's currency, and so
 * do a bill's lines: Split by item is only offered in it.
 *
 * Save is in the top bar, which stays put, and what it refuses is said right
 * under it: the page scrolls in a big group, and the end of it can be out of
 * sight.
 *
 * The first time a device adds an expense, a tour points at each thing in
 * the split in turn (Coachmarks, tips.ts), scrolling to any that is off the
 * screen. Its key step asks for a tap on a person and says what the tap did.
 * The i beside the split plays it again. It never shows by itself on an
 * expense being changed, nor at all where the form can't be used.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  amountAsTyped,
  dateFormat,
  canChangeExpense,
  convertForeign,
  currencySign,
  currencyWord,
  foreignCurrenciesFor,
  whoCanChangeExpense,
  formatAmount,
  formatConversion,
  isBitcoin,
  isHeldBy,
  parseAmount,
  resolveParts,
  type Expense,
  type ExpenseInput,
  type ForeignAmount,
  type Member,
  type ResolvedPart,
} from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { addTo, blank, fromBills, replaceWith, written, type Itemised } from '../bill/itemised';
import { placeOf, scansBills, type ScanAsk, type ScanEnd } from '../bill/useBillScan';
import { useAppData, useGroupSnapshot } from '../data/useAppData';
import { useCurrencyPrefs } from '../prefs/useCurrencyPrefs';
import { useClient } from '../react/SattleProvider';
import { useBack } from './backNavigation';
import { Coachmarks, type Coachmark } from './Coachmarks';
import { currencyName } from './CurrencyPicker';
import { ItemSplit, type ItemisedSoFar, type ItemisedSplit } from './ItemSplit';
import {
  Avatar,
  ConfirmButton,
  Dialog,
  ErrorState,
  Glyph,
  KeyboardBar,
  Pill,
  Segmented,
  keepSelectedOnWeb,
  useFieldInView,
} from './primitives';
import { makeStyles, radius, shadow, space, type, useColors } from './theme';
import { markTipSeen, useTipSeen } from './tips';
import { useUnsaved } from './unsaved';

/** What a new expense starts from, when it isn't from nothing. */
export interface ExpenseStart {
  /**
   * An expense added here that the server refused (AppData's unsaved ones),
   * to start the form from. Saving adds it afresh, in that one's place.
   */
  draft?: { expense: Expense; changeId: string };
  /** What a bill scanned on the group's screen came to: its lines, only its total, or that they'll be typed in. */
  scanned?: ScanEnd;
  /** A bill to be scanned onto this one, or one shared with the app to be read, once the form is already open. */
  scan?: ScanAsk;
}

export interface AddExpenseScreenProps extends ExpenseStart {
  groupId: string;
  /** Said at the top, so it's plain which group this goes in. */
  groupName?: string;
  members: Member[];
  currency?: string;
  /** Change this expense instead of adding one. */
  expense?: Expense;
  /**
   * Who is signed in. Adding, they are who paid unless they say otherwise:
   * whoever puts a spend in is almost always the one who paid it. Changing an
   * expense, it tells whether the expense is theirs to change.
   */
  userId?: string;
  onBack: () => void;
  /** The expense was added, changed or deleted. */
  onAdded: () => void;
}

/** How the form splits, which is one more than the server keeps: percent is saved as amounts. */
type Way = 'equal' | 'exact' | 'shares' | 'percent';

/** `label` is short enough for four side by side on a 320-point phone; `title` says it on the card. */
const WAYS: ReadonlyArray<{ value: Way; label: string; title: string; hint: string }> = [
  { value: 'equal', label: 'Equal', title: 'equally', hint: 'Everyone pays the same.' },
  { value: 'exact', label: 'Amount', title: 'by amount', hint: 'Type what each person owes.' },
  { value: 'shares', label: 'Parts', title: 'by parts', hint: 'Someone had twice as much? Give them 2 parts.' },
  { value: 'percent', label: 'Percent', title: 'by percent', hint: 'Type each person’s percent.' },
];

/** The rate for a total paid in another currency: `from` is which, so one asked for another isn't used. */
type Rate = { from: string; rate: number } | 'asking' | 'failed';

export function AddExpenseScreen({
  groupId,
  groupName,
  members: given,
  currency = 'INR',
  expense,
  draft,
  scanned,
  scan,
  userId,
  onBack,
  onAdded,
}: AddExpenseScreenProps) {
  useScreenView(expense ? 'Edit expense' : 'Add expense', { groupId });
  const color = useColors();
  const s = useStyles();
  const insets = useSafeAreaInsets();
  // Too narrow for a name, a field and an amount side by side: the amount goes under the name.
  const narrow = useWindowDimensions().width < 380;
  const appData = useAppData();
  const client = useClient();
  const { uses } = useCurrencyPrefs();
  // The group's people as they are now, not as they were when the form opened: someone taken out
  // on another phone meanwhile drops out of the split, rather than have the server refuse it.
  const members = useGroupSnapshot(groupId)?.members ?? given;
  const sats = isBitcoin(currency);
  // Sats are whole, so their keyboard has no point on it.
  const keyboard = sats ? 'number-pad' : 'decimal-pad';
  const fmt = (minor: number) => formatAmount(minor, currency);
  // Its own header, so it says itself what Android's back button and the browser's do.
  useBack(onBack);

  // What the form starts from: the expense being changed, or one that didn't save being tried again.
  const seed = expense ?? draft?.expense;
  // Where a bill is from is what it was for, until someone says better.
  const [description, setDescription] = useState(seed?.description ?? (scanned ? placeOf(scanned) : ''));
  /** What the total is typed in: the group's currency, or the one it was paid in. */
  const [paidIn, setPaidIn] = useState(seed?.original?.currency ?? currency);
  const foreign = paidIn !== currency;
  // Reopened, an expense keeps the rate it was added at.
  const [rate, setRate] = useState<Rate>(seed?.original ? { from: seed.original.currency, rate: seed.original.rate } : 'asking');
  const [picking, setPicking] = useState(false);
  const [amountText, setAmountText] = useState(
    seed?.original
      ? amountAsTyped(seed.original.amount, seed.original.currency)
      : seed ? amountAsTyped(seed.amount, currency) : scanned?.kind === 'total' ? amountAsTyped(scanned.total, currency) : ''
  );
  const me = userId ? members.find((m) => isHeldBy(m, userId)) : undefined;
  const [paidBy, setPaidBy] = useState(seed?.paidByMemberId ?? me?.id ?? members[0]?.id ?? '');
  // An uneven split comes back as the amounts it resolved to, which saving keeps.
  const [way, setWay] = useState<Way>(seed && seed.splitMode !== 'equal' ? 'exact' : 'equal');
  // Someone the draft names who isn't in the group any more is left out of it.
  const [included, setIncluded] = useState<string[]>(
    seed
      ? seed.parts.map((p) => p.memberId).filter((id) => !draft || members.some((m) => m.id === id))
      : members.map((m) => m.id)
  );
  /** What's typed for each person, for each way of splitting, so going back to one keeps it. */
  const [typed, setTyped] = useState<Record<'exact' | 'shares' | 'percent', Record<string, string>>>(() => ({
    exact:
      seed && seed.splitMode !== 'equal'
        ? Object.fromEntries(seed.parts.map((p) => [p.memberId, amountAsTyped(p.amount, currency)]))
        : {},
    shares: {},
    percent: {},
  }));
  const [byItem, setByItem] = useState(scanned !== undefined && scanned.kind !== 'total');
  // Held here, not in ItemSplit, so the bill's lines are still there after going back to the form.
  const [bill, setBill] = useState<Itemised>(() => (scanned?.kind === 'bill' ? fromBills(scanned.bills) : blank()));
  /**
   * What the form has from a bill, and not from anyone's typing: its amount, the split it came to, and where
   * it was. While they're still what's here, they're the bill's to change, and what's typed over them stays.
   */
  const fromIt = useRef<{ amount: string | null; slip: string | null; split: string | null; shares: Record<string, string> | null; name: string | null }>({
    // The total alone is one they chose, so what's typed on Split by item leaves it. A scan that reads more doesn't.
    amount: null,
    slip: scanned?.kind === 'total' ? amountText : null,
    split: null,
    shares: null,
    name: !seed && description ? description : null,
  });
  /** What it was for hadn't been said when Split by item was opened, so it's asked for there. */
  const [namedThere, setNamedThere] = useState(byItem);
  /** How many bills have been scanned: each starts Split by item from the top. */
  const [scans, setScans] = useState(0);

  const payer = expense && members.find((m) => m.id === expense.paidByMemberId);
  const adder = expense && members.find((m) => m.id === expense.addedByMemberId);
  // Someone else's to change: the server would refuse, so don't offer.
  const locked = Boolean(expense && userId && !canChangeExpense(payer, userId, adder));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amountField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const nameField = useRef<React.ComponentRef<typeof TextInput>>(null);

  // What's typed or read here since it opened, that leaving would lose.
  const holds = JSON.stringify([description, amountText, paidIn, paidBy, way, included, typed]);
  const [opened] = useState(holds);
  useUnsaved(!busy && (holds !== opened || written(bill) > 0));

  // The tour (see the top). A device that hasn't yet said whether it has seen it is waited for.
  const adding = !expense;
  const tourSeen = useTipSeen('splitTour');
  /** The tour's step while it's up, and how long it gives the form to be drawn first. */
  const [tour, setTour] = useState<{ at: number; wait: number } | null>(() =>
    adding && tourSeen === false ? { at: 0, wait: 150 } : null
  );
  /** Whether it's on the screen yet, rather than still waiting for the form to be drawn. */
  const tourShown = useRef(false);
  /** What a tap in the tour's hole just did, said back on its card. */
  const [ack, setAck] = useState<string | null>(null);
  const { view: scroller, scrolled, keep: keepFieldInView, onScroll } = useFieldInView();
  const paidByBlock = useRef<React.ComponentRef<typeof View>>(null);
  const outRow = useRef<React.ComponentRef<typeof View>>(null);
  const waysBlock = useRef<React.ComponentRef<typeof View>>(null);
  const byItemButton = useRef<React.ComponentRef<typeof View>>(null);
  /** Who the tour leaves out, if asked: the first person who isn't the one adding it. */
  const outMember = members.find((m) => m.id !== me?.id) ?? members[0];
  // The amount is ready to type as the form opens, unless the tour is up: the keyboard would cover
  // what it points at.
  const [focusAtOnce] = useState(() => adding && tourSeen === true);
  const askedFirst = useRef(tourSeen !== undefined);
  useEffect(() => {
    if (askedFirst.current || tourSeen === undefined) return;
    askedFirst.current = true;
    if (!adding) return;
    if (tourSeen) amountField.current?.focus();
    else setTour({ at: 0, wait: 150 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourSeen]);

  const playTour = () => {
    // Down before anything is measured: what it points at may be under it.
    Keyboard.dismiss();
    tourShown.current = false;
    setAck(null);
    setTour({ at: 0, wait: 0 });
  };
  /** Only one that showed is ended, so it's been seen. `closed` is by going on to Split by item from it. */
  const endTour = (how: 'done' | 'skipped' | 'closed') => {
    markTipSeen('splitTour');
    analytics.action('split guide', { outcome: how, step: tour?.at ?? 0 });
    setTour(null);
    setAck(null);
    // On to the first thing to fill in, as if the form had just opened.
    if (how !== 'closed' && adding && !amountText) {
      scroller.current?.scrollTo({ y: 0, animated: true });
      amountField.current?.focus();
    }
  };

  /** Only what they use, and what this was paid in already: with nothing to pick, the sign is only a sign. */
  const payable = [currency, ...foreignCurrenciesFor(currency).filter((c) => uses.includes(c) || c === paidIn)];
  const paidInNow = useRef(paidIn);
  const askRate = (from: string) => {
    setRate('asking');
    client.getConversionRate(from, currency).then(
      // Another may have been picked since: its own answer is the one to keep.
      (r) => setRate((was) => (was === 'asking' && paidInNow.current === from ? { from, rate: r.rate } : was)),
      () => setRate((was) => (was === 'asking' && paidInNow.current === from ? 'failed' : was))
    );
  };
  const payIn = (next: string) => {
    setPicking(false);
    setError(null);
    if (next === paidIn) return;
    paidInNow.current = next;
    setPaidIn(next);
    if (next !== currency) askRate(next);
    // Once the picker has gone: focused while it's still closing, the field loses the keyboard again.
    setTimeout(() => amountField.current?.focus(), 300);
  };

  /** The total as typed, in what it was paid in. */
  const typedMinor = useMemo(() => parseAmount(amountText, paidIn), [amountText, paidIn]);
  const original: ForeignAmount | undefined =
    foreign && typeof rate === 'object' && rate.from === paidIn && typedMinor > 0
      ? { currency: paidIn, amount: typedMinor, rate: rate.rate }
      : undefined;
  /** The total in the group's currency: what is split, and owed. */
  const amountMinor = !foreign ? typedMinor : original ? convertForeign(original) : 0;
  // Members in group order, so the remainder lands the same way every time.
  const inSplit = members.filter((m) => included.includes(m.id));

  /** The percents shared out evenly between whoever's in, with the odd one to the first. */
  const evenPercent = (id: string): string => {
    const n = Math.max(inSplit.length, 1);
    const even = Math.floor(100 / n);
    return String(inSplit[0]?.id === id ? 100 - even * (n - 1) : even);
  };
  // Until a percent is typed they follow who's in, so the even split stays even. After, what's on
  // screen stays put: someone let in starts at 0, and nobody else's number moves under the user.
  const percentTyped = Object.keys(typed.percent).length > 0;

  /** Before anything is typed: one part each, and the percents shared out evenly. */
  const raw = (w: 'exact' | 'shares' | 'percent', id: string): string => {
    const t = typed[w][id];
    if (t !== undefined) return t;
    if (w === 'shares') return '1';
    if (w === 'percent') return percentTyped ? '0' : evenPercent(id);
    return '';
  };
  const num = (text: string) => {
    const v = Number(text.replace(/,/g, ''));
    return Number.isFinite(v) && v > 0 ? v : 0;
  };

  /** Each person's amount, and what's wrong with the split if anything: `quiet` when it's only that nothing's typed yet. */
  const split = useMemo((): { parts: ResolvedPart[] | null; note: string; bad: boolean; quiet?: boolean } => {
    if (inSplit.length === 0) return { parts: null, note: 'Pick at least one person.', bad: true };
    if (amountMinor <= 0) return { parts: null, note: 'Type the amount first.', bad: true, quiet: true };
    const base = { groupId, description, amount: amountMinor, paidByMemberId: paidBy };
    if (way === 'exact') {
      const parts = inSplit.map((m) => ({ memberId: m.id, amount: parseAmount(raw('exact', m.id), currency) }));
      const left = amountMinor - parts.reduce((sum, p) => sum + p.amount, 0);
      if (left > 0) return { parts, note: `${fmt(left)} still to share out.`, bad: true };
      if (left < 0) return { parts, note: `${fmt(-left)} more than the total.`, bad: true };
      return { parts, note: '', bad: false };
    }
    if (way === 'percent') {
      const pct = Math.round(inSplit.reduce((sum, m) => sum + num(raw('percent', m.id)), 0) * 100) / 100;
      if (pct !== 100) return { parts: null, note: `${pct}% of 100% so far.`, bad: true };
    }
    if (way === 'shares' && inSplit.some((m) => num(raw('shares', m.id)) === 0)) {
      return { parts: null, note: 'Give everyone in the split at least 1 part, or leave them out.', bad: true };
    }
    try {
      const parts = resolveParts(
        {
          ...base,
          splitMode: way === 'equal' ? 'equal' : 'shares',
          parts: inSplit.map((m) =>
            way === 'equal' ? { memberId: m.id } : { memberId: m.id, weight: num(raw(way, m.id)) }
          ),
        },
        currency
      );
      return { parts, note: '', bad: false };
    } catch (e) {
      return { parts: null, note: e instanceof Error ? e.message : 'That split doesn’t work.', bad: true };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inSplit.map((m) => m.id).join(), amountMinor, way, typed, paidBy, groupId, description, currency]);

  // What Save refused is up beside it, not down by what's wrong, so changing anything takes it away.
  const toggle = (id: string) => {
    setError(null);
    setIncluded((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    // Said here since it was said on Split by item, so this is who was there.
    setBill((b) => (b.there ? { ...b, there: null } : b));
  };

  const typeFor = (w: 'exact' | 'shares' | 'percent', id: string, value: string) => {
    setError(null);
    setTyped((prev) => {
      // The first percent typed fixes everyone else's where they're showing.
      const start =
        w === 'percent' && Object.keys(prev.percent).length === 0
          ? Object.fromEntries(inSplit.map((m) => [m.id, evenPercent(m.id)]))
          : prev[w];
      return { ...prev, [w]: { ...start, [id]: value } };
    });
  };

  /** What goes to the server: equal and parts as they are, amounts and percents as the amounts they resolved to. */
  const toInput = (): ExpenseInput => {
    const base = { groupId, description: description.trim(), amount: amountMinor, paidByMemberId: paidBy, ...(original ? { original } : {}) };
    if (way === 'equal') return { ...base, splitMode: 'equal', parts: inSplit.map((m) => ({ memberId: m.id })) };
    if (way === 'shares') {
      return { ...base, splitMode: 'shares', parts: inSplit.map((m) => ({ memberId: m.id, weight: num(raw('shares', m.id)) })) };
    }
    return { ...base, splitMode: 'exact', parts: (split.parts ?? []).map((p) => ({ memberId: p.memberId, amount: p.amount })) };
  };

  // Saved once: a second tap before the screen has gone would add it twice.
  const saved = useRef(false);

  /**
   * Saving doesn't wait for the server, as on Splitwise: the expense is on the
   * group at once, and AppData sends it behind, with an idempotency key kept
   * for every retry. The group shows it as saving until the server has it,
   * and as not saved, with Try again, if it can't get there.
   */
  const save = (input: ExpenseInput) => {
    if (saved.current) return;
    saved.current = true;
    setBusy(true);
    setError(null);
    if (expense) appData.editExpense(expense.id, input);
    else appData.addExpense(input);
    // The one that didn't save goes: this is it, as it was meant.
    if (draft) appData.discard(draft.changeId);
    onAdded();
  };

  const submit = () => {
    if (!description.trim()) return setError('Give it a name.');
    if (foreign && typedMinor > 0 && !original) return setError(`There’s no rate for ${currencyWord(paidIn)} yet.`);
    if (amountMinor <= 0) return setError('Enter an amount.');
    if (split.bad) return setError(split.note);
    void save(toInput());
  };

  const remove = async () => {
    if (saved.current) return;
    saved.current = true;
    appData.deleteExpense(groupId, expense!.id);
    onAdded();
  };

  const wayLabel = WAYS.find((w) => w.value === way)!;
  const splitTitle =
    inSplit.length === 0
      ? 'Nobody in the split yet'
      : way === 'equal'
        ? `Split equally between ${inSplit.length}`
        : `Split ${wayLabel.title} between ${inSplit.length}`;
  // Split equally, what each comes to says it better than the hint does.
  const waySays =
    way === 'equal' && inSplit.length > 0 && amountMinor > 0
      ? `${amountMinor % inSplit.length ? 'about ' : ''}${fmt(Math.floor(amountMinor / inSplit.length))} each`
      : wayLabel.hint;

  const openByItem = () => {
    setError(null);
    setNamedThere(!description.trim());
    // A bill's lines are in the group's currency, and so is what they come to.
    if (foreign) {
      payIn(currency);
      setAmountText(amountMinor > 0 ? amountAsTyped(amountMinor, currency) : '');
    }
    // The form is drawn afresh on the way back, from the top.
    scrolled.current = 0;
    setByItem(true);
  };
  // Split by item is where a bill goes, and where it's read.
  useEffect(() => {
    if (scan && !byItem) openByItem();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan]);
  /** The form takes on what the bill came to, so going back to it shows the same split. */
  const takeSplit = ({ amount, parts, there }: ItemisedSplit) => {
    // Someone who was there and had nothing isn't in the split, and is still there on the bill.
    setBill((b) => ({ ...b, there }));
    const what = JSON.stringify([amount, parts]);
    // Only looked at: what's been changed here since stays.
    if (what === fromIt.current.split) return;
    const total = amountAsTyped(amount, currency);
    const shares = Object.fromEntries(parts.map((p) => [p.memberId, amountAsTyped(p.amount, currency)]));
    fromIt.current = { ...fromIt.current, amount: total, split: what, shares };
    setAmountText(total);
    setWay('exact');
    setIncluded(parts.map((p) => p.memberId));
    setTyped((prev) => ({ ...prev, exact: shares }));
  };
  /**
   * Left before everything on it has someone, there's still what it comes to, to split some other way. An amount
   * that was typed stays, unless they `chose` this one.
   */
  const takeTotal = (total: number, there: string[] | null, chose = false) => {
    const { amount, shares } = fromIt.current;
    if (!chose && amountText.trim() && amountText !== amount) return;
    const now = amountAsTyped(total, currency);
    // What each person had of it, when it was whole, isn't what they had of this.
    if (shares && typed.exact === shares) {
      setTyped((prev) => ({ ...prev, exact: {} }));
      if (way === 'exact') setWay('equal');
      if (there) setIncluded(there);
    }
    fromIt.current = { ...fromIt.current, amount: chose ? null : now, slip: chose ? now : null, split: null, shares: null };
    setAmountText(now);
  };
  const leaveItems = ({ split: whole, total, there }: ItemisedSoFar) => {
    if (whole) {
      takeSplit(whole);
      // The tour is of an even split, which this isn't. It waits for the next one.
      if (!tourShown.current) setTour(null);
    }
    else {
      if (there) setIncluded(there);
      if (total !== null) takeTotal(total, there);
    }
    setByItem(false);
  };

  /** A bill scanned from Split by item. Typing the items in, they're where that's done already. */
  const takeScan = (end: ScanEnd) => {
    if (end.kind === 'type') return;
    const again = end.kind === 'bill' && end.how === 'add';
    // A name that came off the last one goes with it.
    if (!description.trim() || (!again && description === fromIt.current.name)) {
      const place = placeOf(end);
      setDescription(place);
      if (!place && description) setNamedThere(true);
      fromIt.current = { ...fromIt.current, name: place || null };
    }
    if (end.kind === 'total') {
      takeTotal(end.total, null, true);
      setByItem(false);
      return;
    }
    // Where all that could be read before was the total, this is that bill read better.
    if (!again && amountText && amountText === fromIt.current.slip) fromIt.current = { ...fromIt.current, amount: amountText, slip: null };
    const read = fromBills(end.bills);
    setBill((b) => (again ? addTo(b, read) : replaceWith(b, read)));
    setScans((n) => n + 1);
  };

  /** The tour, in the order a first split goes: who paid, who's in, how, and by item. */
  const tourSteps: Coachmark[] = [
    {
      key: 'paid',
      target: paidByBlock,
      title: 'Who paid?',
      body: adding ? 'It’s you unless you tap someone else.' : 'Tap whoever paid it.',
      pad: 8,
    },
    {
      key: 'out',
      target: outRow,
      title: 'Not in this one?',
      body: `${adding ? 'It’s split equally between everyone to start with. ' : ''}Tap a person to leave them out, and they’ll owe nothing. Tap again to put them back.`,
      ack,
      pad: 4,
      radius: 12,
    },
    {
      key: 'ways',
      target: waysBlock,
      title: 'Not an even split?',
      lines: [
        { lead: 'Amount', text: 'Type what each person owes.' },
        { lead: 'Parts', text: 'Had twice as much? Give them 2.' },
        { lead: 'Percent', text: 'Each person’s share of 100%.' },
      ],
      radius: 16,
    },
    ...(foreign
      ? []
      : [
          {
            key: 'items',
            target: byItemButton,
            title: 'An itemised bill?',
            body: `Split by item: ${scansBills(currency) ? 'scan the bill or add each line, then tick who had it.' : 'add each line and tick who had it.'}`,
            radius: 999,
          },
        ]),
  ];
  const onOutStep = tour !== null && tourSteps[tour.at]?.key === 'out';

  if (byItem) {
    const paid = members.find((m) => m.id === paidBy);
    return (
      <ItemSplit
        key={scans}
        bill={bill}
        setBill={setBill}
        name={description}
        onName={namedThere ? setDescription : undefined}
        members={members}
        ticked={included}
        meId={me?.id}
        paidBy={!paid || paid.id === me?.id ? 'you' : paid.displayName}
        currency={currency}
        busy={busy}
        started={Boolean(description.trim() || amountText.trim())}
        scan={scan}
        onScanned={takeScan}
        onBack={leaveItems}
        onSave={(whole) => {
          takeSplit(whole);
          void save({
            groupId,
            description: description.trim(),
            amount: whole.amount,
            paidByMemberId: paidBy,
            splitMode: 'exact',
            parts: whole.parts.map((p) => ({ memberId: p.memberId, amount: p.amount })),
          });
        }}
      />
    );
  }

  /** The total's sign: a button to say what it was paid in, for someone who uses more than one currency. */
  const sign = (text: string) =>
    payable.length > 1 && !locked ? (
      <Pressable
        onPress={() => {
          analytics.tap('Paid in', { control: 'button' });
          setPicking(true);
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Paid in ${currencyWord(paidIn)}. Change`}
        style={({ pressed }) => [s.signButton, pressed && { opacity: 0.6 }]}
      >
        <Text style={s.amountSymbol}>{text}</Text>
        <Glyph name="chevronDown" ink={color.inkMuted} size={16} />
      </Pressable>
    ) : (
      <Text style={s.amountSymbol}>{text}</Text>
    );

  // Android has no modal views: while the tour is up, the form is out of a screen reader's reach.
  const underTour = tour && Platform.OS === 'android' ? 'no-hide-descendants' : 'auto';

  return (
    // While the tour is up the screen is lifted over the tab bar under it, so the dim covers that too.
    // Always a view of its own: if only lifting made it one, Android would put everything in it into
    // another parent as the tour ends, and the amount would lose the keyboard it had just been given.
    <View style={[s.screen, tour && s.lifted]} collapsable={false}>
      <View style={[s.top, { paddingTop: insets.top + space.sm }]} importantForAccessibility={underTour}>
        <Glyph name="close" label="Close without saving" onPress={onBack} />
        <View style={{ flex: 1 }}>
          <Text style={s.topLabel}>{expense ? 'Edit expense in' : 'Add expense to'}</Text>
          <Text style={s.topGroup} numberOfLines={1} accessibilityRole="header">
            {groupName ?? 'this group'}
          </Text>
        </View>
        {!locked && (
          <Pill label={expense ? 'Save changes' : 'Save'} variant="primary" busy={busy} onPress={submit} />
        )}
      </View>

      {error && (
        <View style={s.refused}>
          <ErrorState message={error} />
        </View>
      )}

      <ScrollView
        ref={scroller}
        contentContainerStyle={[s.body, { paddingBottom: space.xxl + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
        // The tour does the scrolling while it's up: a drag in its hole would pull the form from under it.
        scrollEnabled={!tour}
        // The keyboard coming up leaves it less room.
        onLayout={keepFieldInView}
        importantForAccessibility={underTour}
      >
        {locked && (
          <View style={s.notice}>
            <Text style={s.noticeText}>{whoCanChangeExpense(payer, adder)}</Text>
          </View>
        )}
        {expense && !locked && expense.splitMode === 'shares' && (
          <Text style={s.note}>This was split by parts. It opens as the amounts each person owes.</Text>
        )}

        <View pointerEvents={locked ? 'none' : 'auto'} style={[{ gap: space.md }, locked && { opacity: 0.55 }]}>
          <View style={s.amountRow}>
            {!(sats && !foreign) && sign(currencySign(paidIn))}
            <TextInput
              ref={amountField}
              style={s.amountInput}
              value={amountText}
              onChangeText={(v) => {
                setError(null);
                setAmountText(v);
              }}
              placeholder="0"
              placeholderTextColor={color.inkFaint}
              keyboardType={foreign ? 'decimal-pad' : keyboard}
              accessibilityLabel={`Amount in ${currencyWord(paidIn)}`}
              // Back from Split by item with what the bill came to, there's nothing to type.
              autoFocus={focusAtOnce && !amountText}
              // Enter goes on to what it was for, with the keyboard still up.
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => nameField.current?.focus()}
            />
            {sats && !foreign && sign('sats')}
          </View>
          {foreign && (
            <View style={s.converted} accessibilityLiveRegion="polite">
              {typeof rate === 'object' ? (
                <>
                  {amountMinor > 0 && <Text style={s.convertedAmount}>{fmt(amountMinor)}</Text>}
                  <Text style={s.note}>{formatConversion({ currency: paidIn, rate: rate.rate }, currency)}</Text>
                </>
              ) : rate === 'asking' ? (
                <Text style={s.note}>Getting today’s rate…</Text>
              ) : (
                <>
                  <Text style={[s.note, { color: color.danger }]}>Couldn’t get today’s rate.</Text>
                  <Pill label="Try again" onPress={() => askRate(paidIn)} />
                </>
              )}
            </View>
          )}

          <TextInput
            ref={nameField}
            style={s.input}
            value={description}
            onChangeText={(v) => {
              setError(null);
              setDescription(v);
            }}
            placeholder="What was it for?"
            placeholderTextColor={color.inkFaint}
            // The server's limit. Saving doesn't wait for the server, so it's held to here instead.
            maxLength={200}
            accessibilityLabel="What was it for?"
            returnKeyType="done"
          />

          <View style={[s.card, locked && s.flat]}>
            <View style={s.part}>
              <View style={{ gap: space.sm }} ref={paidByBlock} collapsable={false}>
                <View style={s.partHead}>
                  <Text style={s.label}>Paid by</Text>
                  <Text style={s.note}>{expense ? `Added ${dayWord(expense.createdAt)}` : 'Today'}</Text>
                </View>
                <View style={s.chips}>
                  {/* Someone else's expense is only to read: who paid it, and not who might have. */}
                  {members
                    .filter((m) => !locked || m.id === paidBy)
                    .map((m) => {
                      const on = paidBy === m.id;
                      return (
                        <Pressable
                          key={m.id}
                          disabled={locked}
                          onPress={() => {
                            analytics.tap('Paid by', { control: 'chip' });
                            setPaidBy(m.id);
                          }}
                          accessibilityRole="radio"
                          aria-checked={on}
                          accessibilityState={{ selected: on }}
                          style={[s.chip, on && s.chipOn]}
                        >
                          <Text style={[s.chipText, on && s.chipTextOn]}>{m.displayName}</Text>
                        </Pressable>
                      );
                    })}
                </View>
              </View>
            </View>

            <View style={[s.part, s.partUnder]}>
              <View style={s.partHead}>
                <Text style={s.splitTitle}>{splitTitle}</Text>
                {!locked && (
                  <View style={s.info}>
                    <Glyph name="info" label="How splitting works" ink={color.inkMuted} onPress={playTour} />
                  </View>
                )}
              </View>
              {!locked && (
                <>
                  <View ref={waysBlock} collapsable={false}>
                    <Segmented
                      options={WAYS}
                      value={way}
                      onChange={(w) => {
                        setError(null);
                        setWay(w);
                      }}
                    />
                  </View>
                  <View style={s.byItemRow}>
                    <Text style={[s.note, { flex: 1 }]}>{waySays}</Text>
                    {!foreign && (
                      <View ref={byItemButton} collapsable={false}>
                        <Pill
                          label="Split by item"
                          onPress={() => {
                            // One that hadn't shown yet starts on the way back instead.
                            if (tour && tourShown.current) endTour('closed');
                            openByItem();
                          }}
                        />
                      </View>
                    )}
                  </View>
                </>
              )}

              <View>
                {members.map((m, i) => {
                  const on = included.includes(m.id);
                  const share = split.parts?.find((p) => p.memberId === m.id);
                  const field = way !== 'equal' && on && !locked;
                  const amount = share ? fmt(share.amount) : '—';
                  const under = narrow && field && way !== 'exact';
                  return (
                    <View
                      key={m.id}
                      style={[s.personRow, i === members.length - 1 && !split.bad && { borderBottomWidth: 0 }]}
                      ref={m.id === outMember?.id ? outRow : undefined}
                      collapsable={false}
                    >
                      <Pressable
                        disabled={locked}
                        onPress={() => {
                          analytics.tap('Between', { control: 'row', on: !on });
                          toggle(m.id);
                          // On the tour's step about it, the card says what the tap did.
                          if (onOutStep && m.id === outMember?.id) {
                            setAck(on ? `${m.displayName} is out of this one.` : `${m.displayName} is back in.`);
                          }
                        }}
                        accessibilityRole="checkbox"
                        accessibilityLabel={`Include ${m.displayName}`}
                        aria-checked={on}
                        accessibilityState={{ checked: on }}
                        accessibilityValue={under ? { text: amount } : undefined}
                        style={s.personToggle}
                      >
                        <View>
                          <Avatar name={m.displayName} me={m.id === me?.id} dim={!on} size={32} />
                          {/* Ticked, so it's plain they can be unticked. */}
                          {on && !locked && (
                            <View style={s.tick}>
                              <Glyph name="check" ink={color.onAccent} size={10} weight={4} />
                            </View>
                          )}
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={[s.personName, !on && s.personOut]} numberOfLines={1}>
                            {m.displayName}
                          </Text>
                          {under && <Text style={s.shareUnder}>{amount}</Text>}
                        </View>
                      </Pressable>
                      {field && (
                        <View style={s.fieldWrap}>
                          {way === 'exact' && !sats && <Text style={s.fieldAffix}>{currencySign(currency)}</Text>}
                          <TextInput
                            // Another way to split is another field: one still focused from the last wouldn't
                            // select what's in it when tapped, and what's typed would be added on.
                            key={way}
                            // An amount has the row to itself; parts and percents have what they come to beside them.
                            style={[s.field, { width: way === 'exact' ? 96 : 60 }]}
                            value={raw(way, m.id)}
                            onChangeText={(v) => typeFor(way, m.id, v)}
                            placeholder="0"
                            placeholderTextColor={color.inkFaint}
                            keyboardType={way === 'exact' ? keyboard : 'decimal-pad'}
                            // Parts and percents start filled in, so a tap selects them: typing replaces, not adds on.
                            selectTextOnFocus
                            onFocus={(e) => {
                              keepSelectedOnWeb(e);
                              keepFieldInView();
                            }}
                            accessibilityLabel={
                              way === 'exact'
                                ? `${m.displayName}'s amount${sats ? ' in sats' : ''}`
                                : way === 'shares'
                                  ? `${m.displayName}'s parts`
                                  : `${m.displayName}'s percent`
                            }
                          />
                          {(way !== 'exact' || sats) && (
                            <Text style={s.fieldAffix}>{way === 'percent' ? '%' : way === 'shares' ? 'parts' : 'sats'}</Text>
                          )}
                        </View>
                      )}
                      {!(field && way === 'exact') && !under && (
                        <Text style={[s.personShare, !on && s.personShareOut]}>{on ? amount : 'Not in this'}</Text>
                      )}
                    </View>
                  );
                })}
                {/* Only what's still to do: a split that works says so by the amounts beside everyone. */}
                <View accessibilityLiveRegion="polite">
                  {split.bad && (
                    <Text style={[s.note, s.toDo, !split.quiet && { color: color.danger }]}>{split.note}</Text>
                  )}
                </View>
              </View>
            </View>
          </View>
        </View>

        {expense && !locked && (
          <ConfirmButton
            label="Delete expense"
            confirmLabel="Yes, delete this expense"
            hint="What it made people owe goes with it."
            onConfirm={remove}
          />
        )}
      </ScrollView>
      <KeyboardBar />

      <Dialog visible={picking} title="Paid in" onClose={() => setPicking(false)}>
        <View style={s.chips}>
          {payable.map((c) => {
            const on = c === paidIn;
            return (
              <Pressable
                key={c}
                onPress={() => {
                  analytics.tap('Paid in', { control: 'chip', currency: c });
                  payIn(c);
                }}
                accessibilityRole="radio"
                aria-checked={on}
                accessibilityState={{ selected: on }}
                style={[s.chip, on && s.chipOn]}
              >
                <Text style={[s.chipText, on && s.chipTextOn]}>{currencyName(c)}</Text>
              </Pressable>
            );
          })}
        </View>
      </Dialog>

      {tour && (
        <Coachmarks
          steps={tourSteps}
          at={tour.at}
          onAt={(at) => {
            setAck(null);
            setTour((t) => t && { ...t, at });
          }}
          onEnd={endTour}
          delay={tour.wait}
          onShow={() => {
            tourShown.current = true;
          }}
          scroller={{ view: scroller, offset: scrolled }}
          label="How splitting works"
        />
      )}
    </View>
  );
}

/** "today", "yesterday", or the date. */
function dayWord(iso: string): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(d)) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return dateFormat('en-GB', { day: 'numeric', month: 'short' }).format(d);
}

const useStyles = makeStyles((color) => ({
  screen: { flex: 1, backgroundColor: color.paper },
  lifted: { zIndex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingLeft: space.sm, paddingRight: space.lg },
  topLabel: { fontSize: 12, color: color.inkMuted },
  topGroup: { fontSize: 17, fontWeight: '600', color: color.ink },
  body: { paddingHorizontal: space.lg + 4, paddingTop: space.sm, gap: space.lg },

  refused: { paddingHorizontal: space.lg + 4, paddingVertical: space.sm },
  notice: { padding: space.md, borderRadius: radius.md, backgroundColor: color.surfaceSunken },
  noticeText: { ...type.body, color: color.inkMuted },
  note: { fontSize: 13, lineHeight: 18, color: color.inkMuted },
  muted: { color: color.inkMuted },
  label: { fontSize: 13, fontWeight: '500', color: color.inkMuted },

  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, minHeight: 64 },
  signButton: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44 },
  // Close under the amount it's of.
  converted: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: space.sm, marginTop: -space.sm },
  convertedAmount: { ...type.amountMd, fontSize: 15, color: color.ink },
  amountSymbol: { fontSize: 32, fontWeight: '600', color: color.inkMuted },
  amountInput: {
    minWidth: 80,
    maxWidth: 260,
    flexShrink: 1,
    fontSize: 40,
    fontWeight: '700',
    letterSpacing: -1,
    fontFamily: type.amountLg.fontFamily,
    fontVariant: type.amountLg.fontVariant,
    color: color.ink,
    textAlign: 'center',
    paddingVertical: space.xs,
  },
  input: {
    height: 46,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.md,
    paddingHorizontal: space.md + 2,
    ...type.body,
    color: color.ink,
    backgroundColor: color.surface,
  },

  card: {
    backgroundColor: color.surface,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    ...shadow,
  },
  // Faded, its shadow would show through it: Android draws one under the whole card.
  flat: { elevation: 0 },
  part: { gap: space.md, padding: space.lg },
  partUnder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  partHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  splitTitle: { flex: 1, fontSize: 15, fontWeight: '600', color: color.ink },
  // A full-size target that takes no more room than the line it's on.
  info: { marginVertical: -space.md, marginRight: -space.md },

  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
  },
  chipOn: { backgroundColor: color.accentWash, borderColor: color.accent },
  chipText: { fontSize: 14, color: color.ink },
  chipTextOn: { fontWeight: '600', color: color.accent },
  byItemRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },

  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 2,
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  personToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm + 2, minHeight: 48 },
  personName: { fontSize: 15, color: color.ink },
  shareUnder: { ...type.amountSm, fontSize: 13, color: color.inkMuted },
  personOut: { color: color.inkFaint, textDecorationLine: 'line-through' },
  tick: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 18,
    height: 18,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: color.surface,
    backgroundColor: color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  personShare: { minWidth: 72, textAlign: 'right', ...type.amountMd, fontSize: 15, color: color.ink },
  personShareOut: { fontFamily: undefined, fontSize: 13, color: color.inkFaint },
  toDo: { paddingTop: space.md },
  fieldWrap: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  fieldAffix: { fontSize: 13, color: color.inkMuted },
  field: {
    width: 76,
    height: 40,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.sm + 2,
    paddingHorizontal: space.sm,
    ...type.amountMd,
    fontSize: 15,
    textAlign: 'right',
    color: color.ink,
    backgroundColor: color.surface,
  },
}));

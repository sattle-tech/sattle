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
 * Split by item, beside them, is for a bill with lines on it: each line's
 * price, and who had it. It comes to exact amounts too, and saves.
 *
 * Given an `expense`, the same form edits it and can delete it. An expense
 * is its payer's to change, and whoever added it (canChangeExpense), so for
 * anyone else the form is shown but can't be used, without the ways to split,
 * and it says whose it is. An expense keeps only what each person owes, not
 * the shares behind it, so editing one split unevenly opens it as amounts.
 *
 * Amounts are typed in the group's currency: rupees with paise after the
 * point, dollars with cents, or whole sats in a group kept in bitcoin.
 *
 * Save is in the top bar, which stays put, and what it refuses is said right
 * under it: the page scrolls in a big group, and the end of it can be out of
 * sight.
 *
 * The first time a device adds an expense to a group, a tour points at each
 * thing in the split in turn (Coachmarks, tips.ts), scrolling to any that is off the
 * screen. Its key step asks for a tap on a person and says what the tap did.
 * The i beside the split plays it again. It never shows by itself on an
 * expense being changed, nor on one with a friend, who is the only other
 * person in it, nor at all where the form can't be used.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  amountAsTyped,
  dateFormat,
  canChangeExpense,
  currencySign,
  whoCanChangeExpense,
  formatAmount,
  isBitcoin,
  isHeldBy,
  parseAmount,
  resolveParts,
  sameName,
  type Expense,
  type ExpenseInput,
  type Member,
  type ResolvedPart,
} from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { useAppData, useGroupSnapshot } from '../data/useAppData';
import { useBack } from './backNavigation';
import { Coachmarks, type Coachmark } from './Coachmarks';
import { currencyName } from './CurrencyPicker';
import {
  Avatar,
  ConfirmButton,
  ErrorState,
  Glyph,
  KeyboardBar,
  Pill,
  Segmented,
} from './primitives';
import { faceFor, initialOf, makeStyles, radius, shadow, space, type, useColorMode, useColors } from './theme';
import { markTipSeen, useTipSeen } from './tips';

export interface AddExpenseScreenProps {
  groupId: string;
  /** Said at the top, so it's plain which group this goes in. */
  groupName?: string;
  members: Member[];
  currency?: string;
  /** Change this expense instead of adding one. */
  expense?: Expense;
  /**
   * An expense added here that the server refused (AppData's unsaved ones),
   * to start the form from. Saving adds it afresh, in that one's place.
   */
  draft?: { expense: Expense; changeId: string };
  /**
   * Who is signed in. Adding, they are who paid unless they say otherwise:
   * whoever puts a spend in is almost always the one who paid it. Changing an
   * expense, it tells whether the expense is theirs to change.
   */
  userId?: string;
  /** It's with a friend, in no group (Group.pair): `groupName` is theirs. */
  withFriend?: boolean;
  /** Drawn over the amount, for what else a new spend has to say. */
  lead?: React.ReactNode;
  /**
   * Adds it, in place of AppData, for a spend whose group isn't there until
   * it's saved (FriendExpense). What it throws is said on the form, which
   * stays; done, it's gone on from by whoever gave this, not `onAdded`.
   */
  onAdd?: (input: ExpenseInput) => Promise<void>;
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

/** A line on a bill, for Split by item. `who` are the members who had it. */
interface Item {
  key: number;
  name: string;
  price: string;
  who: string[];
}

export function AddExpenseScreen({
  groupId,
  groupName,
  members: given,
  currency = 'INR',
  expense,
  draft,
  userId,
  withFriend,
  lead,
  onAdd,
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
  // The group's people as they are now, not as they were when the form opened: someone taken out
  // on another phone meanwhile drops out of the split, rather than have the server refuse it.
  const people = useGroupSnapshot(groupId)?.members ?? given;
  const me = userId ? people.find((m) => isHeldBy(m, userId)) : undefined;
  // Someone else of the user's own name: which one is them is said, as in Add people. "Paid by" has only the names.
  const members = useMemo(
    () =>
      me && people.some((m) => m !== me && sameName(m.displayName, me.displayName))
        ? people.map((m) => (m === me ? { ...m, displayName: `${m.displayName} (you)` } : m))
        : people,
    [people, me]
  );
  const sats = isBitcoin(currency);
  // Sats are whole, so their keyboard has no point on it.
  const keyboard = sats ? 'number-pad' : 'decimal-pad';
  const fmt = (minor: number) => formatAmount(minor, currency);
  // What the form starts from: the expense being changed, or one that didn't save being tried again.
  const seed = expense ?? draft?.expense;
  const [description, setDescription] = useState(seed?.description ?? '');
  const [amountText, setAmountText] = useState(seed ? amountAsTyped(seed.amount, currency) : '');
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
  const [byItem, setByItem] = useState(false);
  // Held here, not in ItemSplit, so the bill's lines are still there after going back to the form.
  const [items, setItems] = useState<Item[]>([{ key: 0, name: '', price: '', who: [] }]);

  const payer = expense && members.find((m) => m.id === expense.paidByMemberId);
  const adder = expense && members.find((m) => m.id === expense.addedByMemberId);
  // Someone else's to change: the server would refuse, so don't offer.
  const locked = Boolean(expense && userId && !canChangeExpense(payer, userId, adder));
  const [busy, setBusy] = useState(false);
  // Its own header, so it says itself what Android's back button and the browser's do. A save that
  // has to be answered first (onAdd) can't be taken back, so until it has been, the form stays.
  useBack(() => {
    if (!busy) onBack();
  });
  const [error, setError] = useState<string | null>(null);
  const amountField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const nameField = useRef<React.ComponentRef<typeof TextInput>>(null);

  // The tour (see the top). A device that hasn't yet said whether it has seen it is waited for.
  const adding = !expense;
  const teaches = adding && !withFriend;
  const tourSeen = useTipSeen('splitTour');
  /** The tour's step while it's up, and how long it gives the form to be drawn first. */
  const [tour, setTour] = useState<{ at: number; wait: number } | null>(() =>
    teaches && tourSeen === false ? { at: 0, wait: 150 } : null
  );
  /** Whether it's on the screen yet, rather than still waiting for the form to be drawn. */
  const tourShown = useRef(false);
  /** What a tap in the tour's hole just did, said back on its card. */
  const [ack, setAck] = useState<string | null>(null);
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null);
  /** How far down the form is scrolled. */
  const scrolled = useRef(0);
  const paidByBlock = useRef<React.ComponentRef<typeof View>>(null);
  const outRow = useRef<React.ComponentRef<typeof View>>(null);
  const waysBlock = useRef<React.ComponentRef<typeof View>>(null);
  const byItemButton = useRef<React.ComponentRef<typeof View>>(null);
  /** Who the tour leaves out, if asked: the first person who isn't the one adding it. */
  const outMember = members.find((m) => m.id !== me?.id) ?? members[0];
  // The amount is ready to type as the form opens, unless the tour is up: the keyboard would cover
  // what it points at.
  const [focusAtOnce] = useState(() => adding && (!teaches || tourSeen === true));
  // Opened from the picker over the friends list, that comes too soon: in a browser the picker takes
  // the focus back as it slides away, and on Android the keyboard doesn't come up for what's under it.
  // So it's done again once that has gone, unless they're in the name by then. An iPhone's own sheet
  // is no trouble.
  useEffect(() => {
    if (!focusAtOnce || !withFriend || Platform.OS === 'ios') return;
    const gone = setTimeout(() => {
      if (nameField.current?.isFocused()) return;
      // Android's has the focus already, and asking for what it has does nothing.
      amountField.current?.blur();
      amountField.current?.focus();
    }, 350);
    return () => clearTimeout(gone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const askedFirst = useRef(tourSeen !== undefined);
  useEffect(() => {
    if (askedFirst.current || tourSeen === undefined) return;
    askedFirst.current = true;
    if (!teaches) return;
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

  /**
   * Keeps the field being typed in above the keyboard, with a little of what's under it: the
   * people are far enough down the form for the keyboard to come up over them. A browser does it itself.
   */
  const keepFieldInView = () => {
    const field = Platform.OS === 'web' ? null : TextInput.State.currentlyFocusedInput();
    const view = scroller.current;
    if (!field || !view) return;
    field.measureInWindow((_x, y, _width, height) =>
      view.measureInWindow((_left, top, _across, tall) => {
        const under = y + height + space.xxl + space.lg - (top + tall);
        if (under > 0) view.scrollTo({ y: scrolled.current + under, animated: true });
      })
    );
  };

  const amountMinor = useMemo(() => parseAmount(amountText, currency), [amountText, currency]);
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
    const base = { groupId, description: description.trim(), amount: amountMinor, paidByMemberId: paidBy };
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
    if (onAdd) {
      onAdd(input).catch((e) => {
        saved.current = false;
        setBusy(false);
        setError(e instanceof Error ? e.message : 'Couldn’t save it. Try again.');
      });
      return;
    }
    if (expense) appData.editExpense(expense.id, input);
    else appData.addExpense(input);
    // The one that didn't save goes: this is it, as it was meant.
    if (draft) appData.discard(draft.changeId);
    onAdded();
  };

  const submit = () => {
    if (!description.trim()) return setError('Give it a name.');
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
    {
      key: 'items',
      target: byItemButton,
      title: 'An itemised bill?',
      body: 'Split by item: add each line and tick who had it.',
      radius: 999,
    },
  ];
  const onOutStep = tour !== null && tourSteps[tour.at]?.key === 'out';

  if (byItem) {
    return (
      <ItemSplit
        items={items}
        setItems={setItems}
        description={description}
        members={members}
        meId={me?.id}
        currency={currency}
        busy={busy}
        error={error}
        onBack={() => setByItem(false)}
        onSave={(amount, parts) => {
          // The form takes on what the bill came to, so going back to it shows the same split.
          setAmountText(amountAsTyped(amount, currency));
          setWay('exact');
          setIncluded(parts.map((p) => p.memberId));
          setTyped((prev) => ({
            ...prev,
            exact: Object.fromEntries(parts.map((p) => [p.memberId, amountAsTyped(p.amount, currency)])),
          }));
          if (!description.trim()) {
            setByItem(false);
            setError('Give it a name, then save.');
            return;
          }
          void save({
            groupId,
            description: description.trim(),
            amount,
            paidByMemberId: paidBy,
            splitMode: 'exact',
            parts: parts.map((p) => ({ memberId: p.memberId, amount: p.amount })),
          });
        }}
      />
    );
  }

  // Android has no modal views: while the tour is up, the form is out of a screen reader's reach.
  const underTour = tour && Platform.OS === 'android' ? 'no-hide-descendants' : 'auto';

  return (
    // While the tour is up the screen is lifted over the tab bar under it, so the dim covers that too.
    // Always a view of its own: if only lifting made it one, Android would put everything in it into
    // another parent as the tour ends, and the amount would lose the keyboard it had just been given.
    <View style={[s.screen, tour && s.lifted]} collapsable={false}>
      <View style={[s.top, { paddingTop: insets.top + space.sm }]} importantForAccessibility={underTour}>
        <Glyph name="close" label="Close without saving" disabled={busy} onPress={onBack} />
        <View style={{ flex: 1 }}>
          <Text style={s.topLabel}>
            {withFriend ? (expense ? 'Edit expense with' : 'Add expense with') : expense ? 'Edit expense in' : 'Add expense to'}
          </Text>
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
        onScroll={(e) => {
          scrolled.current = e.nativeEvent.contentOffset.y;
        }}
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
          {lead}
          <View style={s.amountRow}>
            {!sats && <Text style={s.amountSymbol}>{currencySign(currency)}</Text>}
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
              keyboardType={keyboard}
              accessibilityLabel={`Amount in ${sats ? 'sats' : currencyName(currency).toLowerCase()}`}
              autoFocus={focusAtOnce}
              // Enter goes on to what it was for, with the keyboard still up.
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => nameField.current?.focus()}
            />
            {sats && <Text style={s.amountSymbol}>sats</Text>}
          </View>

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
                    <View ref={byItemButton} collapsable={false}>
                      <Pill
                        label="Split by item"
                        onPress={() => {
                          // One that hadn't shown yet starts on the way back instead.
                          if (tour && tourShown.current) endTour('closed');
                          // The form is drawn afresh on the way back, from the top.
                          scrolled.current = 0;
                          setByItem(true);
                        }}
                      />
                    </View>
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
                          <Avatar name={m.id === me?.id ? me.displayName : m.displayName} me={m.id === me?.id} dim={!on} size={32} />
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

/**
 * A browser puts the caret where the field was clicked as the click ends, which is after
 * selectTextOnFocus has selected it: that click's end is let go, so the selection stays.
 */
function keepSelectedOnWeb(e: { target: unknown }) {
  if (Platform.OS !== 'web') return;
  const field = e.target as HTMLInputElement;
  field.select();
  field.addEventListener('mouseup', (up) => up.preventDefault(), { once: true });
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

/**
 * Split by item. Each line on the bill, its price, and who had it; each line
 * is shared equally between them, a paisa at a time for what doesn't divide.
 * What each person comes to is shown as it changes, and saving keeps those
 * amounts as an exact split of the bill's total.
 */
function ItemSplit({
  items,
  setItems,
  description,
  members,
  meId,
  currency,
  busy,
  error,
  onBack,
  onSave,
}: {
  items: Item[];
  setItems: React.Dispatch<React.SetStateAction<Item[]>>;
  description: string;
  members: Member[];
  meId: string | undefined;
  currency: string;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSave: (amount: number, parts: ResolvedPart[]) => void;
}) {
  const color = useColors();
  const mode = useColorMode();
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const sats = isBitcoin(currency);
  const fmt = (minor: number) => formatAmount(minor, currency);
  // Back from the bill goes to the form, not out of it. As an overlay it is asked first, and in a
  // browser it has a history entry of its own, so going back from it keeps the history in step.
  useBack(onBack, true);

  const change = (key: number, patch: Partial<Item>) =>
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)));

  // Members in group order, so the odd paisa lands the same way every time.
  const totals = new Map<string, number>(members.map((m) => [m.id, 0]));
  let total = 0;
  let empty: string | null = null;
  items.forEach((it, n) => {
    const price = parseAmount(it.price, currency);
    if (price <= 0) return;
    total += price;
    const who = members.filter((m) => it.who.includes(m.id));
    if (who.length === 0) {
      empty ??= it.name.trim() || `Item ${n + 1}`;
      return;
    }
    const each = Math.floor(price / who.length);
    who.forEach((m, i) => totals.set(m.id, totals.get(m.id)! + each + (i < price - each * who.length ? 1 : 0)));
  });
  const bad = total === 0 || empty !== null;
  const note =
    total === 0
      ? 'Add what was on the bill, then tap who had each thing.'
      : empty
        ? `${empty} has nobody on it yet. Tap whoever had it.`
        : `Everyone’s share adds up to ${fmt(total)}.`;

  return (
    <View style={s.screen}>
      <View style={[s.top, { paddingTop: insets.top + space.sm }]}>
        <Glyph name="back" label="Back to the expense" onPress={onBack} />
        <View style={{ flex: 1 }}>
          <Text style={s.itemTitle} accessibilityRole="header">
            Split by item
          </Text>
          <Text style={s.topLabel} numberOfLines={1}>
            {description.trim() || 'This expense'} · tap who had what
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={[s.body, { paddingBottom: space.xxl + insets.bottom }]} keyboardShouldPersistTaps="handled">
        <View>
          {items.map((it, n) => {
            const price = parseAmount(it.price, currency);
            const who = it.who.length;
            const label = it.name.trim() || `Item ${n + 1}`;
            return (
              <View key={it.key} style={s.item}>
                <View style={s.itemHead}>
                  <TextInput
                    style={[s.input, s.itemName]}
                    value={it.name}
                    onChangeText={(v) => change(it.key, { name: v })}
                    placeholder={`Item ${n + 1}`}
                    placeholderTextColor={color.inkFaint}
                    accessibilityLabel={`Item ${n + 1}`}
                  />
                  <View style={s.fieldWrap}>
                    {!sats && <Text style={s.fieldAffix}>{currencySign(currency)}</Text>}
                    <TextInput
                      style={[s.field, { width: 88 }]}
                      value={it.price}
                      onChangeText={(v) => change(it.key, { price: v })}
                      placeholder="0"
                      placeholderTextColor={color.inkFaint}
                      keyboardType={sats ? 'number-pad' : 'decimal-pad'}
                      accessibilityLabel={`Price of ${label}`}
                    />
                    {sats && <Text style={s.fieldAffix}>sats</Text>}
                  </View>
                  {items.length > 1 && (
                    <Glyph
                      name="close"
                      label={`Remove ${label}`}
                      size={18}
                      ink={color.inkMuted}
                      onPress={() => setItems((prev) => prev.filter((x) => x.key !== it.key))}
                    />
                  )}
                </View>
                <View style={s.itemWho}>
                  {members.map((m) => {
                    const on = it.who.includes(m.id);
                    const face = m.id === meId ? { bg: color.accentWash, ink: color.accent } : faceFor(m.displayName, mode);
                    return (
                      <Pressable
                        key={m.id}
                        onPress={() =>
                          change(it.key, { who: on ? it.who.filter((x) => x !== m.id) : [...it.who, m.id] })
                        }
                        accessibilityRole="checkbox"
                        accessibilityLabel={`${m.displayName} had ${label}`}
                        aria-checked={on}
                        accessibilityState={{ checked: on }}
                        style={[
                          s.whoChip,
                          on
                            ? { backgroundColor: face.bg, borderColor: face.bg }
                            : { backgroundColor: color.surface, borderColor: color.lineStrong },
                        ]}
                      >
                        <Text style={[s.whoInitial, { color: on ? face.ink : color.inkMuted }]}>
                          {initialOf(m.displayName)}
                        </Text>
                      </Pressable>
                    );
                  })}
                  <Text style={[s.each, price > 0 && who === 0 && { color: color.danger }]}>
                    {price <= 0 ? '' : who ? `${fmt(Math.floor(price / who))} each` : 'Nobody yet'}
                  </Text>
                </View>
              </View>
            );
          })}
          <Pressable
            onPress={() =>
              setItems((prev) => [...prev, { key: Math.max(-1, ...prev.map((x) => x.key)) + 1, name: '', price: '', who: [] }])
            }
            accessibilityRole="button"
            style={s.addItem}
          >
            <Glyph name="plus" ink={color.accent} size={18} weight={2.4} />
            <Text style={s.link}>Add item</Text>
          </Pressable>
        </View>

        <View style={[s.card, s.totals]}>
          {members.map((m) => (
            <View key={m.id} style={s.totalCell}>
              <View style={s.totalName}>
                <View
                  style={[
                    s.dot,
                    { backgroundColor: m.id === meId ? color.accent : faceFor(m.displayName, mode).ink },
                  ]}
                />
                <Text style={s.totalText} numberOfLines={1}>
                  {m.displayName}
                </Text>
              </View>
              <Text style={s.totalAmount}>{fmt(totals.get(m.id) ?? 0)}</Text>
            </View>
          ))}
        </View>
        <Text style={[s.note, bad && total > 0 && { color: color.danger }]} accessibilityLiveRegion="polite">
          {note}
        </Text>
        {error && <ErrorState message={error} />}
        <Pill
          label={total > 0 ? `Save ${fmt(total)}` : 'Save'}
          variant="primary"
          busy={busy}
          disabled={bad}
          onPress={() =>
            onSave(
              total,
              members.filter((m) => (totals.get(m.id) ?? 0) > 0).map((m) => ({ memberId: m.id, amount: totals.get(m.id)! }))
            )
          }
        />
      </ScrollView>
      <KeyboardBar />
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  screen: { flex: 1, backgroundColor: color.paper },
  lifted: { zIndex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingLeft: space.sm, paddingRight: space.lg },
  topLabel: { fontSize: 12, color: color.inkMuted },
  topGroup: { fontSize: 17, fontWeight: '600', color: color.ink },
  itemTitle: { fontSize: 17, fontWeight: '700', color: color.ink },
  body: { paddingHorizontal: space.lg + 4, paddingTop: space.sm, gap: space.lg },

  refused: { paddingHorizontal: space.lg + 4, paddingVertical: space.sm },
  notice: { padding: space.md, borderRadius: radius.md, backgroundColor: color.surfaceSunken },
  noticeText: { ...type.body, color: color.inkMuted },
  note: { fontSize: 13, lineHeight: 18, color: color.inkMuted },
  muted: { color: color.inkMuted },
  link: { fontSize: 15, fontWeight: '600', color: color.accent },
  label: { fontSize: 13, fontWeight: '500', color: color.inkMuted },

  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, minHeight: 64 },
  amountSymbol: { fontSize: 32, fontWeight: '600', color: color.inkMuted },
  amountInput: {
    minWidth: 80,
    maxWidth: 260,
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

  item: { gap: space.sm, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line },
  itemHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  itemName: { flex: 1, minWidth: 0, height: 44 },
  itemWho: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  whoChip: { width: 44, height: 44, borderRadius: 999, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  whoInitial: { fontSize: 14, fontWeight: '600' },
  each: { marginLeft: 'auto', fontSize: 12, color: color.inkMuted, fontFamily: type.amountSm.fontFamily, fontVariant: type.amountSm.fontVariant },
  addItem: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 48 },
  totals: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: space.lg, paddingVertical: space.md, rowGap: 6, columnGap: space.lg + 4 },
  totalCell: { width: '44%', flexGrow: 1, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  totalName: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  dot: { width: 10, height: 10, borderRadius: 999 },
  totalText: { fontSize: 14, color: color.ink, flexShrink: 1 },
  totalAmount: { ...type.amountSm, fontSize: 14, color: color.ink },
}));

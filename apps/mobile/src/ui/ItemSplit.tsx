/**
 * Split by item: the bill line by line, and who had each thing. A line is
 * shared equally between them. GST, and whatever else is under the lines, goes
 * by what each person had (bill/shareBill.ts), and what everyone comes to is
 * shown as it changes.
 *
 * The lines are typed in, or put here by a scan (bill/useBillScan.tsx), which
 * starts on the group's screen, or with the camera here: to go again, or for a
 * second bill. A scan is a start, to check and go on from: every name and price
 * can be changed, and the top of the page says whether they come to what the
 * bill says it does.
 *
 * Nobody is on a scanned line to begin with. The quick way through a long bill
 * is to tap who had the things only some people did, then Everyone had them for
 * the rest. Everyone is who was there: whoever the form has in the split, until
 * it's changed here.
 *
 * With more people there than fit beside a line, each line says who's on it, and
 * opens to change that, one at a time.
 *
 * What's left to do is at the bottom, with Save, and stays put while the bill
 * scrolls. It saves as an exact split of the total: the server keeps what each
 * person owes, not the lines.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { amountAsTyped, currencySign, formatAmount, isBitcoin, parseAmount, type Member, type ResolvedPart } from '@sattle/core';

import {
  apartFor,
  blankItem,
  gstFor,
  hasGst,
  inSlip,
  itemsOf,
  nextExtra,
  nextItem,
  reckon,
  setApart,
  setThere,
  whoWasThere,
  withExtras,
  withItems,
  withoutItem,
  written,
  type Extra,
  type Item,
  type Itemised,
  type Slip,
} from '../bill/itemised';
import { useBillScan, type ScanAsk, type ScanEnd } from '../bill/useBillScan';
import { checkLine, initialsOf, labelOf, leftLine, slipName, whoLine } from '../bill/words';
import { useBack } from './backNavigation';
import { ErrorState, Glyph, KeyboardBar, Pill, keepSelectedOnWeb, useFieldInView, useKeyboardUp } from './primitives';
import { faceFor, layout, makeStyles, radius, shadow, space, type, useColorMode, useColors } from './theme';

/** What each person had, once every line has someone on it. */
export interface ItemisedSplit {
  amount: number;
  parts: ResolvedPart[];
  there: string[];
}

/** What the page is left with, on the way back to the form. */
export interface ItemisedSoFar {
  /** What's here, when it's whole. */
  split: ItemisedSplit | null;
  /** What it comes to so far, or null with no price on it. */
  total: number | null;
  /** Who was there, when that was said here and not on the form. */
  there: string[] | null;
}

/** More people than this and a line's chips would run to a second row, on every line. */
const MOST_IN_A_ROW = 6;

/** An iPhone has no live regions, so what changes away from where someone is gets said aloud. */
const sayOnIphone = (text: string | null | undefined) => {
  if (Platform.OS === 'ios' && text) AccessibilityInfo.announceForAccessibility(text);
};

export interface ItemSplitProps {
  bill: Itemised;
  setBill: React.Dispatch<React.SetStateAction<Itemised>>;
  /** What it was for. With `onName` it's asked for here, as it wasn't given on the form. */
  name: string;
  onName?: (name: string) => void;
  members: Member[];
  /** Who the form has in the split. */
  ticked: readonly string[];
  meId: string | undefined;
  paidBy: string;
  currency: string;
  busy: boolean;
  /** Why it didn't save, for a spend that waits for the server (AddExpenseScreen's onAdd). */
  error: string | null;
  /** There's something typed on the form already. */
  started: boolean;
  /** A bill to be scanned, or one that was shared with the app to be read. */
  scan?: ScanAsk;
  onScanned: (end: ScanEnd) => void;
  onBack: (left: ItemisedSoFar) => void;
  onSave: (split: ItemisedSplit) => void;
}

export function ItemSplit({ bill, setBill, name, onName, members, ticked, meId, paidBy, currency, busy, error, started, scan: asked, onScanned, onBack, onSave }: ItemSplitProps) {
  const color = useColors();
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const typing = useKeyboardUp();
  const { view, keep, onScroll } = useFieldInView();
  const fmt = useCallback((minor: number) => formatAmount(minor, currency), [currency]);

  const memberIds = members.map((m) => m.id);
  const there = whoWasThere(bill, ticked, memberIds);
  // Kept from one drawing to the next while it's the same people, so typing a price draws its own line and no other.
  const thereKey = there.join();
  const people = useMemo(() => {
    const here = members.filter((m) => there.includes(m.id));
    const short = initialsOf(here);
    return here.map((m): Person => ({ id: m.id, name: m.displayName, short: short.get(m.id)!, me: m.id === meId }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [members, thereKey, meId]);
  const sum = reckon(bill, there, currency);
  const items = itemsOf(bill);
  const count = written(bill);
  const scan = useBillScan({ currency, here: count, typed: started || count > 0, asked, onEnd: onScanned });

  /** What was just done to several lines at once, or took one away, and the bill before it. `by` is the button at the bottom that did it. */
  const [undo, setUndo] = useState<{ said: string; before: Itemised; by?: string } | null>(null);
  const now = useRef(bill);
  now.current = bill;
  const edit = useCallback(
    (change: (b: Itemised) => Itemised) => {
      setUndo(null);
      setBill(change);
    },
    [setBill]
  );
  const editWithUndo = useCallback(
    (said: string, change: (b: Itemised) => Itemised, by?: string) => {
      setUndo({ said, before: now.current, by });
      setBill(change);
    },
    [setBill]
  );

  const changeItem = useCallback(
    (key: number, patch: Partial<Item>) => edit((b) => withItems(b, (i) => [i.key === key ? { ...i, ...patch } : i])),
    [edit]
  );
  const tap = useCallback(
    (key: number, id: string) =>
      edit((b) => withItems(b, (i) => [i.key === key ? { ...i, who: i.who.includes(id) ? i.who.filter((x) => x !== id) : [...i.who, id] } : i])),
    [edit]
  );
  /** When a × last took something. What's under it moves up into its place, and a double tap would take that too. */
  const removed = useRef(0);
  const tappedTwice = () => {
    if (Date.now() - removed.current < 400) return true;
    removed.current = Date.now();
    return false;
  };
  const removeItem = useCallback(
    (key: number) => {
      if (tappedTwice()) return;
      const had = itemsOf(now.current);
      const item = had.find((i) => i.key === key);
      if (!item) return;
      const without = (b: Itemised) => withoutItem(b, key);
      if (item.name.trim() || item.price.trim()) editWithUndo(`Removed ${labelOf(had, item)}.`, without);
      else edit(without);
    },
    [edit, editWithUndo]
  );
  const thereNow = useRef(there);
  thereNow.current = there;
  const apart = useCallback((key: number) => edit((b) => setApart(b, key, currency, thereNow.current)), [edit, currency]);

  /** The line that's open, with too many people for them all to be. */
  const closes = people.length > MOST_IN_A_ROW;
  const [open, setOpen] = useState<number | null>(items[0]?.key ?? null);
  const toggleOpen = useCallback((key: number) => setOpen((o) => (o === key ? null : key)), []);

  /** The field to go to in a row just added. */
  const [fresh, setFresh] = useState<string | null>(null);
  const addItem = (n: number) => {
    const key = nextItem(bill);
    const { gap } = sum.slips[n]!;
    // What a scan missed costs what's missing.
    const missing = gap !== null && gap > 0 ? amountAsTyped(gap, currency) : '';
    edit((b) => inSlip(b, n, (s) => ({ ...s, items: [...s.items, blankItem(key, missing)] })));
    setOpen(key);
    if (missing) setFresh(`item ${key}`);
  };
  const changeExtra = (key: number, patch: Partial<Extra>) => edit((b) => withExtras(b, (e) => [e.key === key ? { ...e, ...patch } : e]));
  const removeExtra = (extra: Extra) => {
    if (!tappedTwice()) editWithUndo(`Removed ${extra.name.trim() || 'that charge'}.`, (b) => withExtras(b, (e) => (e.key === extra.key ? [] : [e])));
  };
  const addExtra = (n: number, extra: Extra) => {
    edit((b) => inSlip(b, n, (s) => ({ ...s, extras: [...s.extras, extra] })));
    setFresh(`extra ${extra.key}`);
  };
  const takeBack = (u: NonNullable<typeof undo>) => {
    setBill(u.before);
    setUndo(null);
    // What's in its place now is what was tapped.
    removed.current = 0;
  };
  const split: ItemisedSplit | null = sum.whole
    ? {
        amount: sum.total,
        parts: there.filter((id) => sum.each.get(id)! > 0).map((id) => ({ memberId: id, amount: sum.each.get(id)! })),
        there,
      }
    : null;
  const back = () => onBack({ split, total: sum.total > 0 ? sum.total : null, there: bill.there && there });
  // Back from the bill goes to the form, not out of it. As an overlay it is asked first, and in a
  // browser it has a history entry of its own, so going back from it keeps the history in step.
  useBack(back, true);

  // The one thing it can't be saved without that isn't on the bill. Asked for where it's typed.
  const nameField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [unnamed, setUnnamed] = useState(false);
  const save = () => {
    if (!split) return;
    if (name.trim()) return onSave(split);
    setUnnamed(true);
    view.current?.scrollTo({ y: 0, animated: true });
    nameField.current?.focus();
  };

  const left = leftLine(bill, sum, { fmt, canScan: scan.camera !== null, paid: paidBy });
  /** The button for the lines with nobody on them. It stays, done with, until the next tap: Save would be in its place for the second of a double one. */
  const everyoneHad = sum.nobody.length > 0 ? (sum.nobody.length === 1 ? 'Everyone had it' : 'Everyone had them') : undo?.by;
  const rupees = currency === 'INR';
  // Only where it's of use, and never on or off with what's being typed: it's over the lines, and would move them.
  const asksWho = members.length > 2 && (bill.slips.some((b) => b.scanned) || members.length > MOST_IN_A_ROW || people.length < members.length);

  useEffect(() => {
    // The one that has just come: a second bill goes after the first.
    const n = bill.slips.length - 1;
    const slip = bill.slips[n]!;
    const check = checkLine(slip, sum.slips[n]!, fmt);
    sayOnIphone(check && `${slip.items.length} ${slip.items.length === 1 ? 'item' : 'items'} read. ${check.text}`);
    // Only as a scan arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => sayOnIphone(undo?.said), [undo]);

  /** Two bills have their own headings, taxes and totals. The one there mostly is has the page to itself. */
  const many = bill.slips.length > 1;
  const checked = (n: number) => {
    const check = checkLine(bill.slips[n]!, sum.slips[n]!, fmt);
    return (
      check && (
        <View style={s.check} accessibilityLiveRegion="polite">
          {check.tone === 'right' && <Glyph name="check" size={16} weight={2.6} ink={color.owed} />}
          <Text style={[s.note, { flexShrink: 1 }, check.tone === 'wrong' && { color: color.danger }]}>{check.text}</Text>
        </View>
      )
    );
  };

  const oneBill = (slip: Slip, at: number) => {
    const { extras, scanned } = slip;
    const { worth, round, gap: differs } = sum.slips[at]!;
    const gap = differs ?? 0;
    const called = slipName(bill, at);
    const heading = many && (
      <View>
        <View style={s.slipHead}>
          <Text style={s.slipName} numberOfLines={1} accessibilityRole="header">
            {called}
          </Text>
          <View style={s.remove}>
            <Glyph
              name="close"
              label={`Remove ${called}`}
              track="Remove bill"
              size={18}
              ink={color.inkMuted}
              onPress={() => {
                if (!tappedTwice()) editWithUndo(`Removed ${called}.`, (b) => ({ ...b, slips: b.slips.filter((_, n) => n !== at) }));
              }}
            />
          </View>
        </View>
        {checked(at)}
      </View>
    );

    return (
      <View key={slip.key} style={s.slip}>
        <View>
          {heading}
          {slip.items.map((item) => (
            <ItemRow
              key={item.key}
              item={item}
              n={items.indexOf(item)}
              people={people}
              currency={currency}
              alone={items.length === 1}
              closes={closes}
              open={open === item.key}
              fresh={fresh === `item ${item.key}`}
              onChange={changeItem}
              onTap={tap}
              onRemove={removeItem}
              onApart={apart}
              onOpen={toggleOpen}
              onFocus={keep}
            />
          ))}
          <View style={s.links}>
            <Link icon="plus" label="Add item" onPress={() => addItem(at)} />
            {count === 0 && scan.photo && <Link icon="photo" label="Use a photo of the bill" onPress={scan.photo} />}
          </View>
        </View>

        {rupees && count > 0 && (
          <View style={{ gap: space.sm }}>
            {(extras.length > 0 || scanned?.taxInside) && (
              <Text style={s.label} accessibilityRole="header">
                Taxes and charges
              </Text>
            )}
            {extras.map((extra, n) => {
              const label = extra.name.trim() || 'Charge';
              return (
                <View key={extra.key} style={s.rowHead}>
                  <TextInput
                    style={[s.input, s.rowName]}
                    value={extra.name}
                    onChangeText={(v) => changeExtra(extra.key, { name: v })}
                    placeholder={extra.minus ? 'Discount' : 'Service charge, packing…'}
                    placeholderTextColor={color.inkFaint}
                    accessibilityLabel={extra.minus ? 'What was taken off' : 'What was charged'}
                    onFocus={keep}
                  />
                  <PriceField
                    // Nothing worked out shows as nothing, not as a 0 to type after.
                    value={extra.amount ?? (worth[n] ? amountAsTyped(Math.abs(worth[n]!), currency) : '')}
                    label={extra.minus ? `${label}, taken off` : `Amount of ${label}`}
                    currency={currency}
                    minus={extra.minus}
                    autoFocus={fresh === `extra ${extra.key}`}
                    onChange={(v) => changeExtra(extra.key, { amount: v })}
                    onFocus={keep}
                  />
                  <View style={s.remove}>
                    <Glyph name="close" label={`Remove ${label}`} track="Remove charge" size={18} ink={color.inkMuted} onPress={() => removeExtra(extra)} />
                  </View>
                </View>
              );
            })}
            {round !== 0 && (
              <View style={s.round}>
                <Text style={s.roundText}>Round off</Text>
                <Text style={[s.roundText, s.roundAmount]}>
                  {round < 0 ? '−' : ''}
                  {fmt(Math.abs(round))}
                </Text>
              </View>
            )}
            {scanned?.taxInside && !hasGst(slip) && <Text style={s.note}>GST is already in these prices.</Text>}
            {extras.length > 0 && <Text style={s.note}>Whoever had more pays more of these.</Text>}
            <View style={s.links}>
              {hasGst(slip) ? (
                <Link
                  icon="plus"
                  label="Add a charge"
                  onPress={() => addExtra(at, { key: nextExtra(bill), name: '', amount: gap > 0 ? amountAsTyped(gap, currency) : '', minus: false })}
                />
              ) : (
                <Link icon="plus" label="Add GST" onPress={() => addExtra(at, gstFor(nextExtra(bill), sum.slips[at]!))} />
              )}
              <Link
                icon="minus"
                label="Add a discount"
                onPress={() => addExtra(at, { key: nextExtra(bill), name: 'Discount', amount: gap < 0 ? amountAsTyped(-gap, currency) : '', minus: true })}
              />
            </View>
          </View>
        )}
      </View>
    );
  };

  /** Whether the totals go two to a row: only when everyone's name and amount fit in half of one. */
  const { width, fontScale } = useWindowDimensions();
  const half = (Math.min(width, layout.maxWidth) - 2 * (space.lg + 4) - 2 * space.lg - space.lg) / 2;
  const pairs = people.every((p) => (p.name.length * 8 + fmt(sum.each.get(p.id) ?? 0).length * 8.6) * fontScale + 24 <= half);

  // Android has no modal views: while a popup is up, the page is out of a screen reader's reach.
  const under = scan.popup && Platform.OS === 'android' ? 'no-hide-descendants' : 'auto';

  return (
    <View style={s.screen}>
      <View style={[s.top, { paddingTop: insets.top + space.sm }]} importantForAccessibility={under}>
        <Glyph name="back" label="Back to the expense" onPress={back} />
        <View style={{ flex: 1 }}>
          <Text style={s.title} accessibilityRole="header">
            Split by item
          </Text>
          <Text style={s.subtitle} numberOfLines={1}>
            {onName ? 'Tap who had what' : `${name.trim() || 'This expense'} · tap who had what`}
          </Text>
        </View>
        {scan.camera && <Glyph name="camera" label="Scan bill" weight={1.8} ink={color.accent} onPress={scan.camera.onPress} />}
      </View>

      <ScrollView
        ref={view}
        contentContainerStyle={s.body}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
        onLayout={keep}
        importantForAccessibility={under}
      >
        {onName && (
          <View style={{ gap: space.xs }}>
            <TextInput
              ref={nameField}
              style={s.input}
              value={name}
              onChangeText={onName}
              placeholder="What was it for?"
              placeholderTextColor={color.inkFaint}
              maxLength={200}
              accessibilityLabel="What was it for?"
              returnKeyType="done"
            />
            {unnamed && !name.trim() && (
              <Text style={[s.note, { color: color.danger }]} accessibilityRole="alert">
                Give it a name, then save.
              </Text>
            )}
          </View>
        )}

        {!many && checked(0)}

        {asksWho && (
          <View style={{ gap: space.sm }}>
            <Text style={s.label}>Who was there</Text>
            <View style={s.chips}>
              {members.map((m) => {
                const on = there.includes(m.id);
                return (
                  <Pressable
                    key={m.id}
                    onPress={() => edit((b) => setThere(b, m.id, there))}
                    accessibilityRole="checkbox"
                    accessibilityLabel={`${m.displayName} was there`}
                    aria-checked={on}
                    accessibilityState={{ checked: on }}
                    style={[s.chip, !on && s.chipOff]}
                  >
                    <Text style={[s.chipText, !on && s.chipTextOff]}>{m.displayName}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}

        {bill.slips.map(oneBill)}

        <View style={s.totals}>
          {people.map((p) => (
            <Total key={p.id} person={p} amount={fmt(sum.each.get(p.id) ?? 0)} half={pairs} />
          ))}
        </View>
      </ScrollView>

      {/* Steps aside while someone types: there's little enough room left over the keyboard. */}
      {!typing && (
        <View style={[s.footer, { paddingBottom: space.md + insets.bottom }]} importantForAccessibility={under}>
          {undo && (
            <View style={s.undo}>
              <Text style={[s.note, { flex: 1 }]} accessibilityLiveRegion="polite">
                {undo.said}
              </Text>
              <Pressable
                onPress={() => takeBack(undo)}
                accessibilityRole="button"
                hitSlop={{ left: space.md, right: space.md }}
                style={({ pressed }) => [s.undoButton, pressed && { opacity: 0.6 }]}
              >
                <Text style={s.linkText}>Undo</Text>
              </Pressable>
            </View>
          )}
          {error && <ErrorState message={error} />}
          <Text style={[s.note, left.tone === 'wrong' && { color: color.danger }]} accessibilityLiveRegion={undo ? 'none' : 'polite'}>
            {left.text}
          </Text>
          <View style={s.buttons}>
            {everyoneHad && (
              <View style={s.button}>
                <Pill
                  label={everyoneHad}
                  disabled={sum.nobody.length === 0}
                  onPress={() => {
                    const rest = new Set(sum.nobody.map((i) => i.key));
                    const [first] = sum.nobody;
                    editWithUndo(
                      `Everyone had ${rest.size === 1 && first ? labelOf(items, first) : `those ${rest.size}`}. Tap whoever didn’t.`,
                      (b) => withItems(b, (i) => [rest.has(i.key) ? { ...i, who: [...new Set([...i.who, ...there])] } : i]),
                      everyoneHad
                    );
                  }}
                />
              </View>
            )}
            <View style={s.button}>
              <Pill
                label={sum.lines > 0 && sum.total > 0 ? `Save ${fmt(sum.total)}` : 'Save'}
                // Not the amount: that's theirs.
                track="Save"
                variant="primary"
                busy={busy}
                disabled={!split}
                onPress={save}
              />
            </View>
          </View>
        </View>
      )}
      <KeyboardBar />
      {scan.popup}
    </View>
  );
}

interface Person {
  id: string;
  name: string;
  /** A letter or two, for a chip. */
  short: string;
  me: boolean;
}

/** One thing on the bill: what it was, what it cost, and who had it. Drawn again only when it changes. */
const ItemRow = memo(function ItemRow({
  item,
  n,
  people,
  currency,
  alone,
  closes,
  open,
  fresh,
  onChange,
  onTap,
  onRemove,
  onApart,
  onOpen,
  onFocus,
}: {
  item: Item;
  n: number;
  people: readonly Person[];
  currency: string;
  /** The only line there is, which can't be taken away. */
  alone: boolean;
  /** There are too many people to show on every line at once: this one says who's on it until it's opened. */
  closes: boolean;
  open: boolean;
  /** Just added, with a price in it to check. */
  fresh: boolean;
  onChange: (key: number, patch: Partial<Item>) => void;
  onTap: (key: number, id: string) => void;
  onRemove: (key: number) => void;
  onApart: (key: number) => void;
  onOpen: (key: number) => void;
  onFocus: () => void;
}) {
  const color = useColors();
  const mode = useColorMode();
  const s = useStyles();
  const price = parseAmount(item.price, currency);
  const label = item.name.trim() || `Item ${n + 1}`;
  const who = people.filter((p) => item.who.includes(p.id));
  // One person had it all, and the price is beside its name.
  const each = price > 0 && who.length > 1 ? `${formatAmount(Math.floor(price / who.length), currency)} each` : '';
  const into = apartFor(item, currency, people.map((p) => p.id));

  const end =
    into > 1 ? (
      <Pressable
        onPress={() => onApart(item.key)}
        accessibilityRole="button"
        accessibilityLabel={`Split ${label} into ${into}`}
        hitSlop={{ left: space.sm }}
        style={({ pressed }) => [s.apart, pressed && { opacity: 0.6 }]}
      >
        <Text style={s.apartText}>Split into {into}</Text>
      </Pressable>
    ) : (
      <Text style={[s.each, !each && s.nobody]}>{each || (price > 0 && who.length === 0 && !closes ? 'Nobody yet' : '')}</Text>
    );

  return (
    <View style={s.item}>
      <View style={s.rowHead}>
        <TextInput
          style={[s.input, s.rowName]}
          value={item.name}
          onChangeText={(v) => onChange(item.key, { name: v })}
          placeholder={`Item ${n + 1}`}
          placeholderTextColor={color.inkFaint}
          accessibilityLabel={`Item ${n + 1}`}
          onFocus={onFocus}
        />
        <PriceField
          value={item.price}
          label={`Price of ${label}`}
          currency={currency}
          autoFocus={fresh}
          onChange={(v) => onChange(item.key, { price: v })}
          onFocus={onFocus}
        />
        {!alone && (
          <View style={s.remove}>
            <Glyph name="close" label={`Remove ${label}`} track="Remove item" size={18} ink={color.inkMuted} onPress={() => onRemove(item.key)} />
          </View>
        )}
      </View>
      {closes && (
        <View style={s.closed}>
          <Pressable
            onPress={() => onOpen(item.key)}
            accessibilityRole="button"
            accessibilityLabel={`Who had ${label}: ${whoLine(who.map((p) => p.name), people.length)}`}
            accessibilityState={{ expanded: open }}
            aria-expanded={open}
            style={s.closedWho}
          >
            <View style={s.chevron}>
              <Glyph name={open ? 'chevronUp' : 'chevronDown'} size={18} ink={color.inkMuted} />
            </View>
            <Text style={[s.closedText, who.length === 0 && { color: color.inkMuted }]} numberOfLines={1}>
              {whoLine(who.map((p) => p.name), people.length)}
            </Text>
          </Pressable>
          {end}
        </View>
      )}
      {(!closes || open) && (
        <View style={s.who}>
          {people.map((p) => {
            const on = item.who.includes(p.id);
            const face = p.me ? { bg: color.accentWash, ink: color.accent } : faceFor(p.name, mode);
            return (
              <Pressable
                key={p.id}
                onPress={() => onTap(item.key, p.id)}
                accessibilityRole="checkbox"
                accessibilityLabel={`${p.name} had ${label}`}
                aria-checked={on}
                accessibilityState={{ checked: on }}
                style={[s.whoChip, on && { backgroundColor: face.bg, borderColor: face.ink, borderWidth: 2 }]}
              >
                <Text style={[s.whoInitial, on && { color: face.ink }]} maxFontSizeMultiplier={1.3}>
                  {p.short}
                </Text>
              </Pressable>
            );
          })}
          {!closes && end}
        </View>
      )}
    </View>
  );
});

/** An amount to type, in the group's currency. A tap selects what's there, so typing puts it right rather than adding to it. */
function PriceField({
  value,
  label,
  currency,
  minus,
  autoFocus,
  onChange,
  onFocus,
}: {
  value: string;
  label: string;
  currency: string;
  minus?: boolean;
  autoFocus?: boolean;
  onChange: (value: string) => void;
  onFocus: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  const sats = isBitcoin(currency);
  const { fontScale } = useWindowDimensions();
  // Room for a lakh with paise, where there is one, in the size the phone's text is, up to where there'd be none for the name.
  const width = Math.round((value.length > 7 ? 108 : 88) * Math.min(2, Math.max(1, fontScale)));
  return (
    <View style={s.price}>
      {!sats && (
        <Text style={[s.affix, s.sign]} numberOfLines={1}>{`${minus ? '−' : ''}${currencySign(currency)}`}</Text>
      )}
      <TextInput
        style={[s.priceField, { width }]}
        value={value}
        onChangeText={onChange}
        placeholder="0"
        placeholderTextColor={color.inkFaint}
        keyboardType={sats ? 'number-pad' : 'decimal-pad'}
        selectTextOnFocus
        autoFocus={autoFocus}
        onFocus={(e) => {
          keepSelectedOnWeb(e);
          onFocus();
        }}
        accessibilityLabel={label}
      />
      {sats && <Text style={s.affix}>sats</Text>}
    </View>
  );
}

function Link({ icon, label, onPress }: { icon: 'plus' | 'minus' | 'photo'; label: string; onPress: () => void }) {
  const color = useColors();
  const s = useStyles();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [s.link, pressed && { opacity: 0.6 }]}>
      <Glyph name={icon} ink={color.accent} size={18} weight={2.4} />
      <Text style={s.linkText}>{label}</Text>
    </Pressable>
  );
}

function Total({ person, amount, half }: { person: Person; amount: string; half: boolean }) {
  const color = useColors();
  const mode = useColorMode();
  const s = useStyles();
  return (
    <View style={[s.total, half && s.totalHalf]}>
      <View style={s.totalName}>
        <View style={[s.dot, { backgroundColor: person.me ? color.accent : faceFor(person.name, mode).ink }]} />
        <Text style={s.totalText} numberOfLines={1}>
          {person.name}
        </Text>
      </View>
      <Text style={s.totalAmount}>{amount}</Text>
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  screen: { flex: 1, backgroundColor: color.paper },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingLeft: space.sm, paddingRight: space.md },
  title: { fontSize: 17, fontWeight: '700', color: color.ink },
  subtitle: { fontSize: 12, color: color.inkMuted },
  body: { paddingHorizontal: space.lg + 4, paddingTop: space.sm, paddingBottom: space.xl, gap: space.lg },
  note: { fontSize: 13, lineHeight: 18, color: color.inkMuted },
  label: { fontSize: 13, fontWeight: '500', color: color.inkMuted },
  check: { flexDirection: 'row', alignItems: 'center', gap: space.xs + 2 },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.md,
    paddingHorizontal: space.md + 2,
    paddingVertical: 0,
    ...type.body,
    // One line, so no line height: Android would sit the text low in the field.
    lineHeight: undefined,
    color: color.ink,
    backgroundColor: color.surface,
  },

  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.surface,
  },
  chipOff: { borderColor: color.line, backgroundColor: 'transparent' },
  chipText: { fontSize: 14, fontWeight: '500', color: color.ink },
  chipTextOff: { fontWeight: '400', color: color.inkFaint, textDecorationLine: 'line-through' },

  slip: { gap: space.lg },
  slipHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  slipName: { flex: 1, fontSize: 16, fontWeight: '700', color: color.ink },

  item: { gap: space.sm, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  rowName: { flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: space.md - 2 },
  // A full-size target, with its × at the edge of the page: the room beside it is the name's.
  remove: { marginRight: -space.md },
  price: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  affix: { fontSize: 13, color: color.inkMuted },
  // Room for a discount's minus on every line, so the names all end at the same place.
  sign: { minWidth: 18, textAlign: 'right' },
  priceField: {
    minHeight: 40,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.sm + 2,
    paddingHorizontal: space.sm,
    paddingVertical: 0,
    ...type.amountMd,
    fontSize: 15,
    textAlign: 'right',
    color: color.ink,
    backgroundColor: color.surface,
  },
  who: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  whoChip: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  whoInitial: { fontSize: 14, fontWeight: '600', color: color.inkMuted },
  each: { ...type.amountSm, marginLeft: 'auto', fontSize: 12, color: color.inkMuted },
  nobody: { fontFamily: undefined },
  apart: { marginLeft: 'auto', minHeight: 44, justifyContent: 'center' },
  apartText: { fontSize: 13, fontWeight: '600', color: color.accent },
  closed: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  closedWho: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space.xs },
  // Names that don't fit are cut, and in a browser it would give up its room for them first.
  chevron: { flexShrink: 0 },
  closedText: { flexShrink: 1, fontSize: 14, color: color.ink },

  link: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 48 },
  linkText: { fontSize: 15, fontWeight: '600', color: color.accent },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xl },
  round: { flexDirection: 'row', justifyContent: 'space-between', minHeight: 28, alignItems: 'center', paddingLeft: space.md - 1, paddingRight: 44 - space.md + space.sm + space.sm + 1 },
  roundText: { fontSize: 14, color: color.inkMuted },
  roundAmount: { ...type.amountSm, fontSize: 14 },

  totals: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    rowGap: 6,
    columnGap: space.lg + 4,
    backgroundColor: color.surface,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    ...shadow,
  },
  totalHalf: { width: '44%' },
  total: { width: '100%', flexGrow: 1, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  totalName: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  dot: { width: 10, height: 10, borderRadius: radius.pill },
  totalText: { fontSize: 14, color: color.ink, flexShrink: 1 },
  totalAmount: { ...type.amountSm, fontSize: 14, color: color.ink },

  footer: {
    gap: space.sm,
    paddingHorizontal: space.lg + 4,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    backgroundColor: color.paper,
  },
  undo: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  undoButton: { minHeight: 44, justifyContent: 'center' },
  buttons: { flexDirection: 'row', gap: space.sm },
  // The width is shared by what each says, and not in halves: on a narrow phone the longer one would be on two lines.
  button: { flexGrow: 1, flexShrink: 1 },
}));

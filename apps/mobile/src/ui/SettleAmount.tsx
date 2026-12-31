/**
 * How much of a debt is being paid: all of it, which is where it starts, or
 * part of it, typed in. Settle up asks this above the ways to pay, so Pay by
 * UPI, an invoice and Mark as settled are all for what was chosen here. Mark
 * as settled asks it on its own too, everywhere else it is offered
 * (MarkSettledForm), and so does each way to pay on the group's shared page
 * (GroupGuestScreen). Whatever isn't paid stays owed, to be paid later the
 * same way.
 *
 * Whoever paid in another currency than the group's says so from the sign
 * beside the amount (PaidIn.tsx), where the debt is only being marked settled:
 * it's shown and typed in that, at the day's rate, and what it was paid in is
 * kept with it. What's owed goes down in the group's currency all the same.
 *
 * A part is more than nothing and no more than is owed. The server holds to
 * the same (checkSettlement), so what it would refuse is said here first.
 */

import React, { useState } from 'react';
import { Text, TextInput, View } from 'react-native';

import {
  convertForeign,
  currencySign,
  formatAmount,
  isBitcoin,
  parseAmount,
  payInstead,
  type ForeignAmount,
} from '@sattle/core';
import { currencyName } from './CurrencyPicker';
import { Ambient, useHeroSize } from './Hero';
import { Converted, PaidInPicker, PaidInSign, usePaidIn, type PaidIn } from './PaidIn';
import { Button, Segmented } from './primitives';
import { makeStyles, space, textSize, type, useColors } from './theme';

export interface AmountChoice {
  /** What's owed: all of it is the choice it starts on. */
  owed: number;
  currency: string;
  part: boolean;
  setPart: (part: boolean) => void;
  /** The part, as typed. */
  text: string;
  setText: (text: string) => void;
  /** The most that can be typed, in what it's being typed in. Null while there's no rate for that. */
  most: number | null;
  /**
   * What would be settled, in the group's currency, or null while it can't be: nothing typed yet, more
   * than is owed, or no rate for what it's paid in.
   */
  amount: number | null;
  /** What was paid for that, when it's in another currency. */
  original?: ForeignAmount;
  /** Left out where what it's paid in isn't asked. */
  paidIn?: PaidIn;
  /** Back to all of it, with nothing typed. */
  reset: () => void;
}

export function useAmountChoice(owed: number, currency: string, paidIn?: PaidIn): AmountChoice {
  const [part, setPart] = useState(false);
  const [text, setText] = useState('');
  const reset = () => {
    setPart(false);
    setText('');
  };
  const common = { owed, currency, part, setPart, text, setText, reset, paidIn };

  if (!paidIn || paidIn.currency === currency) {
    const typed = parseAmount(text, currency);
    return { ...common, most: owed, amount: !part ? owed : typed > 0 && typed <= owed ? typed : null };
  }
  if (typeof paidIn.rate !== 'number') return { ...common, most: null, amount: null };
  const all = payInstead(owed, paidIn.currency, paidIn.rate);
  const typed = parseAmount(text, paidIn.currency);
  // Typed in full, it's all of the debt, whichever way the rounding goes.
  if (!part || typed === all.amount) return { ...common, most: all.amount, amount: owed, original: all };
  const original = { ...all, amount: typed };
  const amount = convertForeign(original);
  return typed < all.amount && amount > 0
    ? { ...common, most: all.amount, amount, original }
    : { ...common, most: all.amount, amount: null };
}

/** How much of a hero's light is behind the amount: there's no card in front of it here. */
export const LIT = 0.3;

const WAYS = [
  { value: 'all', label: 'All of it' },
  { value: 'part', label: 'Part of it' },
] as const;

/** All of it, or a part typed in, with what that leaves owed. */
export function SettleAmount({
  choice,
  comesTo,
}: {
  choice: AmountChoice;
  /** Under an amount in the group's own currency: what it comes to in the one it has to be paid in. */
  comesTo?: React.ReactNode;
}) {
  const color = useColors();
  const s = useStyles();
  const { owed, currency, part, text, most, paidIn } = choice;
  const [picking, setPicking] = useState(false);
  /** What it's shown and typed in. */
  const shown = paidIn?.currency ?? currency;
  const foreign = shown !== currency;
  const sats = isBitcoin(shown);
  const typed = parseAmount(text, shown);
  const over = part && most !== null && typed > most;
  const line =
    !part || most === null
      ? null
      : typed <= 0
        ? `Up to ${formatAmount(most, shown)}.`
        : over
          ? `That’s more than the ${formatAmount(most, shown)} owed.`
          : choice.amount === owed
            ? 'That’s all of it.'
            : choice.amount !== null && `The other ${formatAmount(owed - choice.amount, currency)} stays owed.`;
  // What's either side of it where there's least room, in a debt's card on the group's link.
  const sizeOf = useHeroSize(5 * space.xl);
  // With another to pick, the sign stands apart from the amount, as a button.
  const pick = paidIn && paidIn.options.length > 1 ? () => setPicking(true) : undefined;
  const sign = <PaidInSign currency={shown} text={sats ? 'sats' : undefined} style={s.sign} onPress={pick} />;

  return (
    <View style={s.wrap}>
      <Segmented options={WAYS} value={part ? 'part' : 'all'} onChange={(v) => choice.setPart(v === 'part')} />
      {part ? (
        <View style={s.amountRow}>
          <Ambient strength={LIT} />
          {!sats && sign}
          <TextInput
            style={s.input}
            value={text}
            onChangeText={choice.setText}
            placeholder="0"
            // Faint ink isn’t dark enough on the light behind it.
            placeholderTextColor={color.inkMuted}
            keyboardType={sats ? 'number-pad' : 'decimal-pad'}
            accessibilityLabel={`How much, in ${sats ? 'sats' : currencyName(shown).toLowerCase()}`}
            autoFocus
          />
          {sats && sign}
        </View>
      ) : pick ? (
        <View style={s.amountRow}>
          <Ambient strength={LIT} />
          {!sats && sign}
          {most !== null && (
            <Text style={[s.amount, { fontSize: sizeOf(formatAmount(most, shown)) }]} accessibilityLabel={formatAmount(most, shown)}>
              {withoutSign(most, shown)}
            </Text>
          )}
          {sats && sign}
        </View>
      ) : (
        <View style={s.amountRow}>
          <Ambient strength={LIT} />
          <Text style={[s.amount, { fontSize: sizeOf(formatAmount(owed, currency)) }]}>{formatAmount(owed, currency)}</Text>
        </View>
      )}
      {!foreign && comesTo}
      {foreign && (
        <Converted
          from={shown}
          to={currency}
          rate={paidIn?.rate ?? 'asking'}
          amount={choice.amount === null ? null : formatAmount(choice.amount, currency)}
          onRetry={() => paidIn?.retry()}
        />
      )}
      {line && <Text style={[s.line, over && s.over]}>{line}</Text>}
      {paidIn && (
        <PaidInPicker
          visible={picking}
          options={paidIn.options}
          value={shown}
          onPick={(c) => {
            setPicking(false);
            // What was typed was in the other one.
            if (c !== shown) choice.setText('');
            paidIn.pick(c);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </View>
  );
}

const withoutSign = (minor: number, currency: string) =>
  formatAmount(minor, currency).replace(isBitcoin(currency) ? / sats?$/ : currencySign(currency), '').trim();

/**
 * Mark as settled, asking how much first. For a debt settled outside the app, all of it or part
 * of it, wherever that's offered on its own: under a debt on the group's Settle up tab, and on the sheet when
 * there's nowhere to pay the person (where there is, the amount above the ways to pay covers it).
 */
export function MarkSettledForm({
  question,
  owed,
  currency,
  note,
  busy,
  error,
  onSettle,
  onCancel,
  cancelLabel = 'Cancel',
}: {
  /** "How much did Yash pay you?": the sheet's title. */
  question: string;
  owed: number;
  currency: string;
  /** Said under the amount, before the button. */
  note?: string;
  busy?: boolean;
  error?: string | null;
  onSettle: (amount: number, original?: ForeignAmount) => void;
  onCancel: () => void;
  cancelLabel?: string;
}) {
  const s = useStyles();
  const choice = useAmountChoice(owed, currency, usePaidIn(currency));
  return (
    <View style={s.sheet}>
      <Text style={s.title} accessibilityRole="header">
        {question}
      </Text>
      <SettleAmount choice={choice} />
      {note && <Text style={s.note}>{note}</Text>}
      {error && <Text style={s.error}>{error}</Text>}
      <Button
        label="Mark as settled"
        variant="primary"
        busy={busy}
        disabled={choice.amount === null}
        onPress={() => choice.amount !== null && onSettle(choice.amount, choice.original)}
      />
      <Button label={cancelLabel} variant="quiet" disabled={busy} onPress={onCancel} />
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.xs, marginBottom: space.md },
  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, minHeight: 64 },
  amount: { ...type.amountLg, color: color.ink },
  sign: { ...type.title, color: color.inkMuted },
  input: {
    minWidth: 80,
    maxWidth: 240,
    // In a browser an input is otherwise under the light behind it.
    position: 'relative',
    fontSize: textSize.hero,
    fontWeight: '600',
    letterSpacing: -1,
    fontFamily: type.amountLg.fontFamily,
    fontVariant: type.amountLg.fontVariant,
    color: color.ink,
    textAlign: 'center',
    paddingVertical: space.xs,
  },
  line: { ...type.caption, color: color.inkMuted, textAlign: 'center' },
  over: { color: color.danger },

  sheet: { padding: space.xl, gap: space.sm, backgroundColor: color.surface },
  title: { ...type.title, color: color.ink, marginBottom: space.sm },
  note: { ...type.caption, color: color.inkMuted, marginBottom: space.sm },
  error: { ...type.caption, color: color.danger, marginBottom: space.sm },
}));

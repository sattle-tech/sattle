/**
 * How much of a debt is being paid: all of it, which is where it starts, or
 * part of it, typed in. Settle up asks this above the ways to pay, so Pay by
 * UPI, an invoice and Mark as settled are all for what was chosen here. Mark
 * as settled asks it on its own too, everywhere else it is offered
 * (MarkSettledForm), and so does each way to pay on the group's shared page
 * (GroupGuestScreen). Whatever isn't paid stays owed, to be paid later the
 * same way.
 *
 * A part is more than nothing and no more than is owed. The server holds to
 * the same (checkSettlement), so what it would refuse is said here first.
 */

import React, { useState } from 'react';
import { Text, TextInput, View } from 'react-native';

import { currencySign, formatAmount, isBitcoin, parseAmount } from '@sattle/core';
import { currencyName } from './CurrencyPicker';
import { Button, Segmented } from './primitives';
import { makeStyles, space, type, useColors } from './theme';

export interface AmountChoice {
  /** What's owed: all of it is the choice it starts on. */
  owed: number;
  currency: string;
  part: boolean;
  setPart: (part: boolean) => void;
  /** The part, as typed. */
  text: string;
  setText: (text: string) => void;
  /** What would be paid, or null while the part typed in can't be: nothing yet, or more than is owed. */
  amount: number | null;
  /** Back to all of it, with nothing typed. */
  reset: () => void;
}

export function useAmountChoice(owed: number, currency: string): AmountChoice {
  const [part, setPart] = useState(false);
  const [text, setText] = useState('');
  const typed = parseAmount(text, currency);
  const amount = !part ? owed : typed > 0 && typed <= owed ? typed : null;
  const reset = () => {
    setPart(false);
    setText('');
  };
  return { owed, currency, part, setPart, text, setText, amount, reset };
}

const WAYS = [
  { value: 'all', label: 'All of it' },
  { value: 'part', label: 'Part of it' },
] as const;

/** All of it, or a part typed in, with what that leaves owed. */
export function SettleAmount({ choice }: { choice: AmountChoice }) {
  const color = useColors();
  const s = useStyles();
  const { owed, currency, part, text } = choice;
  const sats = isBitcoin(currency);
  const fmt = (minor: number) => formatAmount(minor, currency);
  const typed = parseAmount(text, currency);
  const over = part && typed > owed;
  const line = !part
    ? null
    : typed <= 0
      ? `Up to ${fmt(owed)}.`
      : over
        ? `That’s more than the ${fmt(owed)} owed.`
        : typed === owed
          ? 'That’s all of it.'
          : `The other ${fmt(owed - typed)} stays owed.`;

  return (
    <View style={s.wrap}>
      <Segmented options={WAYS} value={part ? 'part' : 'all'} onChange={(v) => choice.setPart(v === 'part')} />
      {part ? (
        <View style={s.amountRow}>
          {!sats && <Text style={s.sign}>{currencySign(currency)}</Text>}
          <TextInput
            style={s.input}
            value={text}
            onChangeText={choice.setText}
            placeholder="0"
            placeholderTextColor={color.inkFaint}
            keyboardType={sats ? 'number-pad' : 'decimal-pad'}
            accessibilityLabel={`How much, in ${sats ? 'sats' : currencyName(currency).toLowerCase()}`}
            autoFocus
          />
          {sats && <Text style={s.sign}>sats</Text>}
        </View>
      ) : (
        <View style={s.amountRow}>
          <Text style={s.amount}>{fmt(owed)}</Text>
        </View>
      )}
      {line && <Text style={[s.line, over && s.over]}>{line}</Text>}
    </View>
  );
}

/**
 * Mark as settled, asking how much first. For a debt settled outside the app, all of it or part
 * of it, wherever that's offered on its own: under a debt in Who pays whom, and on Settle up when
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
  children,
}: {
  /** "How much did Yash pay you?": the sheet's title. */
  question: string;
  owed: number;
  currency: string;
  /** Said under the amount, before the button. */
  note?: string;
  busy?: boolean;
  error?: string | null;
  onSettle: (amount: number) => void;
  onCancel: () => void;
  cancelLabel?: string;
  /** Something else to do about the debt, between the two buttons. */
  children?: React.ReactNode;
}) {
  const s = useStyles();
  const choice = useAmountChoice(owed, currency);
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
        onPress={() => choice.amount !== null && onSettle(choice.amount)}
      />
      {children}
      <Button label={cancelLabel} variant="quiet" disabled={busy} onPress={onCancel} />
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.xs, marginBottom: space.md },
  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, minHeight: 64 },
  amount: { ...type.amountLg, color: color.ink },
  sign: { fontSize: 28, fontWeight: '600', color: color.inkMuted },
  input: {
    minWidth: 80,
    maxWidth: 240,
    fontSize: 34,
    fontWeight: '600',
    letterSpacing: -0.5,
    fontFamily: type.amountLg.fontFamily,
    fontVariant: type.amountLg.fontVariant,
    color: color.ink,
    textAlign: 'center',
    paddingVertical: space.xs,
  },
  line: { ...type.caption, color: color.inkMuted, textAlign: 'center' },
  over: { color: color.danger },

  sheet: { padding: space.xl, gap: space.sm },
  title: { ...type.title, color: color.ink, marginBottom: space.sm },
  note: { ...type.caption, color: color.inkMuted, marginBottom: space.sm },
  error: { ...type.caption, color: color.danger, marginBottom: space.sm },
}));

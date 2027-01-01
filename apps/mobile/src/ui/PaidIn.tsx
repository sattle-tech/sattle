/**
 * Saying something was paid in another currency than its group's: an expense
 * (AddExpenseScreen), or a debt being marked settled (SettleAmount). The sign
 * beside the amount is a button, the currencies are picked from a dialog, and
 * what it comes to is under the amount with the rate.
 *
 * Only the currencies someone uses are offered, or on a group's page, which is
 * read by anyone, all of them. With nothing to pick, the sign is only a sign.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native';

import { currencySign, currencyWord, foreignCurrenciesFor, formatConversion, type ForeignAmount } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useCurrencyPrefs } from '../prefs/useCurrencyPrefs';
import { useClient } from '../react/SattleProvider';
import { currencyName } from './CurrencyPicker';
import { Dialog, Glyph, Pill } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';

/** What one whole unit of the currency picked is worth in the group's smallest unit. */
export type PaidInRate = number | 'asking' | 'failed';

export interface PaidIn {
  /** What it's paid in: the group's own currency until another is picked. */
  currency: string;
  /** The group's currency first, then the others they use, and the one it was paid in already. */
  options: string[];
  /** Null in the group's own, which needs none. */
  rate: PaidInRate | null;
  pick: (currency: string) => void;
  retry: () => void;
}

/**
 * `start` for something that was paid in another already: it keeps the rate it has. `offered` where
 * what can be picked doesn't go by what someone uses.
 */
export function usePaidIn(groupCurrency: string, start?: ForeignAmount, offered?: readonly string[]): PaidIn {
  const client = useClient();
  const { uses } = useCurrencyPrefs();
  const [currency, setCurrency] = useState(start?.currency ?? groupCurrency);
  const [rate, setRate] = useState<PaidInRate | null>(start?.rate ?? null);
  // Another may have been picked since one was asked for: only the last one's answer counts.
  const asked = useRef(0);
  const ask = (from: string) => {
    const mine = ++asked.current;
    if (from === groupCurrency) return setRate(null);
    setRate('asking');
    client.getConversionRate(from, groupCurrency).then(
      (r) => mine === asked.current && setRate(r.rate),
      () => mine === asked.current && setRate('failed')
    );
  };
  // What it's kept in can change while the form is up (FriendExpense). What was paid in that goes along with it, and
  // anything else needs another rate.
  const keptIn = useRef(groupCurrency);
  useEffect(() => {
    const was = keptIn.current;
    if (was === groupCurrency) return;
    keptIn.current = groupCurrency;
    const now = currency === was ? groupCurrency : currency;
    setCurrency(now);
    ask(now);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupCurrency]);
  return {
    currency,
    options: [groupCurrency, ...foreignCurrenciesFor(groupCurrency).filter((c) => (offered ?? uses).includes(c) || c === currency)],
    rate,
    pick: (next) => {
      if (next === currency) return;
      setCurrency(next);
      ask(next);
    },
    retry: () => ask(currency),
  };
}

/** What one whole unit of `from` is worth in the smallest of `to`, asked again each time there's a `from`. */
export function useRate(from: string | null, to: string): { rate: PaidInRate; retry: () => void } {
  const client = useClient();
  const [rate, setRate] = useState<PaidInRate>('asking');
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (from === null) return;
    let live = true;
    setRate('asking');
    client.getConversionRate(from, to).then(
      (r) => live && setRate(r.rate),
      () => live && setRate('failed')
    );
    return () => {
      live = false;
    };
  }, [client, from, to, tries]);
  return { rate, retry: () => setTries((n) => n + 1) };
}

/** The sign beside an amount. A button when there's another currency to pick. */
export function PaidInSign({
  currency,
  text = currencySign(currency),
  style,
  onPress,
}: {
  currency: string;
  text?: string;
  style: StyleProp<TextStyle>;
  onPress?: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  if (!onPress) return <Text style={style}>{text}</Text>;
  return (
    <Pressable
      onPress={() => {
        analytics.tap('Paid in', { control: 'button' });
        onPress();
      }}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={`Paid in ${currencyWord(currency)}. Change`}
      style={({ pressed }) => [s.sign, pressed && { opacity: 0.6 }]}
    >
      <Text style={style}>{text}</Text>
      <Glyph name="chevronDown" ink={color.inkMuted} size={16} />
    </Pressable>
  );
}

export function PaidInPicker({
  visible,
  options,
  value,
  onPick,
  onClose,
  onGone,
}: {
  visible: boolean;
  options: string[];
  value: string;
  onPick: (currency: string) => void;
  onClose: () => void;
  /** In a browser, once it's off the screen. A phone doesn't say when that is. */
  onGone?: () => void;
}) {
  const s = useStyles();
  return (
    <Dialog visible={visible} title="Paid in" onClose={onClose}>
      {Platform.OS === 'web' && onGone && <Gone then={onGone} />}
      <View style={s.chips}>
        {options.map((c) => {
          const on = c === value;
          return (
            <Pressable
              key={c}
              onPress={() => {
                analytics.tap('Paid in', { control: 'chip', currency: c });
                onPick(c);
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
  );
}

/**
 * In a dialog, for what waits until it's gone: a browser's keeps the cursor to itself while it closes,
 * and gives it back to whatever opened it as it goes. This is told after that.
 */
function Gone({ then }: { then: () => void }) {
  const latest = useRef(then);
  latest.current = then;
  useEffect(() => () => latest.current(), []);
  return null;
}

/** Under the amount: what it comes to in the group's currency, and the rate it was converted at. */
export function Converted({
  from,
  to,
  rate,
  amount,
  onRetry,
}: {
  from: string;
  to: string;
  rate: PaidInRate;
  /** As shown, or null while there's none to convert. */
  amount: string | null;
  onRetry: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  return (
    <View style={s.converted} accessibilityLiveRegion="polite">
      {typeof rate === 'number' ? (
        <>
          {amount && <Text style={s.convertedAmount}>{amount}</Text>}
          <Text style={s.note}>{formatConversion({ currency: from, rate }, to)}</Text>
        </>
      ) : rate === 'asking' ? (
        <Text style={s.note}>Getting today’s rate…</Text>
      ) : (
        <>
          <Text style={[s.note, { color: color.danger }]}>Couldn’t get today’s rate.</Text>
          <Pill label="Try again" onPress={onRetry} />
        </>
      )}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  sign: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44 },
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
  // Close under the amount it's of.
  converted: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: space.sm, marginTop: -space.sm },
  convertedAmount: { ...type.amountMd, fontSize: 15, color: color.ink },
  note: { fontSize: 13, lineHeight: 18, color: color.inkMuted },
}));

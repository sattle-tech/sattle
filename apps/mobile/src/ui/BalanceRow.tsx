/**
 * Where the user and a friend stand, as a row: someone on the Friends list,
 * or a group the two of them share on the friend's own page.
 *
 * What's owed is a line for each currency, said in words as well as colour,
 * since the colour alone doesn't tell everyone which way it goes. In a row,
 * when it all goes one way, the words are said once. Nothing owed is a tick,
 * once there has been something, and until then nothing at all. Debts both
 * ways that come to nothing are still debts, so theirs is an amount of zero.
 *
 * Rows sit in a RowCard, a line between them: on an iPhone it starts at the
 * name, as the system's lists draw it, and on Android it runs the whole way,
 * where a tap also ripples. At a large text size the amounts go under the
 * name, which would have no room beside them.
 */

import React from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { formatAmount } from '@sattle/core';
import type { Total } from '../data/friends';
import { IOS } from './glass';
import { Card, Glyph } from './primitives';
import { makeStyles, radius, space, type, useColorMode, useColors } from './theme';

/** From here on, text is too big for a name and an amount side by side. */
const LARGE_TEXT = 1.3;
export const useLargeText = () => useWindowDimensions().fontScale >= LARGE_TEXT;

const FACE = 40;

/** What a tap on a row looks like: a ripple on Android, a fill everywhere else. */
export function usePressed() {
  const color = useColors();
  const dark = useColorMode() === 'dark';
  return {
    android_ripple: { color: dark ? 'rgba(240,243,248,0.10)' : 'rgba(11,20,38,0.10)' },
    fill: (pressed: boolean) => (pressed && Platform.OS !== 'android' ? { backgroundColor: color.surfaceSunken } : null),
  };
}

const wordFor = (net: number) => (net > 0 ? 'owes you' : 'you owe');

export function Balances({
  totals,
  settled,
  on = 'row',
}: {
  totals: readonly Total[];
  /** Nothing is owed, and something has been: a tick. `said`, in words as well, as the Groups list has it. */
  settled: boolean | 'said';
  /** `row`: at its end. `under`: below the name, in one. `page`: large, at the top of the friend's page. */
  on?: 'row' | 'under' | 'page';
}) {
  const color = useColors();
  const s = useStyles();
  if (totals.length === 0) {
    if (!settled) return null;
    if (settled === 'said') {
      return (
        <View style={[s.square, on === 'under' && s.under]}>
          <Glyph name="check" ink={color.inkFaint} size={16} />
          <Text style={s.note}>All square</Text>
        </View>
      );
    }
    return (
      <View accessible accessibilityRole="image" accessibilityLabel="Settled">
        <Glyph name="check" ink={color.settled} size={20} />
      </View>
    );
  }
  const oneWay = totals.every((t) => t.net > 0) || totals.every((t) => t.net < 0);
  return (
    <View style={on === 'row' ? s.atEnd : on === 'under' ? s.under : undefined}>
      {totals.map(({ currency, net }, i) => {
        const tone = { color: net > 0 ? color.owed : net < 0 ? color.owe : color.settled };
        const word = net !== 0 && (i === 0 || !oneWay || on === 'page') ? wordFor(net) : null;
        const amount = formatAmount(Math.abs(net), currency);
        return on === 'page' ? (
          <Text key={currency} style={[s.pageWord, tone]}>
            {word && `${word[0]!.toUpperCase()}${word.slice(1)} `}
            <Text style={s.pageAmount}>{amount}</Text>
          </Text>
        ) : (
          <View key={currency} style={on === 'row' ? s.atEnd : undefined}>
            {word && <Text style={[s.word, i > 0 && s.wordNext, tone]}>{word}</Text>}
            <Text style={[s.amount, tone]}>{amount}</Text>
          </View>
        );
      })}
    </View>
  );
}

export function BalanceRow({
  face,
  name,
  note,
  totals,
  settled,
  last,
  onPress,
}: {
  /** A FriendFace or a GroupTile, 40 across. */
  face: React.ReactNode;
  name: string;
  /** Under the name, when there's something the name and the amounts don't say. */
  note?: React.ReactNode;
  totals: readonly Total[];
  settled: boolean | 'said';
  /** The last in its card, with no line under it. */
  last?: boolean;
  onPress?: () => void;
}) {
  const s = useStyles();
  const press = usePressed();
  /** The amounts go under the name, which would have no room beside them. */
  const under = useLargeText();
  const row = (
    <>
      {face}
      <View style={s.text}>
        <Text style={s.name} numberOfLines={under ? undefined : 2}>
          {name}
        </Text>
        {typeof note === 'string' ? <Text style={s.note}>{note}</Text> : note}
        {under && <Balances totals={totals} settled={settled} on="under" />}
      </View>
      {!under && <Balances totals={totals} settled={settled} />}
    </>
  );
  return (
    <View>
      {onPress ? (
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          android_ripple={press.android_ripple}
          style={({ pressed }) => [s.row, under && s.rowTop, press.fill(pressed)]}
        >
          {row}
        </Pressable>
      ) : (
        <View style={[s.row, under && s.rowTop]}>{row}</View>
      )}
      {!last && <RowLine />}
    </View>
  );
}

/** The line between two rows that start with a 40-point picture. */
export function RowLine() {
  return <View style={useStyles().line} />;
}

/** The card rows sit in. What a row draws as it's tapped is kept inside its corners. */
export function RowCard({ children }: { children: React.ReactNode }) {
  const s = useStyles();
  return (
    <Card style={{ padding: 0 }}>
      <View style={s.clip}>{children}</View>
    </Card>
  );
}

const useStyles = makeStyles((color) => ({
  clip: { borderRadius: radius.lg, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 72, paddingVertical: space.md, paddingHorizontal: space.lg },
  rowTop: { alignItems: 'flex-start' },
  text: { flex: 1, minWidth: 0 },
  name: { ...type.body, fontWeight: '500', color: color.ink },
  note: { ...type.caption, color: color.inkFaint, marginTop: 1 },
  line: IOS
    ? { height: StyleSheet.hairlineWidth, backgroundColor: color.line, marginLeft: space.lg + FACE + space.md, marginRight: space.lg }
    : { height: StyleSheet.hairlineWidth, backgroundColor: color.line },

  atEnd: { alignItems: 'flex-end' },
  under: { alignItems: 'flex-start', marginTop: space.xs },
  square: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  word: { ...type.caption },
  wordNext: { marginTop: space.xs },
  amount: { ...type.amountMd },

  pageWord: { fontSize: 15, fontWeight: '600' },
  pageAmount: { ...type.amountLg, fontSize: 26 },
}));

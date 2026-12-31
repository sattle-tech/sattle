/**
 * What's happened between the user and a friend, wherever it was, newest
 * first and a day at a time: each spend they were both in, with what it made
 * one of them owe the other, and each payment from one to the other.
 *
 * A group's own list says how each spend was split among everyone. Here it's
 * only ever these two, so a row says where it was instead, and nothing at all
 * for one that's just theirs. A spend somebody else paid is nothing between
 * them: it says who paid, and how much it was, quietly.
 */

import React, { startTransition, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { formatAmount } from '@sattle/core';
import type { ExpenseMark } from '../data/changes';
import { placeOf, type Between } from '../data/friends';
import { RowCard, RowLine, usePressed } from './BalanceRow';
import { dayLabel, markLine } from './GroupDetailScreen';
import { Glyph } from './primitives';
import { initialOf, makeStyles, space, type, useColors } from './theme';

/** Rows drawn before the rest of a long list, so the page is up at once. */
const FIRST_ROWS = 20;

export const BetweenList = React.memo(function BetweenList({
  lines,
  name,
  marks,
  onOpen,
}: {
  lines: readonly Between[];
  /** The friend's. */
  name: string;
  /** Spends this device has saved that the server hasn't confirmed yet, by id. */
  marks: ReadonlyMap<string, ExpenseMark>;
  onOpen: (line: Between) => void;
}) {
  const s = useStyles();
  const [whole, setWhole] = useState(lines.length <= FIRST_ROWS);
  useEffect(() => {
    if (whole) return;
    const t = setTimeout(() => startTransition(() => setWhole(true)), 0);
    return () => clearTimeout(t);
  }, [whole]);

  const days: Array<{ key: string; label: string; date: string; lines: Between[] }> = [];
  for (const line of whole ? lines : lines.slice(0, FIRST_ROWS)) {
    const key = new Date(line.at).toDateString();
    const last = days[days.length - 1];
    if (last?.key === key) last.lines.push(line);
    else days.push({ key, ...dayLabel(line.at), lines: [line] });
  }

  return (
    <View style={{ gap: space.lg }}>
      {days.map((day) => (
        <View key={day.key} style={{ gap: space.sm }}>
          <Text style={s.day}>
            {day.label}
            {day.date ? <Text style={s.date}> {day.date}</Text> : null}
          </Text>
          <RowCard>
            {day.lines.map((line, i) => (
              <Row
                key={line.id}
                line={line}
                name={name}
                mark={marks.get(line.id)}
                last={i === day.lines.length - 1}
                onPress={() => onOpen(line)}
              />
            ))}
          </RowCard>
        </View>
      ))}
    </View>
  );
});

function Row({
  line,
  name,
  mark,
  last,
  onPress,
}: {
  line: Between;
  name: string;
  mark: ExpenseMark | undefined;
  last: boolean;
  onPress: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  const press = usePressed();
  const { title, where, side } = line.kind === 'expense' ? spend(line) : payment(line, name);
  const under = markLine(mark) ?? where;
  const tone = side && { color: side.mine === null ? color.inkMuted : side.mine > 0 ? color.owed : color.owe };
  return (
    <View>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        android_ripple={press.android_ripple}
        style={({ pressed }) => [s.row, press.fill(pressed)]}
      >
        <View style={s.tile} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {line.kind === 'expense' ? (
            <Text allowFontScaling={false} style={s.letter}>
              {initialOf(title)}
            </Text>
          ) : (
            <Glyph name="check" ink={color.inkMuted} size={18} weight={2.4} />
          )}
        </View>
        <View style={s.text}>
          <Text style={s.title} numberOfLines={1}>
            {title}
          </Text>
          {under ? (
            <Text style={s.where} numberOfLines={1}>
              {under}
            </Text>
          ) : null}
        </View>
        {side && (
          <View style={s.side}>
            <Text style={[s.word, tone]} numberOfLines={1}>
              {side.word}
            </Text>
            <Text style={[s.amount, side.mine === null && s.quiet, tone]}>{side.amount}</Text>
          </View>
        )}
      </Pressable>
      {!last && <RowLine />}
    </View>
  );
}

/** What a row says: where it was, if that isn't between just the two of them, and at its end what it came to. */
interface Words {
  title: string;
  where: string | null;
  /** `mine`: the way it goes, as Between has it. Null when it's nothing between them. */
  side: { word: string; amount: string; mine: number | null } | null;
}

function spend({ expense, shared, mine }: Extract<Between, { kind: 'expense' }>): Words {
  const { group, members } = shared.snapshot;
  const fmt = (minor: number) => formatAmount(minor, group.currency);
  const payer = expense.paidByMemberId === shared.me.id ? 'you' : members.find((m) => m.id === expense.paidByMemberId)?.displayName;
  return {
    title: expense.description,
    where: group.pair ? null : group.name,
    side: mine
      ? { word: mine > 0 ? 'you lent' : 'you borrowed', amount: fmt(Math.abs(mine)), mine }
      : { word: `${payer ?? 'someone'} paid`, amount: fmt(expense.amount), mine: null },
  };
}

function payment({ shared, settlements, currency, mine }: Extract<Between, { kind: 'payment' }>, name: string): Words {
  // Marked as settled covers cash and a debt let go, so it doesn't say that anything was paid.
  const verb = settlements.every((st) => st.rail === 'manual') ? 'settled with' : 'paid';
  const places = shared.map((x) => x.snapshot.group);
  return {
    title: mine > 0 ? `${name} ${verb} you` : `You ${verb} ${name}`,
    // Each once: two can share a name, and whatever is between just the two of them is one place.
    where: places.every((g) => g.pair) ? null : [...new Set(places.map(placeOf))].join(', '),
    // Debts both ways that cancelled out: nothing changed hands.
    side: mine === 0 ? null : { word: mine > 0 ? 'you got' : 'you paid', amount: formatAmount(Math.abs(mine), currency), mine },
  };
}

const useStyles = makeStyles((color) => ({
  day: { fontSize: 13, fontWeight: '700', color: color.ink },
  date: { fontWeight: '400', color: color.inkFaint },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingVertical: space.md, paddingHorizontal: space.lg },
  tile: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: color.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  letter: { fontSize: 17, fontWeight: '700', color: color.inkMuted },
  text: { flex: 1, minWidth: 0, gap: 1 },
  title: { ...type.body, fontWeight: '500', color: color.ink },
  where: { ...type.caption, color: color.inkFaint },
  side: { alignItems: 'flex-end', maxWidth: '50%' },
  word: { ...type.caption },
  amount: { ...type.amountMd },
  quiet: { ...type.amountSm },
}));

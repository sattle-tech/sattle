/**
 * Where the user stands in all, at the top of Groups and of Friends: the one
 * number people open this kind of app to check, on the accent wash so it's
 * the first thing seen.
 *
 * Rupees and sats don't add up to one number, so someone with both gets one
 * each, side by side on Groups, whose own rows below say what's owed each way.
 * Friends has faces too: whoever it's with, beside the number when it all goes
 * one way, and beside what's owed each way, under it, when it goes both.
 */

import React from 'react';
import { Text, View } from 'react-native';

import { formatAmount } from '@sattle/core';
import { FriendFace } from './FriendFace';
import { Amount, Loading } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';

/** What's owed in one currency, in all. */
export interface Standing {
  currency: string;
  net: number;
  /** On Friends: with whom, and how much each way. */
  ways?: Ways;
}

interface Ways {
  owed: number;
  owe: number;
  /** Who owes the user, and whom the user owes, the most first. */
  from: readonly string[];
  to: readonly string[];
}

export function BalanceCard({
  label,
  standings,
  waiting,
  currency,
}: {
  label: string;
  standings: readonly Standing[];
  /** It isn't known yet. */
  waiting: boolean;
  /** What to say nothing in, while there's nothing owed in any. */
  currency: string;
}) {
  const color = useColors();
  const s = useStyles();
  return (
    <View style={s.card}>
      <Text style={s.label}>{label}</Text>
      {waiting ? (
        // Not "nothing to settle" before it's known that there isn't.
        <Loading lines={1} />
      ) : standings.length === 0 ? (
        <>
          <Text style={[s.big, { color: color.settled }]}>{formatAmount(0, currency)}</Text>
          <Text style={s.nothingYet}>Nothing to settle yet.</Text>
        </>
      ) : (
        <View style={standings.some((t) => t.ways) ? undefined : s.totals}>
          {standings.map(({ currency: kept, net, ways }, i) => (
            <View key={kept} style={ways ? [{ gap: space.xs }, i > 0 && s.next] : s.total}>
              <Text style={[s.direction, { color: net > 0 ? color.owed : net < 0 ? color.owe : color.inkMuted }]}>
                {net > 0 ? 'You’re owed' : net < 0 ? 'You owe' : 'All square'}
              </Text>
              <View style={s.number}>
                {net !== 0 && <Amount minor={net} currency={kept} size="lg" net />}
                {ways && !both(ways) && <Faces names={[...ways.from, ...ways.to]} />}
              </View>
              {ways && both(ways) && <BothWays ways={ways} currency={kept} />}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const both = (w: Ways) => w.from.length > 0 && w.to.length > 0;

/** What's owed each way and with whom, when it goes both: a line shared between the two as the money is, and one for each. */
function BothWays({ ways: { owed, owe, from, to }, currency }: { ways: Ways; currency: string }) {
  const color = useColors();
  const s = useStyles();
  const ways = [
    { word: 'Owed to you', amount: owed, who: from, ink: color.owed },
    { word: 'You owe', amount: owe, who: to, ink: color.owe },
  ];
  return (
    <View style={s.ways}>
      <View style={s.bar}>
        {ways.map((way) => (
          // Never too thin to see, however little of it there is.
          <View key={way.word} style={[s.part, { flexGrow: way.amount, backgroundColor: way.ink }]} />
        ))}
      </View>
      {ways.map((way) => (
        <View key={way.word} style={s.way}>
          <Text style={s.wayWord}>{way.word}</Text>
          <Faces names={way.who} />
          <Text style={[s.wayAmount, { color: way.ink }]}>{formatAmount(way.amount, currency)}</Text>
        </View>
      ))}
    </View>
  );
}

const FACE = 28;
/** How many fit beside the word and the amount on the narrowest phone. */
const MOST = 4;

/** A few people, each over the edge of the one before. */
function Faces({ names }: { names: readonly string[] }) {
  const s = useStyles();
  if (names.length === 0) return null;
  // The last place says how many more there are, so it's never taken to say there's one.
  const shown = names.length > MOST ? names.slice(0, MOST - 1) : names;
  return (
    <View style={s.faces} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {shown.map((name, i) => (
        <View key={i} style={[s.face, i > 0 && s.over]}>
          <FriendFace name={name} size={FACE} />
        </View>
      ))}
      {names.length > shown.length && (
        <View style={[s.face, s.over]}>
          <View style={s.more}>
            <Text allowFontScaling={false} style={s.moreText}>
              +{names.length - shown.length}
            </Text>
          </View>
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  // The one thing on the screen that should stand out: the wash with a 2px accent edge.
  card: {
    backgroundColor: color.accentWash,
    borderWidth: 2,
    borderColor: color.accent,
    borderRadius: radius.lg + 2,
    padding: space.lg + 2,
    gap: space.xs,
  },
  label: { ...type.label, color: color.inkMuted },
  next: { marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: color.line },
  direction: { ...type.heading },
  big: { ...type.amountLg },
  nothingYet: { ...type.body, fontWeight: '600', color: color.ink },
  // Each as wide as its own amount: ones too long to share a line go under each other, and one
  // too long for the card wraps inside it.
  totals: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xxl, rowGap: space.md },
  total: { flexShrink: 1, gap: space.xs },
  number: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md },
  ways: { gap: space.xs, marginTop: space.xs },
  bar: { flexDirection: 'row', gap: 3, height: 6, marginBottom: space.xs },
  part: { flexShrink: 0, flexBasis: 0, minWidth: 8, borderRadius: radius.pill },
  // At a large text size, what doesn't fit goes on to the next line.
  way: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.sm, minHeight: FACE + 4 },
  wayWord: { ...type.label, color: color.inkMuted, minWidth: 78 },
  wayAmount: { ...type.amountMd, marginLeft: 'auto' },
  faces: { flexDirection: 'row' },
  // The wash shows between one face and the next.
  face: { borderWidth: 2, borderColor: color.accentWash, borderRadius: radius.pill },
  over: { marginLeft: -10 },
  more: { width: FACE, height: FACE, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.surface },
  moreText: { fontSize: 11, fontWeight: '600', color: color.inkMuted },
}));

/**
 * A group's stats, from the button beside its name: what was spent and by
 * whom, when, on what, and how much of it is settled. All of the group's
 * time, or one month of it, once it has been going for more than one.
 *
 * Top to bottom, in the order people ask: how much, and how much of it was
 * mine; who paid and whose share is what, with everything about one person a
 * tap away; when; on what; the few things that stand out; and what's been
 * paid back. A card with nothing to say isn't there: a dinner for two has
 * three of them, and a flat of two years has them all.
 *
 * The numbers are all worked out on the phone (data/stats.ts), from what the
 * app already has of the group, so it opens at once and works offline.
 *
 * Every bar is in the group's own colour, as its cover is. It says how much
 * and never who or whether that's good: names, amounts and shares are written
 * beside the bars, in ink.
 *
 * The first time a device opens one, a short tour points at what there is to
 * tap: Paid or Share, a person, and a column.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { formatAmount, formatFiat, isHeldBy } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { groupStatsOf, monthsOf, percent, periodLabel, type Bucket, type GroupStats, type Most, type Period, type PersonStats, type Way } from '../data/stats';
import { KEEP_CURRENT_MS, useGroupSnapshot, useKeepCurrent, useView } from '../data/useAppData';
import { Coachmarks, type Coachmark } from './Coachmarks';
import { Hero, HERO_INSET, heroInk, Pane, useHeroSize } from './Hero';
import { count } from './GroupDetailScreen';
import { Avatar, BreakdownRow, Card, ErrorState, Glyph, Loading, Screen, Segmented, useScroller, type GlyphName } from './primitives';
import { barFor, coverFor, makeStyles, radius, shadow, space, textSize, type, useColorMode, useColors } from './theme';
import { markTipSeen, useOnce } from './tips';
import { OnTop } from './TopLayer';

export interface StatsScreenProps {
  groupId: string;
  onBack: () => void;
}

type NameOf = (memberId: string) => string;
type Fmt = (minor: number) => string;
/** Something the tour points at. */
type Spot = React.RefObject<React.ComponentRef<typeof View> | null>;

/** How many things are listed under What it went on before the rest are asked for. */
const THINGS = 5;

export function StatsScreen({ groupId, onBack }: StatsScreenProps) {
  useScreenView('Stats', { groupId });
  const s = useStyles();
  const mode = useColorMode();
  const view = useView();
  const snap = useGroupSnapshot(groupId);
  useKeepCurrent(KEEP_CURRENT_MS, groupId);
  const [picked, setPeriod] = useState<Period>('all');

  const months = useMemo(() => (snap ? monthsOf(snap.expenses) : []), [snap]);
  // The month being looked at can go, with its last expense.
  const period = months.length > 1 && months.includes(picked) ? picked : 'all';
  const stats = useMemo(() => snap && groupStatsOf(snap, period), [snap, period]);

  // They've found them, so there's no need to be told where they are.
  useEffect(() => markTipSeen('statsButton'), []);
  const once = useOnce('statsTour', Boolean(stats?.count));
  const tour = once.up && Boolean(stats?.count);
  const [step, setStep] = useState(0);
  const scroller = useScroller();
  const measureSpot: Spot = useRef(null);
  const personSpot: Spot = useRef(null);
  const columnsSpot: Spot = useRef(null);

  if (!snap || !stats) {
    return (
      <Screen title="Stats" onBack={onBack}>
        {view ? (
          <ErrorState message="This group isn’t here any more. It was deleted, or you left it on another device." />
        ) : (
          <Loading lines={4} />
        )}
      </Screen>
    );
  }

  const { name, currency } = snap.group;
  const fmt: Fmt = (minor) => formatAmount(minor, currency);
  const mine = snap.members.find((m) => view && isHeldBy(m, view.user.id));
  const me = mine?.id ?? null;
  const nameOf: NameOf = (id) => (id === me ? 'You' : (snap.members.find((m) => m.id === id)?.displayName ?? 'Someone'));
  const bar = barFor(name, mode);
  const when = Boolean(stats.overTime || stats.weekdays);
  const steps: Coachmark[] = [
    { key: 'measure', target: measureSpot, title: 'Who paid, or whose share', body: 'Switch between the two here.', pad: 4, radius: 16 },
    { key: 'person', target: personSpot, title: 'Tap a person', body: 'What they paid, owe and get back.', pad: 0, radius: 12 },
    ...(when ? [{ key: 'columns', target: columnsSpot, title: 'Tap a column', body: 'See what was spent then.', pad: 0, radius: radius.lg }] : []),
  ];

  return (
    <Screen title="Stats" subtitle={name} onBack={onBack} scroller={scroller} still={tour}>
      {months.length > 1 && <Months months={months} period={period} onPick={setPeriod} />}
      {stats.count === 0 ? (
        <Text style={s.empty}>No expenses yet.</Text>
      ) : (
        <>
          <Total name={name} period={period} stats={stats} mine={stats.people.find((p) => p.memberId === me)} fmt={fmt} />
          <Averages stats={stats} fmt={fmt} />
          <People
            key={`people ${period}`}
            stats={stats}
            me={me}
            myName={mine?.displayName ?? 'You'}
            nameOf={nameOf}
            fmt={fmt}
            bar={bar}
            measureSpot={measureSpot}
            personSpot={personSpot}
          />
          {when && <When key={`when ${period}`} stats={stats} fmt={fmt} bar={bar} columnsSpot={columnsSpot} />}
          <Things key={`things ${period}`} stats={stats} fmt={fmt} bar={bar} />
          <StandsOut stats={stats} nameOf={nameOf} fmt={fmt} />
          <Settled stats={stats} fmt={fmt} />
          <Foreign stats={stats} fmt={fmt} />
        </>
      )}
      {tour && (
        <OnTop>
          <Coachmarks
            steps={steps}
            at={step}
            onAt={setStep}
            onShow={once.shown}
            onEnd={(how) => {
              once.end();
              analytics.action('stats tour', { outcome: how, step });
              // Back to the total, which is where the page starts.
              scroller.view.current?.scrollTo({ y: 0, animated: true });
            }}
            scroller={scroller}
            // Long enough to see the page first.
            delay={300}
            label="How stats work"
          />
        </OnTop>
      )}
    </Screen>
  );
}

/** All time, then each month something was spent in, newest first. */
function Months({ months, period, onPick }: { months: Period[]; period: Period; onPick: (period: Period) => void }) {
  const s = useStyles();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={s.months}
      contentContainerStyle={s.monthsRow}
      accessibilityRole="radiogroup"
      accessibilityLabel="Period"
    >
      {(['all', ...months] as Period[]).map((p) => {
        const selected = p === period;
        return (
          <Pressable
            key={p}
            onPress={() => {
              analytics.tap(p === 'all' ? 'All time' : 'Month', { control: 'chip' });
              onPick(p);
            }}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            // A browser is told separately: react-native-web doesn't read accessibilityState.
            aria-checked={selected}
            hitSlop={{ top: 4, bottom: 4 }}
            style={({ pressed }) => [s.month, selected && s.monthOn, pressed && { opacity: 0.75 }]}
          >
            <Text style={[s.monthLabel, selected && s.monthLabelOn]}>{periodLabel(p)}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** The longest amount the averages' three columns, or the total's two, have room for on a small phone: "₹1,23,456". */
const FITS = 9;

/** What the group spent, on its own cover, and what of that was the user's. */
function Total({
  name,
  period,
  stats,
  mine,
  fmt,
}: {
  name: string;
  period: Period;
  stats: GroupStats;
  mine: PersonStats | undefined;
  fmt: Fmt;
}) {
  const s = useStyles();
  const sizeOf = useHeroSize(HERO_INSET);
  // One under the other, then, or an amount breaks in the middle.
  const long = mine && [mine.paid, mine.share].some((amount) => fmt(amount).length > FITS);
  return (
    <Hero cover={coverFor(name)}>
      <View>
        <Text style={s.totalLabel}>{period === 'all' ? 'Spent together' : `Spent in ${periodLabel(period)}`}</Text>
        <Text style={[s.totalAmount, { fontSize: sizeOf(fmt(stats.spent)) }]}>{fmt(stats.spent)}</Text>
        <Text style={s.totalMeta}>
          {count(stats.count, 'expense')} · {stats.when}
        </Text>
      </View>
      {mine && (
        <View style={[s.mine, long && s.mineLong]}>
          {(
            [
              ['You paid', mine.paid],
              ['Your share', mine.share],
            ] as const
          ).map(([label, amount]) => (
            <Pane key={label} style={long ? s.mineWhole : s.mineHalf}>
              <Text style={s.mineLabel}>{label}</Text>
              <Text style={s.mineAmount}>{fmt(amount)}</Text>
            </Pane>
          ))}
        </View>
      )}
    </Hero>
  );
}

/** Side by side, or one under another where the amounts are long ones, as in rials or sats. */
function Averages({ stats, fmt }: { stats: GroupStats; fmt: Fmt }) {
  const s = useStyles();
  const { perTime } = stats;
  const each: Array<[string, number]> = [
    ['Per person', stats.perPerson],
    ...(perTime ? [[perTime.unit === 'day' ? 'Per day' : 'Per month', perTime.amount] as [string, number]] : []),
    ...(stats.count > 1 ? [['Per expense', stats.perExpense] as [string, number]] : []),
  ];
  // One expense, all in a day: the only average is each person's share, which is on their row.
  if (each.length < 2) return null;
  if (each.some(([, amount]) => fmt(amount).length > FITS)) {
    return (
      <Card style={{ paddingVertical: space.xs }}>
        {each.map(([label, amount], i) => (
          <View key={label} style={[s.averageRow, i > 0 && s.line]}>
            <Text style={s.averageLabel}>{label}</Text>
            <Text style={s.averageAmount}>{fmt(amount)}</Text>
          </View>
        ))}
      </Card>
    );
  }
  return (
    <Card style={{ flexDirection: 'row', paddingHorizontal: 0 }}>
      {each.map(([label, amount], i) => (
        <View key={label} style={[s.average, i > 0 && s.averageLine]}>
          <Text style={s.averageLabel}>{label}</Text>
          <Text style={s.averageAmount}>{fmt(amount)}</Text>
        </View>
      ))}
    </Card>
  );
}

type Measure = 'paid' | 'share';

const MEASURES: ReadonlyArray<{ value: Measure; label: string }> = [
  { value: 'paid', label: 'Paid' },
  { value: 'share', label: 'Share' },
];

/** Each person's part of the whole, most first: by what they put down, or by what was theirs. A tap has the rest. */
function People({
  stats,
  me,
  myName,
  nameOf,
  fmt,
  bar,
  measureSpot,
  personSpot,
}: {
  stats: GroupStats;
  me: string | null;
  /** The user's own, for their initial: the rest of the row calls them You. */
  myName: string;
  nameOf: NameOf;
  fmt: Fmt;
  bar: string;
  measureSpot: Spot;
  /** Whoever is first, with everything about them once they're tapped. */
  personSpot: Spot;
}) {
  const s = useStyles();
  const color = useColors();
  const [by, setBy] = useState<Measure>('paid');
  const [open, setOpen] = useState<string | null>(null);
  const people = [...stats.people].sort(
    (a, b) => b[by] - a[by] || Number(b.memberId === me) - Number(a.memberId === me) || nameOf(a.memberId).localeCompare(nameOf(b.memberId))
  );
  return (
    <Card style={{ paddingHorizontal: 0, paddingBottom: space.xs }}>
      <View style={[s.pad, { gap: space.md, paddingBottom: space.sm }]}>
        <Title>Who spent what</Title>
        <View ref={measureSpot} collapsable={false}>
          <Segmented options={MEASURES} value={by} onChange={setBy} />
        </View>
      </View>
      {people.map((p, i) => {
        const opened = open === p.memberId;
        const name = nameOf(p.memberId);
        const part = percent(p[by], stats.spent);
        return (
          <View key={p.memberId} ref={i === 0 ? personSpot : undefined} collapsable={false} style={i > 0 && s.line}>
            <Pressable
              onPress={() => {
                analytics.tap('Person', { control: 'row' });
                setOpen(opened ? null : p.memberId);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${name}, ${by === 'paid' ? 'paid' : 'share'} ${fmt(p[by])}, ${part}`}
              accessibilityState={{ expanded: opened }}
              aria-expanded={opened}
              style={({ pressed }) => [s.person, pressed && { backgroundColor: color.surfaceSunken }]}
            >
              <Avatar name={p.memberId === me ? myName : name} me={p.memberId === me} size={40} />
              <View style={s.grow}>
                <View style={s.between}>
                  <Text style={s.name} numberOfLines={1}>
                    {name}
                  </Text>
                  <Text style={s.amount}>{fmt(p[by])}</Text>
                </View>
                <View style={s.barRow}>
                  <Bar part={p[by] / stats.spent} ink={bar} />
                  <Text style={s.percent}>{part}</Text>
                </View>
              </View>
              <Glyph name={opened ? 'chevronUp' : 'chevronDown'} ink={color.inkFaint} size={16} />
            </Pressable>
            {opened && <Person person={p} count={stats.count} fmt={fmt} />}
          </View>
        );
      })}
    </Card>
  );
}

function Person({ person: p, count: of, fmt }: { person: PersonStats; count: number; fmt: Fmt }) {
  const s = useStyles();
  return (
    <View style={s.detail}>
      <BreakdownRow label={`Paid for ${count(p.paidCount, 'expense')}`} value={fmt(p.paid)} numeric />
      <BreakdownRow label={`Share, in ${p.shareCount} of ${of}`} value={fmt(p.share)} numeric />
      {p.sent > 0 && <BreakdownRow label="Settled with others" value={fmt(p.sent)} numeric />}
      {p.received > 0 && <BreakdownRow label="Got back" value={fmt(p.received)} numeric />}
      {p.now && p.now.owes > 0 && <BreakdownRow label="Still owes" value={fmt(p.now.owes)} numeric />}
      {p.now && p.now.owed > 0 && <BreakdownRow label="Still to get back" value={fmt(p.now.owed)} numeric />}
      {p.now?.owes === 0 && p.now.owed === 0 && <BreakdownRow label="Now" value="All square" />}
    </View>
  );
}

type Along = 'time' | 'weekday';

const ALONG: ReadonlyArray<{ value: Along; label: string }> = [
  { value: 'time', label: 'Over time' },
  { value: 'weekday', label: 'By weekday' },
];

/** When it was spent. The column picked is read out above them: the tallest until another is tapped. */
function When({ stats, fmt, bar, columnsSpot }: { stats: GroupStats; fmt: Fmt; bar: string; columnsSpot: Spot }) {
  const s = useStyles();
  const [along, setAlong] = useState<Along>('time');
  const both = stats.overTime !== null && stats.weekdays !== null;
  const shown = (along === 'weekday' && stats.weekdays) || stats.overTime?.buckets || stats.weekdays;
  if (!shown) return null;
  return (
    <View ref={columnsSpot} collapsable={false}>
      <Card style={{ gap: space.md }}>
        <Title>When</Title>
        {both && <Segmented options={ALONG} value={along} onChange={setAlong} />}
        {/* Another day in it, and the columns are others: back to the tallest. */}
        <Columns key={`${along} ${shown.length}`} buckets={shown} fmt={fmt} bar={bar} />
      </Card>
    </View>
  );
}

const PLOT = 112;
/** How many of the columns say what they are under them, at most. */
const TICKS = 7;

function Columns({ buckets, fmt, bar }: { buckets: Bucket[]; fmt: Fmt; bar: string }) {
  const s = useStyles();
  const top = Math.max(...buckets.map((b) => b.amount));
  // The latest of them, when several are as tall: rent is the same every month.
  const [at, setAt] = useState(() => buckets.reduce((tallest, b, i) => (b.amount >= buckets[tallest]!.amount ? i : tallest), 0));
  const on = buckets[at] ?? buckets[0]!;
  /** A thin column is easy to miss: a tap on an empty day is for the nearest one that isn't. */
  const pick = (i: number) => {
    const near = buckets.map((b, j) => ({ j, off: Math.abs(j - i), empty: b.count === 0 })).filter((b) => !b.empty);
    setAt(near.sort((a, b) => a.off - b.off)[0]?.j ?? i);
  };
  const every = Math.ceil(buckets.length / TICKS);
  return (
    <View style={{ gap: space.md }}>
      <View style={s.between} accessibilityLiveRegion="polite">
        <Text style={s.readLabel}>
          {on.label}
          <Text style={s.readCount}> · {count(on.count, 'expense')}</Text>
        </Text>
        <Text style={s.amount}>{fmt(on.amount)}</Text>
      </View>
      <View>
        <View style={s.plot}>
          {buckets.map((b, i) => {
            const empty = b.count === 0;
            return (
              <Pressable
                key={i}
                onPress={() => {
                  analytics.tap('Column', { control: 'chart' });
                  pick(i);
                }}
                onHoverIn={() => !empty && setAt(i)}
                style={s.slot}
                // Nothing to say for a day with nothing in it.
                accessible={!empty}
                focusable={!empty}
                aria-hidden={empty || undefined}
                importantForAccessibility={empty ? 'no' : 'yes'}
                accessibilityRole="button"
                accessibilityLabel={`${b.label}, ${fmt(b.amount)}`}
                accessibilityState={{ selected: i === at }}
              >
                {!empty && (
                  <View
                    style={[s.column, { height: Math.max(3, Math.round((b.amount / top) * PLOT)), backgroundColor: bar }, i !== at && s.columnOff]}
                  />
                )}
              </Pressable>
            );
          })}
        </View>
        <View style={s.ticks}>
          {buckets.map((b, i) => (
            <View key={i} style={s.tickSlot}>
              {i % every === 0 && (
                <View style={s.tickBox}>
                  <Text style={[s.tick, i === at && s.tickOn]}>{b.tick}</Text>
                </View>
              )}
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

/** By what each expense was called, so the milk of a whole month is one line. */
function Things({ stats, fmt, bar }: { stats: GroupStats; fmt: Fmt; bar: string }) {
  const s = useStyles();
  const [all, setAll] = useState(false);
  const { spentOn } = stats;
  if (spentOn.length < 2) return null;
  const top = spentOn[0]!.amount;
  // One more is shown and not hidden behind a button that takes up as much room.
  const more = !all && spentOn.length > THINGS + 1;
  return (
    <Card style={{ gap: space.md, ...(more && { paddingBottom: space.xs }) }}>
      <Title>What it went on</Title>
      {(more ? spentOn.slice(0, THINGS) : spentOn).map((t) => (
        <View key={t.name} style={{ gap: space.sm }}>
          <View style={s.between}>
            <Text style={s.name} numberOfLines={1}>
              {t.name}
              {t.count > 1 && <Text style={s.times}> × {t.count}</Text>}
            </Text>
            <Text style={s.amount}>{fmt(t.amount)}</Text>
          </View>
          <Bar part={t.amount / top} ink={bar} bare />
        </View>
      ))}
      {more && (
        <Pressable
          onPress={() => {
            analytics.tap('Show all', { control: 'link' });
            setAll(true);
          }}
          accessibilityRole="button"
          style={s.more}
        >
          <Text style={s.moreLabel}>Show all {spentOn.length}</Text>
        </Pressable>
      )}
    </Card>
  );
}

/** The few things worth telling: the biggest expense, the biggest day, and who does the paying and the adding. */
function StandsOut({ stats, nameOf, fmt }: { stats: GroupStats; nameOf: NameOf; fmt: Fmt }) {
  const s = useStyles();
  const color = useColors();
  const names = (most: Most) => most.memberIds.map(nameOf).join(' and ');
  const rows: Array<{ icon: GlyphName; label: string; title: string; amount?: string; side: string }> = [];
  const { biggest, biggestDay, paysMost, addsMost } = stats;
  if (biggest && stats.count > 1) {
    rows.push({ icon: 'receipt', label: 'Biggest expense', title: biggest.description, amount: fmt(biggest.amount), side: `${nameOf(biggest.paidByMemberId)} paid` });
  }
  if (biggestDay) {
    rows.push({ icon: 'calendar', label: 'Biggest day', title: biggestDay.label, amount: fmt(biggestDay.amount), side: count(biggestDay.count, 'expense') });
  }
  if (paysMost) rows.push({ icon: 'heart', label: 'Pays most often', title: names(paysMost), side: `${paysMost.count} of ${stats.count}` });
  if (addsMost) rows.push({ icon: 'plus', label: 'Adds the most', title: names(addsMost), side: `${addsMost.count} of ${stats.count}` });
  if (rows.length === 0) return null;
  return (
    <Card style={{ paddingHorizontal: 0, paddingBottom: space.xs }}>
      <View style={[s.pad, { paddingBottom: space.xs }]}>
        <Title>What stands out</Title>
      </View>
      {rows.map((r, i) => (
        <View key={r.icon} style={[s.fact, i > 0 && s.line]}>
          <View style={s.factTile}>
            <Glyph name={r.icon} ink={color.inkMuted} size={20} weight={1.8} />
          </View>
          <View style={s.factText}>
            <Text style={s.factLabel} numberOfLines={1}>
              {r.label}
            </Text>
            <Text style={s.name} numberOfLines={1}>
              {r.title}
            </Text>
          </View>
          <View style={s.factSide}>
            {r.amount && <Text style={s.amount}>{r.amount}</Text>}
            <Text style={s.factNote} numberOfLines={1}>
              {r.side}
            </Text>
          </View>
        </View>
      ))}
    </Card>
  );
}

const WAYS: Record<Way, string> = { upi: 'UPI', lightning: 'Lightning', marked: 'Marked as settled' };

/** What's been settled, against what's still to be, and how. */
function Settled({ stats, fmt }: { stats: GroupStats; fmt: Fmt }) {
  const s = useStyles();
  const color = useColors();
  const { settled, toSettle } = stats;
  if (settled.count === 0) return null;
  const left = toSettle ?? 0;
  return (
    <Card style={{ gap: space.md }}>
      <Title>Settled</Title>
      {toSettle !== null && (
        <View style={{ gap: space.sm }}>
          <Bar part={settled.amount / (settled.amount + left)} ink={color.owed} />
          <View style={s.between}>
            <Text style={s.meterLabel}>
              <Text style={s.amount}>{fmt(settled.amount)}</Text> settled
            </Text>
            <Text style={s.meterLabel}>{left === 0 ? 'All square' : <><Text style={s.amount}>{fmt(left)}</Text> to go</>}</Text>
          </View>
        </View>
      )}
      <View style={s.table}>
        {settled.ways.map((w, i) => (
          <View key={w.way} style={[s.tableRow, i > 0 && s.line]}>
            <Text style={s.tableName}>
              {WAYS[w.way]}
              <Text style={s.times}> × {w.count}</Text>
            </Text>
            <Text style={s.tableAmount}>{fmt(w.amount)}</Text>
          </View>
        ))}
      </View>
    </Card>
  );
}

/** What was paid in dollars, say, in a group kept in rupees, and what it came to. */
function Foreign({ stats, fmt }: { stats: GroupStats; fmt: Fmt }) {
  const s = useStyles();
  if (stats.foreign.length === 0) return null;
  return (
    <Card style={{ gap: space.md }}>
      <Title>Paid in other currencies</Title>
      <View style={s.table}>
        {stats.foreign.map((f, i) => (
          <View key={f.currency} style={[s.tableRow, i > 0 && s.line]}>
            <Text style={s.tableName}>
              <Text style={s.tableAmount}>{formatFiat(f.amount, f.currency)}</Text>
              <Text style={s.times}> × {f.count}</Text>
            </Text>
            <Text style={s.tableAmount}>{fmt(f.came)}</Text>
          </View>
        ))}
      </View>
    </Card>
  );
}

function Title({ children }: { children: string }) {
  const s = useStyles();
  return (
    <Text style={s.title} accessibilityRole="header">
      {children}
    </Text>
  );
}

/** A part of a whole. `bare` is one of several to be compared with each other, where there's no whole to show. */
function Bar({ part, ink, bare }: { part: number; ink: string; bare?: boolean }) {
  const s = useStyles();
  return (
    <View style={[s.bar, bare && { backgroundColor: 'transparent' }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {part > 0 && <View style={[s.fill, { width: `${Math.min(100, part * 100)}%`, backgroundColor: ink }]} />}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  empty: { ...type.body, color: color.inkMuted },
  pad: { paddingHorizontal: space.lg },
  grow: { flex: 1, minWidth: 0, gap: space.sm },
  between: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md },
  line: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  title: { ...type.body, fontWeight: '700', color: color.ink },
  name: { flexShrink: 1, ...type.body, fontWeight: '600', color: color.ink },
  times: { fontSize: textSize.small, fontWeight: '400', color: color.inkMuted },
  amount: { ...type.amountMd, fontWeight: '600', color: color.ink },

  // To the edges of the screen, so months go off it and not into its margin.
  months: { marginHorizontal: -space.lg, flexGrow: 0 },
  monthsRow: { paddingHorizontal: space.lg, gap: space.sm },
  month: {
    height: 40,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthOn: { backgroundColor: color.accent, borderColor: color.accent },
  monthLabel: { ...type.caption, fontWeight: '600', color: color.inkMuted },
  monthLabelOn: { color: color.onAccent },

  totalLabel: { ...type.label, color: heroInk.ink },
  totalAmount: { ...type.amountLg, color: heroInk.ink },
  totalMeta: { ...type.caption, color: heroInk.muted },
  mine: { flexDirection: 'row', gap: space.sm },
  mineLong: { flexDirection: 'column' },
  mineWhole: { paddingVertical: space.sm, paddingHorizontal: space.md },
  mineHalf: { flex: 1, paddingVertical: space.sm, paddingHorizontal: space.md },
  mineLabel: { ...type.caption, color: heroInk.muted },
  mineAmount: { ...type.amountMd, fontWeight: '600', color: heroInk.ink },

  average: { flex: 1, paddingHorizontal: space.lg },
  averageLine: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: color.line },
  averageRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, paddingVertical: space.md },
  averageLabel: { ...type.caption, color: color.inkMuted },
  averageAmount: { ...type.amountMd, fontWeight: '600', color: color.ink },

  person: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, paddingHorizontal: space.lg },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  bar: { flex: 1, minHeight: 8, maxHeight: 8, borderRadius: radius.pill, backgroundColor: color.surfaceSunken, overflow: 'hidden' },
  fill: { height: 8, minWidth: 4, borderRadius: radius.pill },
  // As wide as "100%", so the bars all end in the same place.
  percent: { width: 48, textAlign: 'right', ...type.caption, fontVariant: type.amountSm.fontVariant, color: color.inkMuted },
  // Lines up under the name: row padding, face, gap.
  detail: {
    marginLeft: space.lg + 40 + space.md,
    marginRight: space.lg,
    marginBottom: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: color.surfaceSunken,
  },

  readLabel: { flexShrink: 1, ...type.body, fontWeight: '600', color: color.ink },
  readCount: { fontSize: textSize.small, fontWeight: '400', color: color.inkMuted },
  plot: { flexDirection: 'row', height: PLOT, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.lineStrong },
  slot: { flex: 1, paddingHorizontal: 1, justifyContent: 'flex-end', alignItems: 'center' },
  column: { width: '100%', maxWidth: 24, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  columnOff: { opacity: 0.4 },
  ticks: { flexDirection: 'row', height: 20, marginTop: space.xs },
  tickSlot: { flex: 1 },
  // Wider than its column, where the columns are thin, and centred under it all the same.
  tickBox: { position: 'absolute', width: 64, left: '50%', marginLeft: -32, alignItems: 'center' },
  tick: { ...type.caption, color: color.inkFaint },
  tickOn: { color: color.ink, fontWeight: '600' },

  more: { minHeight: 48, justifyContent: 'center', alignItems: 'center', marginTop: -space.sm },
  moreLabel: { ...type.caption, fontWeight: '600', color: color.accent },

  fact: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, paddingHorizontal: space.lg },
  factTile: { width: 40, height: 40, borderRadius: radius.md, backgroundColor: color.surfaceSunken, alignItems: 'center', justifyContent: 'center' },
  factText: { flex: 1, minWidth: 0 },
  factLabel: { ...type.caption, color: color.inkMuted },
  // No more than half the row, whatever the payer is called.
  factSide: { maxWidth: '50%', alignItems: 'flex-end' },
  factNote: { ...type.caption, color: color.inkMuted },

  meterLabel: { ...type.caption, color: color.inkMuted },
  table: { borderRadius: radius.md, backgroundColor: color.surfaceSunken, paddingHorizontal: space.md },
  tableRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md, paddingVertical: space.sm },
  tableName: { flexShrink: 1, ...type.caption, color: color.ink },
  tableAmount: { ...type.amountSm, color: color.ink },
}));

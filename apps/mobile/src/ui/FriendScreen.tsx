/**
 * One friend: what the two of them owe each other in all, where it's owed,
 * and every spend and payment between them, wherever it was.
 *
 * The card under the total has a row for each group they share, which opens
 * the group, and one for what's between just the two of them, which is
 * nowhere else in the app. What a row says is what the group itself says, so
 * it can always be paid. When a group simplifies its debts and the spends
 * between these two come to something else, the row says what they came to.
 *
 * At the bottom, a spend between just the two of them, and Settle up, for
 * everything at once.
 *
 * Behind ⋯: saying they're the same person as another friend, or not the same
 * in every place; the link to what's between the two of them, and that the
 * user picked the wrong one of the two when they opened it; and putting that
 * out of sight.
 *
 * Who a friend is can change while this is open: the user says so here, or a
 * group they shared goes. The page holds on to everyone they last were, and
 * stays on whichever of those is still there.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatAmount, UPI_CURRENCY, type Expense, type GroupSnapshot, type Settlement } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { isLocalId, isUnconfirmed, marksFor, unsavedIn, type Change } from '../data/changes';
import {
  asSpent,
  betweenOf,
  couldBe,
  friendsOf,
  friendStill,
  JUST_YOU_TWO,
  keepsFriends,
  openIn,
  placeOf,
  toldApart,
  totalsOf,
  whoToPay,
  type Between,
  type Friend,
  type Shared,
} from '../data/friends';
import { reads } from '../data/reads';
import { useAppData, useChanges, useKeepGroupsCurrent, useReadAhead, useView } from '../data/useAppData';
import { useFriendActions } from '../react/useFriendActions';
import { warmUpiApps } from '../upi/warmUpiApps';
import { BalanceRow, Balances, RowCard, useLargeText } from './BalanceRow';
import { BetweenList } from './BetweenList';
import { useBack } from './backNavigation';
import { CoverArt } from './CoverArt';
import { FriendFace } from './FriendFace';
import { FriendLinkSheet, pairLabels } from './FriendLinkSheet';
import { IOS } from './glass';
import { Unsaved } from './GroupDetailScreen';
import { GroupTile } from './GroupsListScreen';
import { HEADER_BUTTON } from './HeaderButton';
import { Menu, type MenuItem } from './Menu';
import { WhoAreYou, whoIn } from './NotYou';
import { Button, Glyph, Loading, Screen, Sheet, SheetBody, Toast, useToast } from './primitives';
import { faceCoverFor, makeStyles, space, type, useColors } from './theme';
import { useCover } from './useCover';

export interface FriendScreenProps {
  /** A member they are in one of the user's groups, or the id of what's between just the two of them. */
  id: string;
  /**
   * `id`, and every member the friend was when last seen. Whoever opens this keeps it, for when something opened from
   * here goes back.
   */
  been: React.RefObject<string[]>;
  /** Something the app was opened for is being asked, over the page. A sheet of the page's own would hide it. */
  asked?: boolean;
  onBack: () => void;
  onOpenGroup: (groupId: string) => void;
  /** The form for a spend between just the two of them. */
  onAddExpense: (friend: Friend) => void;
  /** The form on a spend, to change it. */
  onEditExpense: (friend: Friend, shared: Shared, expense: Expense) => void;
  /** The form on a spend between the two of them that didn't save. */
  onRetryExpense: (friend: Friend, shared: Shared, expense: Expense) => void;
  /** `whole`: it settled several places at once, and they're all in the line that was tapped. */
  onOpenPayment: (shared: Shared, settlement: Settlement, whole: boolean) => void;
  onSettle: (friend: Friend) => void;
  /** What's between the two of them was hidden, or this device left it, and there was nothing else to show here. `line` says so, if the list won't. */
  onGone: (line?: string) => void;
  /** The user said that `id` was somebody else, or that they are: this is who the page goes on being about. */
  onStay: (id: string) => void;
}

/** What's open over the page. */
type Over = 'same' | 'apart' | 'link' | 'me' | null;

export function FriendScreen(props: FriendScreenProps) {
  const { id, been, onBack } = props;
  const view = useView();
  const friends = useMemo(() => (view ? friendsOf(view) : null), [view]);
  const friend = useMemo(() => friends && friendStill(friends, id, been.current), [friends, id, been]);
  const name = useRef<string | null>(null);
  if (friend) {
    been.current = [id, ...friend.members.map((m) => m.id)];
    name.current = friend.name;
  }

  if (friend && view && friends) return <FriendPage {...props} friend={friend} friends={friends} userId={view.user.id} keeps={keepsFriends(view)} />;
  if (!view) {
    return (
      <Screen title="Friend" onBack={onBack}>
        <Loading lines={4} />
      </Screen>
    );
  }
  return <Gone name={name.current} onBack={onBack} />;
}

/** Nothing is shared with them any more: the last of it, a group or what was just the two of them, was left or deleted. */
function Gone({ name, onBack }: { name: string | null; onBack: () => void }) {
  const s = useStyles();
  return (
    <Screen title={name ?? 'Friend'} onBack={onBack}>
      <Text style={s.gone}>You don’t share anything with {name ?? 'them'} any more.</Text>
    </Screen>
  );
}

function FriendPage({
  friend,
  friends,
  userId,
  keeps,
  asked: widgetAsks,
  onBack,
  onOpenGroup,
  onAddExpense,
  onEditExpense,
  onRetryExpense,
  onOpenPayment,
  onSettle,
  onGone,
  onStay,
}: FriendScreenProps & { friend: Friend; friends: readonly Friend[]; userId: string; keeps: boolean }) {
  const pairs = friend.shared.filter((x) => x.snapshot.group.pair);
  const groups = friend.shared.filter((x) => !x.snapshot.group.pair);
  useScreenView('Friend', { groups: groups.length, pairs: pairs.length });
  const color = useColors();
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const large = useLargeText();
  const appData = useAppData();
  const { setHidden } = useFriendActions();
  const [menu, setMenu] = useState(false);
  const [over, setOver] = useState<Over>(null);
  useEffect(() => {
    if (!widgetAsks) return;
    setMenu(false);
    setOver(null);
  }, [widgetAsks]);
  /** Who they were as they opened "Not you?". A switch whose answer was lost has gone through all the same. */
  const [askedAs, setAskedAs] = useState('');
  const [toast, showToast] = useToast();
  // Its own header, so it says itself what Android's back button and the browser's do.
  useBack(onBack);

  const ids = friend.shared.map((x) => x.snapshot.group.id);
  useKeepGroupsCurrent(ids);
  const changes = useChanges();
  const marks = useMemo(
    () => new Map(friend.shared.flatMap((x) => [...marksFor(x.snapshot.group.id, changes)])),
    [friend, changes]
  );
  const lines = useMemo(() => betweenOf(friend), [friend]);

  // Settle up, then Pay by UPI, opens on who to pay and the phone's apps, as a group's Pay does.
  const payee = friend.totals.some((t) => t.currency === UPI_CURRENCY && t.net < 0)
    ? whoToPay(openIn(friend, UPI_CURRENCY))
    : undefined;
  const payeeId = payee?.them.upi ? payee.them.id : null;
  useReadAhead(
    (warm) => {
      if (!payee || !payeeId) return;
      void warm(reads.upiPayee(payee.snapshot.group.id, payeeId), 30_000);
      warmUpiApps();
    },
    [payeeId]
  );

  const latest = useRef({ friend, onEditExpense, onOpenPayment });
  latest.current = { friend, onEditExpense, onOpenPayment };
  const open = useCallback(
    (line: Between) => {
      if (line.kind === 'payment') {
        analytics.tap('Payment', { control: 'row' });
        // Of several settled as one, the one that went the way the payment did: the sheet is titled with who paid whom.
        const same = line.settlements.findIndex((st, i) => (st.toMemberId === line.shared[i]!.me.id) === (line.mine > 0));
        const i = Math.max(same, 0);
        return latest.current.onOpenPayment(line.shared[i]!, line.settlements[i]!, line.settlements.length > 1);
      }
      analytics.tap('Expense', { control: 'row' });
      // Still on its way: it has no id on the server to change yet.
      if (isLocalId(line.id) || marks.get(line.id)?.state === 'sending') return showToast('Still saving this one.');
      latest.current.onEditExpense(latest.current.friend, line.shared, line.expense);
    },
    [marks, showToast]
  );

  const settle = () => {
    // What's owed is about to move with a change still to be confirmed: settling waits for it.
    if (ids.some((id) => isUnconfirmed(id, changes))) return showToast('Saving your last change. Try again in a moment.');
    onSettle(friend);
  };

  const hide = async (hidden: boolean) => {
    const theirs = hidden ? pairs : friend.hidden;
    // A spend that didn't save is only on this page, and hiding what it's in would lose sight of it.
    if (hidden) {
      if (pairs.some((x) => unsavedIn(changes, x.snapshot, userId).length > 0)) return showToast('Try again or delete what isn’t saved first.');
      if (pairs.some((x) => isUnconfirmed(x.snapshot.group.id, changes))) return showToast('Saving your last change. Try again in a moment.');
    }
    try {
      await setHidden(theirs.map((x) => x.snapshot.group.id), hidden);
      if (hidden && groups.length === 0) onGone('Hidden');
      else if (hidden) showToast('Hidden');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'That didn’t work. Try again.', true);
    }
  };

  const askWho = (as: string) => {
    setAskedAs(as);
    setOver('me');
  };

  const others = useMemo(() => couldBe(friend, friends), [friend, friends]);
  // Where they can have picked the wrong one of the two (NotYou).
  const asked = pairs.find((x) => whoIn(x.snapshot, userId));
  // What a sheet is about can go while it's up, from another of the user's devices, and the sheet goes with it.
  if (
    (over === 'link' && pairs.length === 0) ||
    (over === 'me' && asked?.me.id !== askedAs) ||
    (over === 'apart' && friend.members.length < 2) ||
    (over === 'same' && others.length === 0)
  ) {
    setOver(null);
  }
  const items: MenuItem[] = !keeps
    ? []
    : [
        ...(others.length > 0 ? [{ label: 'Same person as…', onPress: () => setOver('same') }] : []),
        ...(friend.members.length > 1 ? [{ label: 'Not the same person', onPress: () => setOver('apart') }] : []),
        ...(pairs.length > 0 ? [{ label: 'Share link', onPress: () => setOver('link') }] : []),
        ...(asked ? [{ label: `Not ${asked.me.displayName}?`, track: 'Not you', onPress: () => askWho(asked.me.id) }] : []),
        ...(pairs.length > 0
          ? [{ label: groups.length > 0 ? `Hide “${JUST_YOU_TWO}”` : 'Hide', onPress: () => void hide(true) }]
          : []),
        ...(friend.hidden.length > 0 ? [{ label: `Show “${JUST_YOU_TWO}”`, onPress: () => void hide(false) }] : []),
      ];

  // An older server can't settle several debts as one, so there it's one at a time, in each group.
  const owing = friend.shared.filter((x) => x.debt).length;
  const canSettle = owing > 0 && (keeps || owing === 1);
  const buttons = [
    keeps && (
      <Button key="add" label="Add expense" variant={canSettle ? 'secondary' : 'primary'} onPress={() => onAddExpense(friend)} />
    ),
    canSettle && <Button key="settle" label="Settle up" variant="primary" onPress={settle} />,
  ].filter(Boolean);

  const cover = useCover();
  const top = insets.top + space.md;
  return (
    <View style={s.screen}>
      {/* Android has no modal views: it's told what's under the menu, to keep a screen reader off it. */}
      <View style={{ flex: 1 }} importantForAccessibility={menu ? 'no-hide-descendants' : 'auto'}>
        {cover.statusBar}
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} onScroll={cover.onScroll} scrollEventThrottle={32}>
          <Cover
            name={friend.name}
            line={groups.length > 0 ? groups.map((x) => x.snapshot.group.name).join(', ') : JUST_YOU_TWO}
            top={top}
            onBack={onBack}
            // An iPhone's menu opens over the button, and the button's corner would show behind the menu's rounder one.
            onMore={items.length > 0 && !(IOS && menu) ? () => setMenu(true) : undefined}
            onLayout={cover.onLayout}
          />
          <View style={[s.body, { paddingBottom: buttons.length > 0 ? space.xl : space.xxl + insets.bottom }]}>
            {friend.totals.length > 0 ? (
              <Balances totals={friend.totals} settled={false} on="page" />
            ) : (
              <View style={s.square}>
                {friend.started && <Glyph name="check" ink={color.settled} size={18} weight={2.6} />}
                <Text style={[s.squareText, !friend.started && { color: color.ink }]}>{friend.started ? 'All square' : 'No expenses yet'}</Text>
              </View>
            )}

            {groups.length > 0 && <Places groups={groups} pairs={pairs} name={friend.name} lines={lines} onOpenGroup={onOpenGroup} />}

            {pairs.map((x) => (
              <NotSaved
                key={x.snapshot.group.id}
                snapshot={x.snapshot}
                changes={changes}
                userId={userId}
                onRetry={(changeId) => appData.retry(changeId)}
                onEdit={(expense) => onRetryExpense(friend, x, expense)}
                onDelete={(changeId) => appData.discard(changeId)}
              />
            ))}

            <BetweenList lines={lines} name={friend.name} marks={marks} onOpen={open} />
          </View>
        </ScrollView>

        {buttons.length > 0 && (
          <View style={[s.footer, large && s.stacked, { paddingBottom: space.md + insets.bottom }]}>
            {/* One above the other at a large text size, the one that matters most on top. */}
            {(large ? [...buttons].reverse() : buttons).map((button, i) => (
              <View key={i} style={!large && { flex: 1 }}>
                {button}
              </View>
            ))}
          </View>
        )}
      </View>
      <Toast text={toast} bottom={88 + insets.bottom} />

      <Sheet visible={over !== null} onClose={() => setOver(null)}>
        {over === 'same' && <SameAs friend={friend} others={others} onClose={() => setOver(null)} />}
        {over === 'apart' && <NotSame friend={friend} onStay={onStay} onClose={() => setOver(null)} />}
        {over === 'me' && asked && (
          <WhoAreYou
            groupId={asked.snapshot.group.id}
            me={asked.me}
            others={[asked.them]}
            pair
            // Then this page's friend is the user, and it goes on with the other of the two.
            onSwitch={() => onStay(asked.snapshot.group.id)}
            onLeave={() => {
              if (friend.shared.length === 1) onGone();
            }}
            onClose={() => setOver(null)}
          />
        )}
        {over === 'link' && (
          <FriendLinkSheet
            pairs={pairs}
            onDone={(note) => {
              setOver(null);
              showToast(note);
            }}
            onClose={() => setOver(null)}
          />
        )}
      </Sheet>

      {menu && <Menu items={items} top={top} onClose={() => setMenu(false)} />}
    </View>
  );
}

/**
 * The top of the page, as a group's is: the friend's colour, the strong shade
 * of the one behind their initials on the list, with those, their name and
 * the groups they share.
 */
function Cover({
  name,
  line,
  top,
  onBack,
  onMore,
  onLayout,
}: {
  name: string;
  line: string;
  /** Where the buttons are, under the status bar. */
  top: number;
  onBack: () => void;
  onMore?: () => void;
  onLayout: (e: LayoutChangeEvent) => void;
}) {
  const s = useStyles();
  const cover = faceCoverFor(name);
  const over = '#00000029';
  return (
    <View style={[s.cover, { backgroundColor: cover.bg, paddingTop: top }]} onLayout={onLayout}>
      <CoverArt cover={cover} />
      <View style={s.bar}>
        <Glyph name="back" label="Back" onPress={onBack} ink="#FFFFFF" on={over} weight={2.2} />
        {onMore && <Glyph name="more" label="More" onPress={onMore} ink="#FFFFFF" on={over} />}
      </View>
      <View style={s.who}>
        <FriendFace name={name} size={56} onCover />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.name} accessibilityRole="header" numberOfLines={2}>
            {name}
          </Text>
          <Text style={s.line} numberOfLines={1}>
            {line}
          </Text>
        </View>
      </View>
    </View>
  );
}

/** Where they stand in each group they share, and last, between just the two of them. */
function Places({
  groups,
  pairs,
  name,
  lines,
  onOpenGroup,
}: {
  groups: readonly Shared[];
  pairs: readonly Shared[];
  name: string;
  lines: readonly Between[];
  onOpenGroup: (groupId: string) => void;
}) {
  /** Where something has been spent or paid between them. Elsewhere, owing nothing isn't being settled. */
  const started = useMemo(
    () => new Set(lines.flatMap((l) => (l.kind === 'expense' ? [l.shared] : l.shared)).map((x) => x.snapshot.group.id)),
    [lines]
  );
  // What's still owed first. Otherwise as they come, the newest group first.
  const rows = [...groups].sort((a, b) => Number(Boolean(b.debt)) - Number(Boolean(a.debt)));
  return (
    <RowCard>
      {rows.map((x, i) => {
        const { group } = x.snapshot;
        return (
          <BalanceRow
            key={group.id}
            face={<GroupTile name={group.name} />}
            name={group.name}
            note={spentNote(x)}
            totals={totalsOf([x])}
            settled={started.has(group.id)}
            last={i === rows.length - 1 && pairs.length === 0}
            onPress={() => {
              analytics.tap('Group', { control: 'row', groupId: group.id });
              onOpenGroup(group.id);
            }}
          />
        );
      })}
      {pairs.length > 0 && (
        <BalanceRow
          face={<FriendFace name={name} />}
          name={JUST_YOU_TWO}
          totals={totalsOf(pairs)}
          settled={pairs.some((x) => started.has(x.snapshot.group.id))}
          last
        />
      )}
    </RowCard>
  );
}

/** What the spends between them came to, in a group whose simplified debts have them settle something else. */
function spentNote(shared: Shared): string | null {
  const net = asSpent(shared);
  if (net === null) return null;
  const amount = formatAmount(Math.abs(net), shared.snapshot.group.currency);
  return `${net === 0 ? 'Square' : net > 0 ? `Owes you ${amount}` : `You owe ${amount}`} before Simplify debts`;
}

/** Spends between just the two of them that didn't save: this page is the only place they'd be. */
function NotSaved({
  snapshot,
  changes,
  userId,
  onRetry,
  onEdit,
  onDelete,
}: {
  snapshot: GroupSnapshot;
  changes: readonly Change[];
  userId: string;
  onRetry: (changeId: string) => void;
  onEdit: (expense: Expense) => void;
  onDelete: (changeId: string) => void;
}) {
  const unsaved = useMemo(() => unsavedIn(changes, snapshot, userId), [changes, snapshot, userId]);
  if (unsaved.length === 0) return null;
  const tap = (label: string) => analytics.tap(label, { control: 'unsaved' });
  return (
    <Unsaved
      expenses={unsaved}
      fmt={(minor) => formatAmount(minor, snapshot.group.currency)}
      onRetry={(id) => {
        tap('Try again');
        onRetry(id);
      }}
      onEdit={(expense) => {
        tap('Edit');
        onEdit(expense);
      }}
      onDelete={(id) => {
        tap('Delete');
        onDelete(id);
      }}
    />
  );
}

/** Which of the user's other friends this one is too. Only those they're in no group with, since two people in one group are two. */
function SameAs({ friend, others, onClose }: { friend: Friend; others: readonly Friend[]; onClose: () => void }) {
  const { setPeople } = useFriendActions();
  const s = useStyles();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const everyone = useMemo(() => toldApart([friend, ...others]), [friend, others]);
  const alike = [...others].sort((a, b) => a.name.localeCompare(b.name));

  const pick = async (other: Friend) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await setPeople([[...friend.members, ...other.members].map((m) => m.id)]);
      analytics.action('same person', { outcome: 'same', from: 'friend' });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
      setBusy(false);
    }
  };

  return (
    <SheetBody title={`${friend.name} is the same person as`} onClose={onClose}>
      {error && <Text style={s.error}>{error}</Text>}
      <RowCard>
        {alike.map((other, i) => (
          <BalanceRow
            key={other.id}
            face={<FriendFace name={other.name} />}
            name={other.name}
            note={everyone.get(other.id)}
            totals={[]}
            settled={false}
            last={i === alike.length - 1}
            onPress={() => {
              analytics.tap('Same person as', { control: 'row' });
              void pick(other);
            }}
          />
        ))}
      </RowCard>
    </SheetBody>
  );
}

/** Taking one of the places this friend is in away from them: it was somebody else there. */
function NotSame({ friend, onStay, onClose }: { friend: Friend; onStay: (id: string) => void; onClose: () => void }) {
  const { setPeople } = useFriendActions();
  const s = useStyles();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const places = [...friend.shared, ...friend.hidden];
  const pairs = places.filter((x) => x.snapshot.group.pair);
  // Each is "Just you two". With more than one, which it is.
  const which = pairs.length > 1 ? pairLabels(pairs) : null;

  const pick = async ({ them }: Shared) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const rest = friend.members.filter((m) => m.id !== them.id).map((m) => m.id);
    try {
      // The page stays on the rest of them, even when the one taken out is who it was opened on.
      onStay(rest[0]!);
      await setPeople([rest, [them.id]]);
      analytics.action('same person', { outcome: 'different', from: 'friend' });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
      setBusy(false);
    }
  };

  return (
    <SheetBody title={`Where is it a different ${friend.name}?`} onClose={onClose}>
      {error && <Text style={s.error}>{error}</Text>}
      <RowCard>
        {places.map((x, i) => {
          const { group } = x.snapshot;
          return (
            <BalanceRow
              key={group.id}
              face={group.pair ? <FriendFace name={x.them.displayName} /> : <GroupTile name={group.name} />}
              name={placeOf(group)}
              note={which?.get(group.id)}
              totals={[]}
              settled={false}
              last={i === places.length - 1}
              onPress={() => {
                analytics.tap('Not the same person in', { control: 'row' });
                void pick(x);
              }}
            />
          );
        })}
      </RowCard>
    </SheetBody>
  );
}

const useStyles = makeStyles((color) => ({
  screen: { flex: 1, backgroundColor: color.paper },
  // The same as a group's (GroupDetailScreen), with a face where that has a tile.
  cover: { paddingHorizontal: space.lg + 4, paddingBottom: 38, gap: space.md + 2, overflow: 'hidden' },
  bar: { flexDirection: 'row', justifyContent: 'space-between', minHeight: HEADER_BUTTON },
  who: { flexDirection: 'row', alignItems: 'center', gap: space.md + 2 },
  name: { fontSize: 26, fontWeight: '700', letterSpacing: -0.5, color: '#FFFFFF' },
  line: { fontSize: 14, color: '#FFFFFFD9' },
  // Rises over the bottom of the cover, so the page reads as lying on it.
  body: {
    flexGrow: 1,
    marginTop: -20,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    backgroundColor: color.paper,
    paddingHorizontal: space.lg + 4,
    paddingTop: space.lg + 4,
    gap: space.lg,
  },
  square: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  squareText: { ...type.body, fontWeight: '600', color: color.settled },
  footer: {
    flexDirection: 'row',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    backgroundColor: color.paper,
  },
  stacked: { flexDirection: 'column', gap: space.sm },
  gone: { ...type.body, color: color.inkMuted },
  error: { ...type.caption, color: color.danger },
}));

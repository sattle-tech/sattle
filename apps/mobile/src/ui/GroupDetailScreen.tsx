/**
 * Group detail. The screen the demo spends most of its time on.
 *
 * Top to bottom, in the order people ask about a group:
 *
 * 1. The cover: the group's colour (coverFor) and letter, its name, and who
 *    is in it. On it, a camera to scan a bill with, in a group kept in rupees
 *    on a phone that can (bill/useBillScan.tsx), which takes another group's
 *    invite as well, Add people, with a count when
 *    someone is waiting to be let in, and ⋯ for Manage. The first time a
 *    device has the camera there, a tip points at it (Coachmarks, tips.ts).
 *    Beside the name, once something has been spent, the group's stats
 *    (StatsScreen).
 * 2. Where the user stands: owed, owing or square, and what the group has
 *    spent together next to their share of it. It's the page's hero, on a
 *    pane of glass at the bottom of the cover (Hero.tsx). An expense that
 *    didn't save is said under it, above the tabs, so it shows on either.
 * 3. Two tabs (Tabs), once something has been spent. They stay at the top as
 *    the list scrolls under them (PinnedTabs). The group opens on Activity.
 *
 *    Settle up is who pays whom: every debt in the group, from groupDebts, so
 *    it is simplified into as few payments as there can be once the group
 *    turns that on (it starts off), which is switched under Manage alone. The
 *    card's last line says which of the two this is, and Why these payments?
 *    has what each comes to. The user's own rows act: Pay on what they owe,
 *    or Options when there is more than one way to pay it; Remind, and a payment to confirm (by UPI, or marked
 *    as paid on the group's link), on what they're owed. Every other row has
 *    Mark as settled, for a debt settled outside the app: anyone in the group
 *    may record that, all of it or part, and the history says who did. The
 *    payer has it in the sheet Pay opens, which asks how much too, or on the
 *    row when there is no way to pay the person here yet.
 *
 *    Activity is the expenses by day, each with what it meant for the user.
 *    See all opens the full history, which has payments and changes too.
 *
 * Add people is one sheet for everyone who isn't in yet: people asking to
 * join, the group's link to send from any app, someone added by name, and
 * the members with where each stands. Whoever opens the link picks their
 * name and is in, unless the group approves joins under Manage: then they
 * wait in that sheet, with a code, until someone here lets them in.
 *
 * It only talks about the ways to pay the person looking uses (payWays).
 * Someone who chose rupees alone sees no Lightning here, and someone who
 * chose bitcoin alone sees no UPI, except in a group kept in bitcoin, where
 * Lightning is the only way there is. A group kept in rupees, likewise,
 * shows UPI to someone who chose neither (dollars alone), and setting up
 * getting paid there turns rupees on for them.
 *
 * In a group kept in dollars or rials, marking a debt settled is an ordinary
 * way to settle it (settledByMarking). What the user owes has Settle, which
 * opens the sheet with Mark as settled, and Lightning when both can use it;
 * what they're owed has Remind and Mark as settled; and nobody has to set
 * anything up to be paid, so the card asking for it never shows.
 *
 * Add expense stays at the bottom however far the list has scrolled: it is
 * what the screen is opened for most.
 */

import { StatusBar } from 'expo-status-bar';
import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  canReceive,
  dateFormat,
  formatAmount,
  formatFiat,
  settledByMarking,
  UPI_CURRENCY,
  type Debt,
  type Expense,
  type ForeignAmount,
  type Member,
  type PaymentMode,
  type PayWays,
  type PendingJoin,
  type SupportedCurrency,
  type UpiProfile,
} from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import type { Invite } from '../bill/invite';
import { useBillScan, type BillScan, type ScanAsk } from '../bill/useBillScan';
import { toggleCurrency, turnsOnToGetPaid } from '../prefs/currencyPrefs';
import { chooseCurrencies, useCurrencyPrefs, usePayWays, useShowsNostr } from '../prefs/useCurrencyPrefs';
import { isLocalId, isUnconfirmed, marksFor, unsavedIn, type ExpenseMark, type Unsaved as UnsavedExpense } from '../data/changes';
import { reads, recent } from '../data/reads';
import {
  KEEP_CURRENT_MS,
  useAppData,
  useGroupChanges,
  useGroupSnapshot,
  useKeepCurrent,
  useReadAhead,
  useSyncStatus,
  useView,
  useViewPart,
} from '../data/useAppData';
import { groupViewFrom, upsert, withGroup, withMember, without, type GroupView } from '../data/views';
import { useMessageUp } from '../messages/MessageHost';
import { useActionKeys, useClient, usePaymentMode } from '../react/SattleProvider';
import { groupLinkToShare, groupLinkUrl } from '../react/useSettleFlow';
import { warmUpiApps } from '../upi/warmUpiApps';
import {
  Avatar,
  Badge,
  Button,
  ConfirmButton,
  Dialog,
  ErrorState,
  Glyph,
  Loading,
  Pill,
  Screen,
  Sheet,
  SheetBody,
  Toast,
  useToast,
} from './primitives';
import type { ExpenseStart } from './AddExpenseScreen';
import { useBack } from './backNavigation';
import { Coachmarks, type Coachmark } from './Coachmarks';
import { CoverArt } from './CoverArt';
import { heroInk, heroNet, Pane, useHeroSize } from './Hero';
import { currencyName } from './CurrencyPicker';
import { QrCode } from './QrCode';
import { MarkSettledForm } from './SettleAmount';
import { ShareVia } from './ShareVia';
import { Tabs, TABS_HEIGHT } from './Tabs';
import { coverFor, initialOf, makeStyles, radius, shadow, space, textSize, type, useColorMode, useColors, wash } from './theme';
import { markTipSeen, useOnce, useTipSeen } from './tips';

/** The two things a group is opened for. */
export type GroupTab = 'settle' | 'activity';

const TABS: ReadonlyArray<{ key: GroupTab; label: string }> = [
  { key: 'activity', label: 'Activity' },
  { key: 'settle', label: 'Settle up' },
];

/**
 * What puts the amount under "You owe", in one text, so it's read out in one go. A browser breaks
 * the line itself, which leaves the words as they'd be said: "You owe ₹300".
 */
const ONTO_ITS_LINE = Platform.OS === 'web' ? ' ' : '\n';
const ITS_LINE = Platform.OS === 'web' ? ({ display: 'block' } as object) : null;

export interface GroupDetailScreenProps {
  groupId: string;
  onBack: () => void;
  /** The tab to open on: the one it was left on, coming back from a screen of its own. Without it, Activity. */
  tab?: GroupTab;
  /** A tab was tapped. */
  onTab: (tab: GroupTab) => void;
  /** A bill to be scanned as the screen opens, or one that was shared with the app to be read. */
  scan?: ScanAsk;
  /** Something the app was opened for is being asked, over the page. A sheet of the group's own would hide it. */
  asked?: boolean;
  /** A sheet that isn't the group's own is over it. */
  covered?: boolean;
  /** The camera was on a group's invite, and not on a bill. */
  onInvite: (invite: Invite) => void;
  /**
   * Opens the form for a new expense. `userId` is who is signed in: the payer unless they say
   * otherwise. The form can start `from` an added expense that didn't save, or a bill just scanned.
   */
  onAddExpense: (members: Member[], currency: string, userId: string, groupName: string, from?: ExpenseStart) => void;
  /** Opens an expense to change or delete it. `userId` is who is signed in. */
  onEditExpense: (expense: Expense, members: Member[], currency: string, userId: string, groupName: string) => void;
  /** Opens the screen for renaming, leaving and deleting the group, and for its link and backup. */
  onManage: () => void;
  /** Opens the group's history: every expense added, changed or removed, and every debt settled. */
  onHistory: () => void;
  /** Opens the group's stats: what was spent, by whom, when and on what. */
  onStats: () => void;
  /** Opens Account, where the user sets up how they get paid. */
  onOpenWallet: () => void;
  onSettle: (debt: Debt, members: Member[], groupName: string, currency: string) => void;
}

/** What's open over the screen. */
type Over = { kind: 'people' } | { kind: 'remind'; debt: Debt } | { kind: 'mark'; debt: Debt } | { kind: 'why' } | null;

/**
 * How many of the user's own debts in a group have who to pay by UPI read
 * ahead. Someone rarely owes more people than this in one group, and each is
 * a request: past it, Pay by UPI asks when it's tapped, as it always did.
 */
const PAYEES_AHEAD = 3;
/** How new the group's link has to be for a sheet to open on it. While the group is up it's read again whenever its log says it changed. */
const LINK_HEAD_MS = 5 * 60_000;
/** Asked again, on coming back to the group, only once what was read is this old. */
const AHEAD_FRESH_MS = 30_000;
/** Manage and the history are a screen further off: they wait for what one tap opens. */
const AHEAD_LATER_MS = 1500;

/**
 * When the user last sent each reminder, by group and who it went to. Nothing
 * about a reminder reaches the server, since it went from the user's own app,
 * so this lasts as long as the app is open: enough to say "Reminded" on the
 * row and not to nag twice in a minute.
 */
const reminded = new Map<string, number>();

export function GroupDetailScreen({
  groupId,
  tab: tabAsked,
  onTab,
  scan: scanAsked,
  asked,
  covered,
  onInvite,
  onBack,
  onAddExpense,
  onEditExpense,
  onManage,
  onHistory,
  onStats,
  onOpenWallet,
  onSettle,
}: GroupDetailScreenProps) {
  useScreenView('Group', { groupId });
  const color = useColors();
  const s = useStyles();
  const mode = usePaymentMode();
  const prefs = useCurrencyPrefs();
  const insets = useSafeAreaInsets();
  const [over, setOver] = useState<Over>(null);
  useEffect(() => {
    if (asked) setOver(null);
  }, [asked]);
  const [toast, showToast] = useToast();
  // Its own header, so it says itself what Android's back button and the browser's do.
  useBack(onBack);

  // Whether the cover is still under the status bar, told to CoverStatusBar as the screen scrolls,
  // and whether the tabs have reached the top, told to PinnedTabs.
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(0);
  const viewHeight = useRef(0);
  const coverHeight = useRef(0);
  const aboveHeight = useRef(0);
  const overCover = useRef<((over: boolean) => void) | null>(null);
  const pinTabs = useRef<((pinned: boolean) => void) | null>(null);
  const onCoverLayout = useCallback((e: LayoutChangeEvent) => {
    coverHeight.current = e.nativeEvent.layout.height;
  }, []);
  // How far down the tabs reach the top: the cover, and what's said above them, with the gap under
  // it. The page rises over the cover by as much as it's padded at its top, so neither counts.
  const tabsReachTop = useCallback(
    () => coverHeight.current + aboveHeight.current - insets.top,
    [insets.top]
  );
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      scrolled.current = y;
      overCover.current?.(y + insets.top / 2 < coverHeight.current);
      pinTabs.current?.(coverHeight.current > 0 && y >= tabsReachTop() - 1);
    },
    [insets.top, tabsReachTop]
  );

  // Drawn from what the app already has (AppData): the group is up the moment it's tapped, and
  // the server is asked behind it. A payment can land while this is open (a guest paying a link,
  // someone else settling up), so it's kept current too, every few seconds, without a loading flash.
  // Only this group, and the two things about the user it needs: a sync that changed another
  // group, or nothing, doesn't draw this screen again.
  const appData = useAppData();
  const snap = useGroupSnapshot(groupId);
  const user = useViewPart((v) => v?.user);
  const upiProfile = useViewPart((v) => v?.upiProfile);
  const changes = useGroupChanges(groupId);
  useKeepCurrent(KEEP_CURRENT_MS, groupId);
  const data = useMemo(
    () => (snap && user && upiProfile ? groupViewFrom(snap, user, upiProfile) : undefined),
    [snap, user, upiProfile]
  );
  const marks = useMemo(() => marksFor(groupId, changes), [groupId, changes]);
  // Shown here once: if it goes from what's known while open, it was deleted or left elsewhere.
  const wasHere = useRef(false);
  useEffect(() => {
    if (data) wasHere.current = true;
  }, [data]);
  const unsaved = useMemo(() => unsavedIn(changes, snap, user?.id), [changes, snap, user?.id]);
  const sending = isUnconfirmed(groupId, changes);
  // What's owed is about to move with a change still to be confirmed: settling waits for it.
  const held = useCallback(() => {
    if (!sending) return false;
    showToast('Saving your last change. Try again in a moment.');
    return true;
  }, [sending, showToast]);
  const refresh = useCallback(() => void appData.sync([groupId]), [appData, groupId]);
  const ways = usePayWays(data?.currency);
  // The page's edges, and the pane's.
  const sizeOf = useHeroSize(4 * space.lg);

  // Only a tap changes it: paying the last debt leaves the user on Settle up.
  const [tab, setTab] = useState<GroupTab>(tabAsked ?? 'activity');
  // How tall the open tab is at least. Picked from the top of a scrolled page, a short one is made
  // to fill the screen, so that the tabs stay under the finger and don't drop back down the page.
  const [fill, setFill] = useState(0);
  const pickTab = (next: GroupTab) => {
    const top = tabsReachTop();
    const pinned = scrolled.current >= top - 1;
    // Each starts from its own top. Tapped again, the open one goes back to it.
    if (pinned) scroller.current?.scrollTo({ y: top, animated: next === tab });
    if (next === tab) return;
    setFill(pinned ? viewHeight.current - insets.top - TABS_HEIGHT - space.lg - space.xl : 0);
    setTab(next);
    onTab(next);
  };

  // What a tap here opens is read ahead, a moment after the group is up, so it opens on an
  // answer and not on a loading state. These are the things a group's screens show that the
  // sync doesn't carry. Reads only: the link is looked for, never made, and no invoice is asked
  // for. Each screen still asks for itself when it opens (reads.ts).
  //
  // First, what one tap opens and is acted on at once. Pay, then Pay by UPI: who to pay, for the
  // debts the user has a Pay button on, and the phone's UPI apps. Add people and Remind: the
  // group's link, which is also its QR code.
  const payees = useMemo(() => {
    if (!data || !ways.upi) return [];
    return data.debts
      .filter(
        (d) =>
          d.fromMemberId === data.myMemberId &&
          Boolean(data.members.find((m) => m.id === d.toMemberId)?.upi)
      )
      .slice(0, PAYEES_AHEAD)
      .map((d) => d.toMemberId);
  }, [data, ways.upi]);
  const payeesKey = payees.join(',');
  // The last time the group's log says its link was made, replaced or turned off: what was read
  // of the link before then isn't it any more.
  const linkChange = useMemo(() => {
    const log = snap?.log ?? [];
    for (let i = log.length - 1; i >= 0; i--) if (log[i]!.change.kind.startsWith('link_')) return log[i]!.id;
    return '';
  }, [snap?.log]);
  const linkChangeSeen = useRef<string | null>(null);
  const here = Boolean(data);
  useReadAhead(
    (warm) => {
      if (!here) return;
      for (const memberId of payees) void warm(reads.upiPayee(groupId, memberId), AHEAD_FRESH_MS);
      if (payees.length > 0) warmUpiApps();
      const changed = linkChangeSeen.current !== null && linkChangeSeen.current !== linkChange;
      linkChangeSeen.current = linkChange;
      void warm(reads.groupLink(groupId), changed ? undefined : AHEAD_FRESH_MS);
    },
    [groupId, here, payeesKey, linkChange]
  );
  // Then what is a screen further off: the history behind See all, and what Manage shows of the
  // link and the backup, each only where Manage shows it. Asked again only once what was read
  // is a minute old.
  const showsUpiOnLink = Boolean(snap && upiProfile?.upiId);
  const showsBackup = useShowsNostr();
  useReadAhead(
    (warm) => {
      if (!here) return;
      void warm(reads.history(groupId), 60_000);
      if (showsUpiOnLink) void warm(reads.upiOnGroupLink(groupId), 60_000);
      if (showsBackup) void warm(reads.ledgerBackup(groupId), 60_000);
    },
    [groupId, here, showsUpiOnLink, showsBackup],
    AHEAD_LATER_MS
  );

  // Kept the same between draws while the group is, so the Activity list (memo) isn't drawn again
  // for a toast, a sheet or a switch.
  const members = data?.members;
  const currency = data?.currency ?? 'INR';
  const nameOf = useCallback((id: string) => members?.find((m) => m.id === id)?.displayName ?? 'Someone', [members]);
  const fmt = useCallback((minor: number) => formatAmount(minor, currency), [currency]);
  const onEdit = useRef(onEditExpense);
  onEdit.current = onEditExpense;
  const openExpense = useCallback(
    (expense: Expense) => {
      if (!data) return;
      analytics.tap('Expense', { control: 'row' });
      // Still on its way: it has no id on the server to change yet.
      if (isLocalId(expense.id) || marks.get(expense.id)?.state === 'sending') return showToast('Still saving this one.');
      onEdit.current(expense, data.members, data.currency, data.userId, data.name);
    },
    [data, marks, showToast]
  );

  const seeAll = useRef(onHistory);
  seeAll.current = onHistory;
  const openHistory = useCallback(() => {
    analytics.tap('See all', { control: 'link' });
    seeAll.current();
  }, []);

  // From here a bill goes on to a new expense, with its items in it. The members and the name are the
  // group's as they are by then: it can take a while to find the right light.
  const scan = useBillScan({
    currency: data?.currency,
    asked: scanAsked,
    onInvite,
    onEnd: (scanned) => data && onAddExpense(data.members, data.currency, data.userId, data.name, { scanned }),
  });

  // Once on a device, that the camera's there, whether the app is new to them or only the camera is.
  // Not over anything else, or on the way to a scan they've asked for already.
  const cameraSpot = useRef<React.ComponentRef<typeof View>>(null);
  const messageUp = useMessageUp();
  const clear = !scan.popup && !scanAsked && !over && !asked && !covered && !messageUp;
  const cameraDue = useTipSeen('scanCamera') === false && scan.camera !== null;
  const tip = cameraDue && clear;
  const cameraTip = useMemo<Coachmark[]>(
    () => [
      {
        key: 'camera',
        target: cameraSpot,
        tag: 'New',
        title: 'Add an expense by scanning the bill',
        body: 'Items and GST are filled in. Tap who had what.',
        pad: 4,
        radius: 999,
      },
    ],
    []
  );
  // And once that its stats are, as soon as there are two expenses to compare. One tip a visit: it
  // waits for the next one where the camera's has just been up.
  const statsSpot = useRef<React.ComponentRef<typeof View>>(null);
  const toldOfCamera = useRef(false);
  if (cameraDue) toldOfCamera.current = true;
  const comparable = (data?.expenses.length ?? 0) > 1;
  const once = useOnce('statsButton', comparable && !toldOfCamera.current && clear);
  const statsTip = once.up && comparable && clear;
  const statsSteps = useMemo<Coachmark[]>(
    () => [
      {
        key: 'stats',
        target: statsSpot,
        tag: 'New',
        title: 'See where the money went',
        body: 'Who spent what, when and on what.',
        pad: 4,
        radius: 999,
      },
    ],
    []
  );

  if (!data) return wasHere.current ? <Gone onBack={onBack} /> : <NotYetHere groupId={groupId} onBack={onBack} />;

  const me = data.members.find((m) => m.id === data.myMemberId);
  // Under real payments, money lands in the payee's own wallet or address. Without one, a link can't be paid.
  const iCanReceive = me ? canReceive(me, mode) : false;
  const owingMe = data.debts.filter((d) => d.toMemberId === data.myMemberId).map((d) => nameOf(d.fromMemberId));
  const rupees = data.currency === UPI_CURRENCY;
  // Somewhere for what's owed to the user to land. Without it, paying from a link fails, so
  // there's nothing to remind anyone about until it's set up. A dollar debt can always be paid
  // outside Sattle, so there is nothing that has to be set up.
  const canBePaid = settledByMarking(data.currency) || iCanReceive || Boolean(rupees && data.upi.upiId);
  // A group paid in a currency they don't use: bitcoin, or rupees shown to someone who uses
  // neither. Account only offers a way to be paid in what they use, so setting it up turns it on.
  const turnsOn = turnsOnToGetPaid(data.currency, prefs);
  const setUpGettingPaid = () => {
    if (turnsOn) chooseCurrencies(toggleCurrency(prefs, turnsOn));
    onOpenWallet();
  };

  // Everyone, the user first, as the cover lists them.
  const people = [...data.members].sort((a, b) => Number(b.id === data.myMemberId) - Number(a.id === data.myMemberId));
  const memberLine = people.map((m) => (m.id === data.myMemberId ? 'You' : m.displayName)).join(', ');

  const simple = data.simplifyDebts ? data.debts : data.otherDebts;
  const direct = data.simplifyDebts ? data.otherDebts : data.debts;

  // With nothing spent there's nothing to settle either, so the page is one short list.
  const tabbed = data.expenses.length > 0;
  const tabs = <Tabs tabs={TABS} current={tab} onSelect={pickTab} />;
  const notSaved = unsaved.length > 0 && (
    <Unsaved
      expenses={unsaved}
      fmt={fmt}
      onRetry={(id) => {
        analytics.tap('Try again', { control: 'unsaved' });
        appData.retry(id);
      }}
      onEdit={(expense) => {
        analytics.tap('Edit', { control: 'unsaved' });
        onAddExpense(data.members, data.currency, data.userId, data.name, { draft: { expense, changeId: expense.id } });
      }}
      onDelete={(id) => {
        analytics.tap('Delete', { control: 'unsaved' });
        appData.discard(id);
      }}
    />
  );

  // Android has no modal views: while a popup or a tip is up, the group is out of a screen reader's reach.
  const under = (scan.popup || tip || statsTip) && Platform.OS === 'android' ? 'no-hide-descendants' : 'auto';

  return (
    <View style={s.screen}>
      <CoverStatusBar tell={overCover} />
      <ScrollView
        ref={scroller}
        contentContainerStyle={{ flexGrow: 1 }}
        onLayout={(e) => {
          viewHeight.current = e.nativeEvent.layout.height;
        }}
        onScroll={onScroll}
        scrollEventThrottle={16}
        // A drag in a tip's hole would pull what it points at out from under it.
        scrollEnabled={!tip && !statsTip}
        importantForAccessibility={under}
      >
        <Cover
          name={data.name}
          line={memberLine}
          waiting={data.waiting.length}
          camera={scan.camera}
          cameraSpot={cameraSpot}
          statsSpot={statsSpot}
          onBack={onBack}
          onPeople={() => setOver({ kind: 'people' })}
          onManage={onManage}
          onStats={tabbed ? onStats : undefined}
          onLayout={onCoverLayout}
        >
          {data.expenses.length === 0 ? (
            // Zero because nothing has happened yet, not because it was paid off.
            <>
              <Text style={s.standingTitle}>No expenses yet</Text>
              <Text style={s.standingSub}>Add the first one and you’ll see who owes what.</Text>
            </>
          ) : (
            <>
              {data.myNet === 0 ? (
                <View style={s.squareRow}>
                  <Glyph name="check" ink={heroInk.ink} size={20} weight={2.6} />
                  <Text style={s.standingTitle}>All square</Text>
                </View>
              ) : (
                <Text style={[s.standingTitle, { color: heroNet(data.myNet) }]}>
                  {data.myNet > 0 ? 'You’re owed' : 'You owe'}
                  {ONTO_ITS_LINE}
                  <Text style={[s.standingAmount, ITS_LINE, { fontSize: sizeOf(fmt(Math.abs(data.myNet))) }]}>{fmt(Math.abs(data.myNet))}</Text>
                </Text>
              )}
              <Text style={s.standingSub}>
                Spent together <Text style={s.num}>{fmt(data.spent)}</Text> · your share{' '}
                <Text style={s.num}>{fmt(data.myShare)}</Text>
              </Text>
            </>
          )}
        </Cover>

        <View style={s.body}>
          <View
            style={[s.above, tabbed && !!notSaved && s.aboveSaid]}
            onLayout={(e) => {
              aboveHeight.current = e.nativeEvent.layout.height;
            }}
          >
            {tabbed && notSaved}
          </View>

          {!tabbed ? (
            <View>
              <View style={s.activityHead}>
                <Text style={s.h2} accessibilityRole="header">
                  Activity
                </Text>
                <SeeAll onPress={openHistory} />
              </View>
              {notSaved || <Text style={s.emptyLine}>Nothing yet. Add the first one below.</Text>}
            </View>
          ) : (
            <>
              <View style={s.tabs}>{tabs}</View>
              <View style={[s.panel, { minHeight: fill }]}>
                {tab === 'activity' ? (
                  <ActivityList
                    expenses={data.expenses}
                    marks={marks}
                    myMemberId={data.myMemberId}
                    nameOf={nameOf}
                    fmt={fmt}
                    onOpen={openExpense}
                    onSeeAll={openHistory}
                  />
                ) : (
                  <>
                    {owingMe.length > 0 && !canBePaid && (
                      <GetPaidCard names={owingMe} ways={ways} turnsOn={turnsOn} onSetUp={setUpGettingPaid} />
                    )}
                    <View style={s.card}>
                      {data.debts.length === 0 ? (
                        <View style={s.square}>
                          <View style={s.squareMark}>
                            <Glyph name="check" ink={color.owed} size={22} weight={2.4} />
                          </View>
                          <Text style={s.squareText}>Everyone’s square. Nothing to pay.</Text>
                        </View>
                      ) : (
                        data.debts.map((debt) => (
                          <DebtRow
                            key={debt.id}
                            debt={debt}
                            data={data}
                            nameOf={nameOf}
                            mode={mode}
                            ways={ways}
                            onPay={() => {
                              if (!held()) onSettle(debt, data.members, data.name, data.currency);
                            }}
                            onAsk={() => {
                              if (!held()) onSettle(debt, data.members, data.name, data.currency);
                            }}
                            onRemind={canBePaid ? () => !held() && setOver({ kind: 'remind', debt }) : undefined}
                            onMark={() => !held() && setOver({ kind: 'mark', debt })}
                          />
                        ))
                      )}
                      {data.debts.length > 0 && (
                        <View style={s.cardFoot}>
                          <Text style={s.how}>{data.simplifyDebts ? 'Simplified' : 'As spent'}</Text>
                          <Pressable onPress={() => setOver({ kind: 'why' })} accessibilityRole="button" style={s.linkBtn}>
                            <Text style={s.link}>Why these payments?</Text>
                          </Pressable>
                        </View>
                      )}
                    </View>
                  </>
                )}
              </View>
            </>
          )}
        </View>
      </ScrollView>

      {tabbed && (
        <PinnedTabs tell={pinTabs} importantForAccessibility={under}>
          {tabs}
        </PinnedTabs>
      )}

      <View style={[s.footer, { paddingBottom: space.md + insets.bottom }]} importantForAccessibility={under}>
        <Button
          label="Add expense"
          variant="primary"
          onPress={() => onAddExpense(data.members, data.currency, data.userId, data.name)}
        />
      </View>

      <Toast text={toast} bottom={88 + insets.bottom} />

      <Sheet visible={over?.kind === 'people'} onClose={() => setOver(null)}>
        {over?.kind === 'people' && (
          <AddPeopleSheet
            groupId={groupId}
            data={data}
            mode={mode}
            ways={ways}
            onChanged={refresh}
            onClose={() => setOver(null)}
          />
        )}
      </Sheet>

      <Sheet visible={over?.kind === 'remind'} onClose={() => setOver(null)}>
        {over?.kind === 'remind' && (
          <RemindSheet
            groupId={groupId}
            groupName={data.name}
            name={nameOf(over.debt.fromMemberId)}
            amount={fmt(over.debt.amount)}
            byMarking={settledByMarking(data.currency)}
            onSent={(note) => {
              reminded.set(remindKey(data.userId, groupId, over.debt.fromMemberId), Date.now());
              setOver(null);
              showToast(note);
            }}
            onClose={() => setOver(null)}
          />
        )}
      </Sheet>

      {/* Out here, not in the row: a sheet inside the scroll would have its first tap taken to put the keyboard away. */}
      <Sheet visible={over?.kind === 'mark'} onClose={() => setOver(null)}>
        {over?.kind === 'mark' && (
          <MarkSettledSheet
            // What's owed now, if it changed while the sheet was up. Gone, the server says so.
            debt={data.debts.find((d) => d.id === over.debt.id) ?? over.debt}
            currency={data.currency}
            fromName={over.debt.fromMemberId === data.myMemberId ? null : nameOf(over.debt.fromMemberId)}
            toName={over.debt.toMemberId === data.myMemberId ? null : nameOf(over.debt.toMemberId)}
            held={held}
            onSettled={() => {
              setOver(null);
              refresh();
            }}
            onClose={() => setOver(null)}
          />
        )}
      </Sheet>

      <Dialog visible={over?.kind === 'why'} title="Why these payments?" onClose={() => setOver(null)}>
        <WhyPayments
          members={people}
          myMemberId={data.myMemberId}
          nets={data.nets}
          fmt={fmt}
          direct={direct.length}
          simple={simple.length}
          simplified={data.simplifyDebts}
        />
        <Button label="Got it" variant="primary" onPress={() => setOver(null)} />
      </Dialog>

      {tip && (
        <Coachmarks
          steps={cameraTip}
          at={0}
          onEnd={(how) => {
            markTipSeen('scanCamera');
            analytics.action('scan tip', { outcome: how });
          }}
          // Long enough to see the group first.
          delay={300}
          label="Scan a bill"
        />
      )}
      {statsTip && (
        <Coachmarks
          steps={statsSteps}
          at={0}
          onShow={once.shown}
          onEnd={(how) => {
            once.end();
            analytics.action('stats tip', { outcome: how });
          }}
          // The second expense can come in from someone else, with the page scrolled down.
          scroller={{ view: scroller, offset: scrolled }}
          delay={300}
          label="Group stats"
        />
      )}
      {scan.popup}
    </View>
  );
}

/** "1 member", "3 members". */
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Om", "Om and N", "Om, N and Aman". */
function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** By account as well, so signing in as someone else on the same device doesn't carry them over. */
const remindKey = (userId: string, groupId: string, memberId: string) => `${userId}:${groupId}:${memberId}`;

/**
 * The status bar's icons, white while the cover is under them like everything
 * else on it, and the theme's own once the cover has scrolled away. The app's
 * StatusBar (App.tsx) is the theme's, and comes back when this screen goes.
 * It keeps its own state, so scrolling draws only this.
 */
function CoverStatusBar({ tell }: { tell: React.MutableRefObject<((over: boolean) => void) | null> }) {
  const dark = useColorMode() === 'dark';
  const [over, setOver] = useState(true);
  useEffect(() => {
    tell.current = setOver;
    return () => {
      tell.current = null;
    };
  }, [tell]);
  return <StatusBar style={over || dark ? 'light' : 'dark'} />;
}

/**
 * The tabs, held at the top while the page scrolls under them, so the other
 * one is a tap away from anywhere in a long list. It keeps its own state, as
 * CoverStatusBar does.
 */
function PinnedTabs({
  tell,
  importantForAccessibility,
  children,
}: {
  tell: React.MutableRefObject<((pinned: boolean) => void) | null>;
  importantForAccessibility: 'auto' | 'no-hide-descendants';
  children: React.ReactNode;
}) {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    tell.current = setPinned;
    return () => {
      tell.current = null;
    };
  }, [tell]);
  if (!pinned) return null;
  return (
    <View style={[s.pinned, { paddingTop: insets.top }]} importantForAccessibility={importantForAccessibility}>
      {children}
    </View>
  );
}

/** To the group's full history. */
function SeeAll({ onPress }: { onPress: () => void }) {
  const s = useStyles();
  return (
    <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel="See all activity" style={s.linkBtn}>
      <Text style={s.link}>See all</Text>
    </Pressable>
  );
}

/**
 * The top of the group: its colour, with panes of glass drawn on it so it
 * reads as the group's own and not a plain bar (CoverArt), then its letter,
 * name and who is in it, and on a pane under those, where the user stands.
 * White holds 4.5:1 wherever it's written there, and the status bar's icons
 * are white on it too (CoverStatusBar).
 */
function Cover({
  name,
  line,
  waiting,
  camera,
  cameraSpot,
  statsSpot,
  onBack,
  onPeople,
  onManage,
  onStats,
  onLayout,
  children,
}: {
  name: string;
  line: string;
  waiting: number;
  /** Null where a bill can't be scanned. */
  camera: BillScan['camera'];
  /** Where the camera is, for the tip that points at it. */
  cameraSpot: React.RefObject<React.ComponentRef<typeof View> | null>;
  /** And where the stats are, for theirs. */
  statsSpot: React.RefObject<React.ComponentRef<typeof View> | null>;
  onBack: () => void;
  onPeople: () => void;
  onManage: () => void;
  /** Absent until something has been spent. */
  onStats?: () => void;
  onLayout: (e: LayoutChangeEvent) => void;
  /** What's on the pane. */
  children: React.ReactNode;
}) {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const cover = coverFor(name);
  const over = '#00000029';
  return (
    <View style={[s.cover, { backgroundColor: cover.bg, paddingTop: insets.top + space.md }]} onLayout={onLayout}>
      <CoverArt cover={cover} plain />
      <View style={s.coverBar}>
        <Glyph name="back" label="Back to groups" onPress={onBack} ink="#FFFFFF" on={over} weight={2.2} />
        <View style={s.coverActions}>
          {camera && (
            <View ref={cameraSpot} collapsable={false}>
              <Glyph name="camera" label="Scan bill" onPress={camera.onPress} ink="#FFFFFF" on={over} weight={1.8} />
            </View>
          )}
          <Glyph
            name="addPerson"
            label={waiting ? `Add people, ${waiting} waiting to join` : 'Add people'}
            onPress={onPeople}
            ink="#FFFFFF"
            on={over}
            weight={1.8}
          >
            {waiting > 0 && (
              <View style={s.waitingBadge} pointerEvents="none">
                <Text style={[s.waitingCount, { color: cover.bg }]}>{waiting}</Text>
              </View>
            )}
          </Glyph>
          <Glyph name="more" label="Manage group" onPress={onManage} ink="#FFFFFF" on={over} />
        </View>
      </View>
      <View style={s.coverTitle}>
        <View style={s.coverTile} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={[s.coverLetter, { color: cover.bg }]}>{initialOf(name)}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.coverName} accessibilityRole="header" numberOfLines={2}>
            {name}
          </Text>
          <Text style={s.coverLine} numberOfLines={1}>
            {line}
          </Text>
        </View>
        {onStats && (
          <View ref={statsSpot} collapsable={false}>
            <Glyph name="stats" label="Stats" onPress={onStats} ink="#FFFFFF" on={over} weight={2.6} />
          </View>
        )}
      </View>
      <Pane>{children}</Pane>
    </View>
  );
}

/**
 * One debt in Who pays whom. The user's own act: what they owe has Pay, or
 * Options when there is more than one way to pay the person, or Settle in a
 * group kept in dollars, where marking it settled is all there is. Someone
 * who can't be paid here yet has no button, since there is nothing to pay
 * with: under them is why, with Invite or Remind, and Mark as settled. What
 * the user is owed has Remind. Mark as settled is under every debt but the
 * ones with a button to pay: there it is in the sheet the button opens.
 */
function DebtRow({
  debt,
  data,
  nameOf,
  mode,
  ways,
  onPay,
  onAsk,
  onRemind,
  onMark,
}: {
  debt: Debt;
  data: GroupView;
  nameOf: (id: string) => string;
  mode: PaymentMode;
  ways: PayWays;
  onPay: () => void;
  /** Invite or Remind, on what the user owes someone who can't be paid here yet: the sheet that says how. */
  onAsk: () => void;
  /** Absent while the user has nowhere to be paid: the card above says to set that up first. */
  onRemind?: () => void;
  /** Mark as settled, on any debt the user has no button to pay: it asks how much (MarkSettledSheet). */
  onMark: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  const mineOut = debt.fromMemberId === data.myMemberId;
  const mineIn = debt.toMemberId === data.myMemberId;
  const fromName = nameOf(debt.fromMemberId);
  const toName = nameOf(debt.toMemberId);

  const payee = data.members.find((m) => m.id === debt.toMemberId);
  // UPI is a way to pay someone who has no wallet here, as long as the group is in rupees.
  // Either way counts only if it is one the user is shown.
  const takesUpi = ways.upi && Boolean(payee?.upi);
  const takesLightning = ways.lightning && Boolean(payee && canReceive(payee, mode));
  // Can be paid outside Sattle, whoever it's to: nothing they have to set up.
  const byMarking = settledByMarking(data.currency);
  const cannotReceive = mineOut && payee && !byMarking && !takesLightning && !takesUpi;
  const sentAt = reminded.get(remindKey(data.userId, debt.groupId, debt.fromMemberId));

  return (
    <View style={s.debt}>
      <View style={s.debtRow}>
        <Avatar name={fromName} me={mineOut} size={32} />
        <Text style={s.debtLine}>
          {mineOut ? 'You' : fromName} <Text style={s.muted}>{mineOut ? 'pay' : 'pays'}</Text>{' '}
          {mineIn ? 'you' : toName}
        </Text>
        <Text style={[s.debtAmount, { color: mineIn ? color.owed : mineOut ? color.owe : color.ink }]}>
          {formatAmount(debt.amount, data.currency)}
        </Text>
        {mineOut && !cannotReceive && (
          <Pill
            label={byMarking ? 'Settle' : takesUpi && takesLightning ? 'Options' : 'Pay'}
            variant="primary"
            accessibilityLabel={
              byMarking ? `Settle with ${toName}` : takesUpi && takesLightning ? `Options for paying ${toName}` : `Pay ${toName}`
            }
            onPress={onPay}
          />
        )}
        {mineIn && onRemind && (
          <Pill
            label={sentAt ? 'Reminded' : 'Remind'}
            variant={sentAt ? 'soft' : 'outline'}
            track="Remind"
            accessibilityLabel={sentAt ? `Remind ${fromName} again, last reminded ${ago(new Date(sentAt).toISOString())}` : `Remind ${fromName}`}
            onPress={onRemind}
          />
        )}
      </View>
      {cannotReceive && payee && (
        <View style={[s.under, s.settledUnder]}>
          <Text style={s.note}>{cannotReceiveNote(payee, mode, ways)}</Text>
          <View style={s.asks}>
            <Pressable
              onPress={onAsk}
              accessibilityRole="button"
              accessibilityLabel={payee.claimedByUserId ? `Remind ${toName}` : `Invite ${toName}`}
              style={s.linkBtn}
            >
              <Text style={s.link}>{payee.claimedByUserId ? 'Remind' : 'Invite'}</Text>
            </Pressable>
            <Pressable onPress={onMark} accessibilityRole="button" style={s.linkBtn}>
              <Text style={s.link}>Mark as settled</Text>
            </Pressable>
          </View>
        </View>
      )}
      {!mineOut && (
        <View style={[s.under, !mineIn && s.settledUnder]}>
          <View style={s.settledRow}>
            <Text style={s.note}>
              {mineIn ? (byMarking ? 'Paid you back?' : 'Paid you another way?') : byMarking ? 'Already paid?' : 'Paid another way?'}
            </Text>
            <Pressable onPress={onMark} accessibilityRole="button" style={s.linkBtn}>
              <Text style={s.link}>Mark as settled</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

/** The group went while it was open: deleted by someone in it, or left from another of the user's devices. */
function Gone({ onBack }: { onBack: () => void }) {
  const s = useStyles();
  return (
    <Screen title="Group" onBack={onBack}>
      <View style={{ gap: space.md }}>
        <Text style={s.emptyLine}>This group isn’t here any more. It was deleted, or you left it on another device.</Text>
        <Button label="Back to groups" onPress={onBack} />
      </View>
    </Screen>
  );
}

/**
 * The group screen before the group is known: just joined or made, say, or
 * the app's very first read. Its sync is asked for here, and it's only gone
 * once one since has finished without it. On its own, so the syncs this
 * watches don't draw the group screen itself.
 */
function NotYetHere({ groupId, onBack }: { groupId: string; onBack: () => void }) {
  const appData = useAppData();
  const status = useSyncStatus();
  // Whether the sync asked for here has finished. sync() resolves once one that started after
  // the asking, and covers this group, has: then, still not here means not the user's.
  const [answered, setAnswered] = useState(false);
  const ask = useCallback(() => {
    setAnswered(false);
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const once = () => {
      void appData.sync([groupId]).then((used) => {
        if (!live) return;
        // Set aside (an add of this device's was on its way), or it failed: asked again in a moment,
        // and only then is it said, from what that one found.
        if (used || appData.getStatus().error) setAnswered(true);
        else again = setTimeout(once, 1000);
      });
    };
    once();
    return () => {
      live = false;
      if (again) clearTimeout(again);
    };
  }, [appData, groupId]);
  useEffect(ask, [ask]);
  if (answered) {
    return (
      <Screen title="Group" onBack={onBack}>
        <ErrorState
          message={status.error?.message ?? 'That group doesn’t exist.'}
          error={status.error}
          onRetry={() => void ask()}
        />
      </Screen>
    );
  }
  return (
    <Screen title="Loading…" onBack={onBack}>
      <Loading lines={4} />
    </Screen>
  );
}

/** The expenses, newest first, under the day each was added. */
function Activity({
  expenses,
  marks,
  myMemberId,
  nameOf,
  fmt,
  onOpen,
  onSeeAll,
}: {
  expenses: Expense[];
  /** Expenses this device has saved that the server hasn't confirmed yet. */
  marks: Map<string, ExpenseMark>;
  myMemberId: string | null;
  nameOf: (id: string) => string;
  fmt: (minor: number) => string;
  onOpen: (expense: Expense) => void;
  onSeeAll: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  // A long list is drawn in two goes: the newest first, so the screen is up at once, and the
  // rest a moment later. Opening a group is a tap people make all day; it shouldn't wait on rows
  // far below the fold.
  const [whole, setWhole] = useState(expenses.length <= FIRST_ROWS);
  useEffect(() => {
    if (whole) return;
    const t = setTimeout(() => startTransition(() => setWhole(true)), 0);
    return () => clearTimeout(t);
  }, [whole]);
  const shown = whole ? expenses : expenses.slice(0, FIRST_ROWS);
  const days: Array<{ key: string; label: string; date: string; items: Expense[] }> = [];
  for (const e of shown) {
    const key = new Date(e.createdAt).toDateString();
    const last = days[days.length - 1];
    if (last?.key === key) last.items.push(e);
    else days.push({ key, ...dayLabel(e.createdAt), items: [e] });
  }
  return (
    <View style={{ gap: space.md }}>
      {days.map((day, d) => (
        <View key={day.key} style={{ gap: space.sm }}>
          <View style={d === 0 ? s.firstDay : null}>
            <Text style={s.dayLabel}>
              {day.label}
              {day.date ? <Text style={s.dayDate}> {day.date}</Text> : null}
            </Text>
            {d === 0 && <SeeAll onPress={onSeeAll} />}
          </View>
          <View style={s.listCard}>
            {day.items.map((expense, i) => {
              const mine = expense.parts.find((p) => p.memberId === myMemberId)?.amount ?? 0;
              const paidByMe = expense.paidByMemberId === myMemberId;
              const lent = paidByMe ? expense.amount - mine : 0;
              // Each side says what it came to for the user; one that was theirs alone says what it cost.
              const side = paidByMe
                ? lent > 0
                  ? { label: 'you lent', amount: lent, tone: color.owed }
                  : { label: 'just you', amount: expense.amount, tone: color.ink }
                : mine > 0
                  ? { label: 'you borrowed', amount: mine, tone: color.owe }
                  : { label: 'not in this', amount: null, tone: color.inkMuted };
              return (
                <Pressable
                  key={expense.id}
                  onPress={() => onOpen(expense)}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    s.expenseRow,
                    i < day.items.length - 1 && s.rowLine,
                    pressed && { backgroundColor: color.surfaceSunken },
                  ]}
                >
                  <View style={s.expenseTile} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <Text style={s.expenseLetter}>{initialOf(expense.description)}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={s.expenseName} numberOfLines={1}>
                      {expense.description}
                    </Text>
                    <Text style={s.expenseMeta} numberOfLines={1}>
                      {paidByMe ? 'You' : nameOf(expense.paidByMemberId)} paid{' '}
                      {expense.original ? formatFiat(expense.original.amount, expense.original.currency) : fmt(expense.amount)} ·{' '}
                      {markLine(marks.get(expense.id)) ?? clock(expense.createdAt)}
                    </Text>
                    <Text style={s.expenseMeta} numberOfLines={1}>
                      {/* Paid in another currency: what it came to in the group's. */}
                      {expense.original && `${fmt(expense.amount)} `}
                      {splitSummary(expense, nameOf)}
                    </Text>
                  </View>
                  <View style={s.expenseSide}>
                    <Text style={[s.sideLabel, { color: side.tone }]}>{side.label}</Text>
                    {side.amount !== null && (
                      <Text style={[s.sideAmount, { color: side.tone }]}>{fmt(side.amount)}</Text>
                    )}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

/** The same list, drawn again only when what it's given changes. */
const ActivityList = React.memo(Activity);

/** Rows drawn before the rest of a long Activity list. */
const FIRST_ROWS = 20;

/** What a row says in place of its time while it's this device's and not yet on the server. */
function markLine(mark: ExpenseMark | undefined): string | null {
  if (!mark) return null;
  return mark.state === 'sending' ? 'Saving…' : 'Not saved yet, trying again';
}

/**
 * Expenses added here that didn't save: the server refused them, or the app
 * couldn't reach it and gave up for now. They count in nothing until they're
 * in, so each says so, with a way to send it again or let it go.
 */
function Unsaved({
  expenses,
  fmt,
  onRetry,
  onEdit,
  onDelete,
}: {
  expenses: UnsavedExpense[];
  fmt: (minor: number) => string;
  onRetry: (id: string) => void;
  /** Opens the form on it: what the server said no to is changed there, then saved afresh. */
  onEdit: (expense: Expense) => void;
  onDelete: (id: string) => void;
}) {
  const s = useStyles();
  return (
    <View style={[s.listCard, s.unsavedCard]} accessibilityLabel="Not saved">
      {expenses.map(({ expense, reason, unanswered }, i) => (
        <View key={expense.id} style={[s.unsavedRow, i < expenses.length - 1 && s.rowLine]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={s.expenseName} numberOfLines={1}>
              {expense.description}
            </Text>
            <Text style={s.unsavedNote} numberOfLines={3}>
              {fmt(expense.amount)} · Not saved. {reason} It isn’t in anyone’s balance until it is.
            </Text>
          </View>
          {unanswered ? (
            <Pill
              label="Try again"
              variant="primary"
              accessibilityLabel={`Try saving ${expense.description} again`}
              onPress={() => onRetry(expense.id)}
            />
          ) : (
            <Pill label="Edit" variant="primary" accessibilityLabel={`Edit ${expense.description}`} onPress={() => onEdit(expense)} />
          )}
          <Pill label="Delete" accessibilityLabel={`Delete ${expense.description}`} track="Delete unsaved" onPress={() => onDelete(expense.id)} />
        </View>
      ))}
    </View>
  );
}

/** "Today", "Yesterday", "Tuesday" within the week, then the date. */
function dayLabel(iso: string): { label: string; date: string } {
  const d = new Date(iso);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  const weekday = dateFormat('en-GB', { weekday: 'long' }).format(d);
  const date = dateFormat('en-GB', { day: 'numeric', month: 'short' }).format(d);
  if (days === 0) return { label: 'Today', date: `${weekday.slice(0, 3)} ${date}` };
  if (days === 1) return { label: 'Yesterday', date: `${weekday.slice(0, 3)} ${date}` };
  if (days > 1 && days < 7) return { label: weekday, date };
  return { label: dateFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(d), date: '' };
}

/** "8:40 pm". */
function clock(iso: string): string {
  const d = new Date(iso);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** Each person's total, which simplifying never changes, and how many payments it takes each way. */
function WhyPayments({
  members,
  myMemberId,
  nets,
  fmt,
  direct,
  simple,
  simplified,
}: {
  members: Member[];
  myMemberId: string | null;
  nets: Map<string, number>;
  fmt: (minor: number) => string;
  direct: number;
  simple: number;
  /** Whether the group simplifies its debts now. If not, this says where it's turned on. */
  simplified: boolean;
}) {
  const s = useStyles();
  const rows = members.filter((m) => (nets.get(m.id) ?? 0) !== 0);
  return (
    <View style={{ gap: space.md }}>
      <Text style={s.whyBody}>
        Simplify debts{simplified ? '' : ', under Manage,'} only changes who pays whom. Each person’s total stays exactly
        the same:
      </Text>
      <View style={s.table}>
        <View style={[s.tableRow, s.tableHead]}>
          <Text style={[s.tableCell, s.tableHeadText, { flex: 1.1 }]}>Person</Text>
          <Text style={[s.tableCell, s.tableHeadText, s.right]}>As spent</Text>
          <Text style={[s.tableCell, s.tableHeadText, s.right]}>Simplified</Text>
        </View>
        {rows.map((m) => {
          const net = nets.get(m.id) ?? 0;
          const you = m.id === myMemberId;
          const who = `${you ? 'You' : m.displayName} ${net > 0 ? (you ? 'get back' : 'gets back') : you ? 'pay' : 'pays'}`;
          return (
            <View key={m.id} style={s.tableRow}>
              <Text style={[s.tableCell, { flex: 1.1 }]}>{who}</Text>
              <Text style={[s.tableCell, s.tableNum]}>{fmt(Math.abs(net))}</Text>
              <Text style={[s.tableCell, s.tableNum]}>{fmt(Math.abs(net))}</Text>
            </View>
          );
        })}
        <View style={s.tableRow}>
          <Text style={[s.tableCell, s.tableStrong, { flex: 1.1 }]}>Payments</Text>
          <Text style={[s.tableCell, s.tableStrong, s.tableNum]}>{direct}</Text>
          <Text style={[s.tableCell, s.tableStrong, s.tableNum]}>{simple}</Text>
        </View>
      </View>
    </View>
  );
}

/**
 * People owe the user, and there is nowhere for them to pay it: no wallet or
 * Lightning address, and in a rupee group no UPI ID either. Without this, the
 * people owing are told they can't pay here yet and the user never finds out why.
 * It names only the ways the user is shown, which are the ones Account will offer.
 */
function GetPaidCard({
  names,
  ways,
  turnsOn,
  onSetUp,
}: {
  names: string[];
  ways: PayWays;
  /**
   * The currency this group is paid in that they don't use yet, bitcoin or rupees: setting up is
   * what starts them using it.
   */
  turnsOn: SupportedCurrency | null;
  onSetUp: () => void;
}) {
  const s = useStyles();
  const who = listNames(names);
  return (
    <View style={[s.card, s.getPaid]}>
      <Text style={s.getPaidTitle}>{who} can’t pay you yet</Text>
      <Text style={s.getPaidBody}>
        {!ways.lightning ? 'Add your UPI ID so they can pay you.' : 'Add a way to get paid so they can pay you.'}
      </Text>
      {turnsOn && <Text style={s.note}>This also turns on {currencyName(turnsOn)} for you.</Text>}
      <Button label="Set up getting paid" variant="primary" onPress={onSetUp} />
    </View>
  );
}

/**
 * A reminder, written for the user and sent by them from any app they use.
 * Sattle sends nothing: the person may not have the app, and a message from
 * a friend gets read.
 */
/**
 * The address of the group's link, if the group's screen read it ahead not
 * long ago, for a sheet to open on. Null when it didn't, or the group has no
 * link yet: the sheet then waits for its own asking, which makes one.
 */
function linkAhead(appData: ReturnType<typeof useAppData>, groupId: string): string | null {
  const link = recent(appData, reads.groupLink(groupId), LINK_HEAD_MS)?.value;
  return link ? groupLinkUrl(link) : null;
}

function RemindSheet({
  groupId,
  groupName,
  name,
  amount,
  byMarking,
  onSent,
  onClose,
}: {
  groupId: string;
  groupName: string;
  name: string;
  amount: string;
  /** The group is kept in dollars: they pay however they like, and the link only marks it paid. */
  byMarking: boolean;
  onSent: (note: string) => void;
  onClose: () => void;
}) {
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  // The group's screen read the link ahead: the message is there as the sheet opens. It's looked
  // for again below all the same, and made if there's none, and what that says is what's sent.
  const [url, setUrl] = useState<string | null>(() => linkAhead(appData, groupId));
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    groupLinkToShare(client, groupId).then(
      (link) => live && setUrl(link.url),
      (e) => live && setFailed(e instanceof Error ? e.message : 'Couldn’t make a link. Try again.')
    );
    return () => {
      live = false;
    };
  }, [client, groupId]);

  const message = byMarking
    ? `Hey ${name}, your share for ${groupName} comes to ${amount}. Pay me back whenever you get a sec, however suits you. It’s all here, no app needed: ${url ?? ''}`
    : `Hey ${name}, your share for ${groupName} comes to ${amount}. Pay whenever you get a sec, no app needed: ${url ?? ''}`;

  return (
    <SheetBody title={`Remind ${name}`} subtitle="Sent by you, from any app you use. You can change it before it goes.">
      {failed ? (
        <ErrorState message={failed} />
      ) : !url ? (
        <Loading lines={2} />
      ) : (
        <>
          <View style={s.bubble}>
            <Text style={s.bubbleText}>{message}</Text>
          </View>
          <ShareVia message={message} label="Send with" onDone={(_, note) => onSent(note)} />
        </>
      )}
      <Button label="Not now" variant="quiet" onPress={onClose} />
    </SheetBody>
  );
}

/**
 * Everyone who isn't in the group yet, and everyone who is. In order: people
 * waiting to be let in, since someone is waiting on that; the group's link,
 * which is how most people join; adding someone by name, from the user's
 * other groups or typed; and the members, with where each stands.
 */
function AddPeopleSheet({
  groupId,
  data,
  mode,
  ways,
  onChanged,
  onClose,
}: {
  groupId: string;
  data: GroupView;
  mode: PaymentMode;
  ways: PayWays;
  onChanged: () => void;
  onClose: () => void;
}) {
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  // Read ahead by the group's screen: the link, and its QR code, are there as the sheet opens.
  const [link, setLink] = useState<{ url: string } | { failed: string } | null>(() => {
    const url = linkAhead(appData, groupId);
    return url ? { url } : null;
  });
  const [note, setNote] = useState<string | null>(null);
  const [qr, setQr] = useState(false);
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const view = useView();

  // The group's one link. Opening this makes it if there isn't one, as Invite always has.
  useEffect(() => {
    let live = true;
    groupLinkToShare(client, groupId).then(
      (l) => {
        // Manage opens on it too, rather than on a "no link yet" read before this made one. Memory only: it's a key.
        appData.remember(reads.groupLink(groupId).key, l.link);
        // The same link as it opened on, usually: then there's nothing to draw again.
        if (live) setLink((was) => (was && 'url' in was && was.url === l.url ? was : { url: l.url }));
      },
      (e) => live && setLink({ failed: e instanceof Error ? e.message : 'Couldn’t make a link. Try again.' })
    );
    return () => {
      live = false;
    };
  }, [client, groupId, appData]);

  // People from the user's other groups, to add with a tap. Names only: Sattle has no contacts.
  // The app already has every group's members (AppData), so this asks the server for nothing.
  // Who's already here is left out as it's drawn.
  const suggest = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ name: string; from: string }> = [];
    for (const { group, members } of (view?.groups ?? []).filter((x) => x.group.id !== groupId).slice(0, 8)) {
      for (const m of members) {
        const key = m.displayName.toLowerCase();
        if (m.claimedByUserId === data.userId || seen.has(key)) continue;
        seen.add(key);
        out.push({ name: m.displayName, from: group.name });
      }
    }
    return out;
  }, [view, groupId, data.userId]);
  const here = new Set(data.members.map((m) => m.displayName.toLowerCase()));
  const shown = suggest.filter((x) => !here.has(x.name.toLowerCase())).slice(0, 6);

  // On a dollar group's page a debt can always be marked paid, and only sometimes be paid.
  const see = settledByMarking(data.currency)
    ? 'See what you owe, and mark it paid once you have, no app needed.'
    : 'See what you owe and pay it, no app needed.';
  const message =
    link && 'url' in link
      ? `Here’s what we’ve split in "${data.name}". ${see} To join the group, tap Join there and ${
          data.approveJoins ? 'I’ll let you in' : 'pick your name'
        }: ${link.url}`
      : '';

  return (
    <SheetBody title="Add people" subtitle={`to ${data.name}`} onClose={onClose}>
      {data.waiting.length > 0 && (
        <View style={s.section} accessibilityLabel="Waiting to join">
          <Text style={s.h3}>Waiting to join · {data.waiting.length}</Text>
          {data.waiting.map((req) => (
            <JoinRequestCard
              key={req.id}
              groupId={groupId}
              request={req}
              // Two people asking to be one name: the code is how to tell which is real.
              twin={data.waiting.some((x) => x.id !== req.id && x.existing && req.existing && x.name === req.name)}
              groupName={data.name}
              onChanged={onChanged}
            />
          ))}
        </View>
      )}

      <View style={s.section}>
        <Text style={s.h3}>Share the group link</Text>
        {link === null ? (
          <Loading lines={1} />
        ) : 'failed' in link ? (
          <ErrorState message={link.failed} />
        ) : (
          <>
            <View style={s.linkBox}>
              <Glyph name="link" size={18} />
              <Text style={s.linkText} selectable numberOfLines={1}>
                {link.url}
              </Text>
            </View>
            <ShareVia message={message} copy={link.url} label="Share the link with" onDone={(_, line) => setNote(line)} />
            {note && <Text style={s.note}>{note}</Text>}
            <Text style={s.note}>
              {data.approveJoins
                ? 'Anyone with the link can see the group and pay. To join, someone here lets them in.'
                : 'Anyone with the link can see the group, pay, and join. No app needed.'}
            </Text>
            <Pressable onPress={() => setQr(!qr)} accessibilityRole="button" style={s.linkBtn}>
              <Text style={s.link}>{qr ? 'Hide QR code' : 'Show QR code'}</Text>
            </Pressable>
            {qr && (
              <View style={s.qr}>
                <QrCode value={link.url} size={200} />
              </View>
            )}
          </>
        )}
      </View>

      <View style={[s.section, s.sectionRule]}>
        <Text style={s.h3}>Add someone yourself</Text>
        <AddMember
          groupId={groupId}
          suggest={shown}
          onAdded={(name) => {
            setLastAdded(name);
            onChanged();
          }}
        />
        <View style={s.infoBox}>
          <Glyph name="info" size={18} />
          <Text style={s.infoText}>
            {lastAdded
              ? `${lastAdded} starts at nothing owed and isn’t in earlier expenses. Add them to any they shared.`
              : 'New people start at nothing owed and aren’t added to earlier expenses. You can add them to any they shared.'}
          </Text>
        </View>
      </View>

      <View style={[s.section, s.sectionRule, { gap: 0 }]}>
        <Text style={[s.h3, { marginBottom: space.xs }]}>In this group · {data.members.length}</Text>
        {data.members.map((member) => (
          <View key={member.id}>
            <MemberRow
              member={member}
              isMe={member.id === data.myMemberId}
              mode={mode}
              ways={ways}
              // Before any expense there is nothing to be square about.
              net={data.expenses.length > 0 ? (data.nets.get(member.id) ?? 0) : undefined}
              currency={data.currency}
            />
            {data.removable.has(member.id) && (
              <View style={s.memberAction}>
                <ConfirmButton
                  label={`Remove ${member.displayName}`}
                  confirmLabel={`Yes, remove ${member.displayName}`}
                  track="Remove member"
                  onConfirm={async () => {
                    await keys.run('remove-member', { groupId, id: member.id }, (k) =>
                      client.removeMember(groupId, member.id, k)
                    );
                    appData.known(
                      (v) =>
                        withGroup(v, groupId, (g) => ({
                          ...g,
                          group: { ...g.group, memberIds: g.group.memberIds.filter((id) => id !== member.id) },
                          members: without(g.members, member.id),
                        })),
                      groupId
                    );
                    onChanged();
                  }}
                />
              </View>
            )}
          </View>
        ))}
      </View>

      <Button label="Done" variant="primary" onPress={onClose} />
    </SheetBody>
  );
}

/**
 * Someone asking to join. They can't see or change anything until someone
 * here lets them in. Holding the link proves nothing, since it can be
 * forwarded, so the card says to let in only someone you know is them.
 */
function JoinRequestCard({
  groupId,
  request,
  twin,
  groupName,
  onChanged,
}: {
  groupId: string;
  request: PendingJoin;
  /** Someone else is asking to be the same person. */
  twin: boolean;
  groupName: string;
  onChanged: () => void;
}) {
  const s = useStyles();
  const mode = useColorMode();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  const [busy, setBusy] = useState<'approve' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (action: 'approve' | 'decline') => {
    setBusy(action);
    setError(null);
    try {
      const member = await keys.run<unknown>(`join-${action}`, { id: request.id }, (k) =>
        action === 'approve' ? client.approveJoin(request.id, k) : client.declineJoin(request.id, k)
      );
      // Off the waiting list at once, and in the group if they were let in.
      appData.known(
        (v) =>
          withGroup(v, groupId, (g) => {
            const left = { ...g, pendingJoins: without(g.pendingJoins, request.id) };
            return action === 'approve' && member ? withMember(left, member as Member) : left;
          }),
        groupId
      );
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
      setBusy(null);
      onChanged();
    }
  };

  return (
    <View style={[s.waitCard, { backgroundColor: wash('waiting', mode) }]}>
      <View style={s.waitHead}>
        {/* Ringed, since a face's tint can be the card's own. */}
        <View style={s.ring}>
          <Avatar name={request.name} size={40} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.waitName}>
            {request.joined === 'you'
              ? 'Someone says they’re you, on another device'
              : request.joined
                ? `Someone says they’re ${request.name}, on another device`
                : request.existing
                  ? `Someone wants to join as ${request.name}`
                  : `${request.name} wants to join`}
          </Text>
          <Text style={s.waitMeta}>
            {request.existing ? 'Asked to join as someone already here' : 'Asked to join as a new person'} ·{' '}
            {ago(request.createdAt)}
          </Text>
        </View>
      </View>
      <Text style={s.waitCode}>
        Check it’s them: their screen shows <Text style={s.code}>{request.code}</Text>
      </Text>
      <Text style={s.note}>{joinRequestNote(request, twin, groupName)}</Text>
      <View style={s.pair}>
        <Pill label="Decline" grow busy={busy === 'decline'} disabled={busy !== null} onPress={() => act('decline')} />
        <Pill
          label={`Let ${request.name} in`}
          track="Let in"
          variant="primary"
          grow
          busy={busy === 'approve'}
          disabled={busy !== null}
          onPress={() => act('approve')}
        />
      </View>
      {error && <Text style={s.error}>{error}</Text>}
    </View>
  );
}

/** What letting this person in would do, under who they are. */
function joinRequestNote(request: PendingJoin, twin: boolean, groupName: string): string {
  const { name } = request;
  if (request.joined === 'you') {
    return `Only if it’s you. They’d be you in ${groupName} too, alongside this device.`;
  }
  if (request.joined) {
    return `Only if you’ve checked with ${name}: they’d be ${name} too, alongside their other device. Ask which code they see.`;
  }
  if (twin) {
    return `More than one person wants to be ${name}. Ask ${name} which code they see.`;
  }
  if (request.existing) {
    return `Only let in if it’s ${name}. Ask which code they see.`;
  }
  return `They’ll see and add to ${groupName}, starting at nothing owed.`;
}

/** "just now", "5 min ago", "2 h ago", "3 days ago". */
function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** How an expense was divided, e.g. "split by parts, 3 ways". Parts are what the API calls shares. */
export function splitSummary(expense: Expense, nameOf: (id: string) => string): string {
  const n = expense.parts.length;
  if (n === 1) return `all for ${nameOf(expense.parts[0].memberId)}`;
  switch (expense.splitMode) {
    case 'shares':
      return `split by parts, ${n} ways`;
    case 'exact':
      return `exact amounts, ${n} ways`;
    default:
      return `split equally, ${n} ways`;
  }
}

/** Under a debt you can't pay here yet: why. */
function cannotReceiveNote(member: Member, mode: PaymentMode, ways: PayWays): string {
  const name = member.displayName;
  // UPI is the only way they're shown, and this person hasn't given a UPI ID.
  if (!ways.lightning) {
    return member.claimedByUserId ? `${name} hasn’t added a UPI ID yet.` : `${name} hasn’t joined yet.`;
  }
  if (mode === 'simulated') return `${name} hasn’t joined yet.`;
  return member.claimedByUserId ? `${name} can’t be paid here yet.` : `${name} hasn’t joined yet.`;
}


/**
 * One member, with their state in terms of the ways to pay the user is
 * shown, and where they stand in the group: what they owe, what they get
 * back, or settled.
 */
function MemberRow({
  member,
  isMe,
  mode,
  ways,
  net,
  currency,
}: {
  member: Member;
  isMe: boolean;
  mode: PaymentMode;
  ways: PayWays;
  /** Their net in the group; undefined before there is anything to owe. */
  net: number | undefined;
  currency: string;
}) {
  const color = useColors();
  const s = useStyles();
  const lightning = ways.lightning && canReceive(member, mode);
  // Someone with only a UPI ID can still be paid here, in a rupee group.
  const upiOnly = ways.upi && Boolean(member.upi) && !lightning;
  const state =
    member.status === 'ghost'
      ? (ways.lightning && member.lightningAddress) ||
        // From a dollar group's link a debt is mostly marked paid, not paid.
        (settledByMarking(currency) ? 'Hasn’t joined' : 'Hasn’t joined · pays from links')
      : member.status === 'nwc_linked' && ways.lightning
        ? 'Joined'
        : upiOnly
          ? 'Joined · takes UPI'
          : ways.lightning && mode === 'real' && !lightning && !settledByMarking(currency)
            ? 'Joined · can’t be paid yet'
            : 'Joined';
  return (
    <View style={s.memberRow}>
      <Avatar name={member.displayName} me={isMe} dim={member.status === 'ghost'} size={40} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.memberName}>
          {member.displayName}
          {isMe ? ' (you)' : ''}
        </Text>
        <Text style={s.memberMeta}>{state}</Text>
      </View>
      <View style={s.memberSide}>
        {net !== undefined &&
          (net === 0 ? (
            <Text style={[s.memberMeta, { color: color.settled }]}>settled</Text>
          ) : (
            <>
              <Text style={s.memberMeta}>{net > 0 ? 'gets back' : 'owes'}</Text>
              <Text style={[s.sideAmount, { color: net > 0 ? color.owed : color.owe }]}>
                {formatAmount(Math.abs(net), currency)}
              </Text>
            </>
          ))}
        {member.status === 'ghost' && lightning && <Badge text="Payable" tone="accent" />}
      </View>
    </View>
  );
}

/** Adds a ghost by name, typed or tapped from another group. Like everyone else here, they don't need the app. */
function AddMember({
  groupId,
  suggest,
  onAdded,
}: {
  groupId: string;
  suggest: Array<{ name: string; from: string }>;
  onAdded: (name: string) => void;
}) {
  const color = useColors();
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async (raw: string) => {
    const displayName = raw.trim();
    if (!displayName || busy) return;
    setBusy(true);
    setError(null);
    try {
      const member = await keys.run('add-member', { groupId, displayName }, (k) => client.addMember(groupId, displayName, k));
      appData.known((v) => withGroup(v, groupId, (g) => withMember(g, member)), groupId);
      setName('');
      onAdded(displayName);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t add them. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space.md }}>
      <View style={s.addRow}>
        <TextInput
          style={s.addInput}
          value={name}
          onChangeText={setName}
          onSubmitEditing={() => add(name)}
          returnKeyType="done"
          placeholder="Their name"
          placeholderTextColor={color.inkFaint}
          accessibilityLabel="Their name"
        />
        <Pill
          label="Add"
          variant={name.trim() ? 'primary' : 'soft'}
          busy={busy}
          disabled={!name.trim()}
          onPress={() => add(name)}
        />
      </View>
      {error && <Text style={s.error}>{error}</Text>}
      {suggest.length > 0 && (
        <View style={{ gap: space.sm }}>
          <Text style={s.note}>From your other groups</Text>
          <View style={s.chips}>
            {suggest.map((g) => (
              <Pressable
                key={g.name}
                onPress={() => {
                  analytics.tap('Add from another group', { control: 'chip' });
                  void add(g.name);
                }}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={`Add ${g.name}, from ${g.from}`}
                style={({ pressed }) => [s.suggest, pressed && { opacity: 0.8 }]}
              >
                <Avatar name={g.name} size={32} />
                <Text style={s.suggestName}>{g.name}</Text>
                <Glyph name="plus" ink={color.accent} size={14} weight={2.6} />
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

/**
 * "Paid another way": a debt settled outside the app, in cash or let go.
 * Anyone in the group may record it, and the history says who did. It asks
 * how much first: all of it unless they say part, and a part leaves the rest
 * owed (MarkSettledForm). On anyone else's debt it also says the history will
 * name them, since it wipes out what someone is owed on their word.
 */
function MarkSettledSheet({
  debt,
  currency,
  fromName,
  toName,
  held,
  onSettled,
  onClose,
}: {
  debt: Debt;
  currency: string;
  /** Who owes it; null when that's the user. */
  fromName: string | null;
  /** Who it's owed to; null when that's the user. */
  toName: string | null;
  /** True, having said so, while the group has changes still to be confirmed. */
  held: () => boolean;
  onSettled: () => void;
  onClose: () => void;
}) {
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const settle = async (amount: number, original?: ForeignAmount) => {
    if (held()) return;
    setBusy(true);
    setFailed(null);
    const input = {
      groupId: debt.groupId,
      fromMemberId: debt.fromMemberId,
      toMemberId: debt.toMemberId,
      amount,
      note: 'Settled outside the app',
      ...(original && { original }),
    };
    try {
      const settlement = await keys.run('settle-manual', input, (k) => client.markSettledManually(input, k));
      // Settled on screen at once: the balances move with the settlement the server answered.
      appData.known((v) => withGroup(v, debt.groupId, (g) => ({ ...g, settlements: upsert(g.settlements, settlement) })), debt.groupId);
      onSettled();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : 'Couldn’t mark it settled. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <MarkSettledForm
      question={`How much did ${fromName ?? 'you'} pay ${toName ?? 'you'}?`}
      owed={debt.amount}
      currency={currency}
      note={fromName === null || toName === null ? undefined : 'The group’s history will say you marked it.'}
      busy={busy}
      error={failed}
      onSettle={settle}
      onCancel={onClose}
    />
  );
}

const useStyles = makeStyles((color) => ({
  screen: { flex: 1, backgroundColor: color.paper },

  cover: { paddingHorizontal: space.lg, paddingBottom: space.lg + radius.xl, gap: space.lg, overflow: 'hidden' },
  coverBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  coverActions: { flexDirection: 'row', gap: space.sm },
  waitingBadge: {
    position: 'absolute',
    top: 0,
    right: 0,
    minWidth: 20,
    height: 20,
    paddingHorizontal: space.xs,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  waitingCount: { ...type.caption, fontWeight: '700' },
  coverTitle: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  coverTile: {
    width: 56,
    height: 56,
    borderRadius: radius.lg,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow,
  },
  coverLetter: { fontSize: 26, fontWeight: '800' },
  coverName: { ...type.title, fontWeight: '700', letterSpacing: -0.5, color: '#FFFFFF' },
  coverLine: { ...type.caption, color: heroInk.muted },

  // Rises over the bottom of the cover, so the page reads as lying on it.
  body: {
    flexGrow: 1,
    marginTop: -radius.xl,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    backgroundColor: color.paper,
    paddingHorizontal: space.lg,
    // As much as it rises, which is what tabsReachTop counts on.
    paddingTop: radius.xl,
    paddingBottom: space.xl,
    gap: space.lg,
  },
  // Mostly there's nothing here, so the gap under it is its own, and only there with something said.
  above: { gap: space.lg, marginBottom: -space.lg },
  aboveSaid: { paddingBottom: space.lg },
  standingTitle: { ...type.heading, color: heroInk.ink },
  standingAmount: { ...type.amountLg },
  standingSub: { ...type.caption, color: heroInk.muted },
  squareRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  num: { fontFamily: type.amountSm.fontFamily, fontVariant: type.amountSm.fontVariant },

  card: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    ...shadow,
  },
  square: { alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.xl },
  squareMark: {
    width: 48,
    height: 48,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.surfaceSunken,
  },
  squareText: { ...type.body, color: color.inkMuted, textAlign: 'center' },
  // One line; the link goes under when the phone's text is too large for both.
  cardFoot: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: space.md,
    paddingLeft: space.lg,
    // The buttons' edge, in the rows above.
    paddingRight: space.md,
    paddingVertical: space.xs,
  },
  how: { ...type.caption, color: color.inkMuted },
  linkBtn: { alignSelf: 'flex-start', minHeight: 48, justifyContent: 'center' },
  link: { ...type.caption, fontWeight: '600', color: color.accent },

  debt: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line, paddingBottom: space.xs },
  // On a small phone, a long amount leaves the button no room: it goes under, at the same edge.
  debtRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', alignContent: 'center', gap: space.md, minHeight: 56, paddingLeft: space.lg, paddingRight: space.md },
  debtLine: { flexGrow: 1, flexShrink: 1, flexBasis: 40, ...type.body, color: color.ink },
  muted: { color: color.inkMuted },
  debtAmount: { ...type.amountMd, fontWeight: '600' },
  // Lines up under the names: row padding, face, gap.
  under: { marginLeft: space.lg + 32 + space.md, marginRight: space.md, marginBottom: space.sm, gap: space.xs },
  // Up into the bottom of the row's own height, which has nothing in it there: the link is about that row.
  // Not on a debt owed to the user: that row has Remind, and the link would lie over the bottom of it.
  settledUnder: { marginTop: -space.md },
  settledRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  // Up under the note: a link's height is mostly room to tap, and would leave a gap.
  asks: { flexDirection: 'row', alignItems: 'center', gap: space.lg, flexWrap: 'wrap', marginTop: -space.sm, marginBottom: -space.xs },
  pair: { flexDirection: 'row', gap: space.sm },

  // Android's and the web's tabs run the width of the page; an iPhone's keep its margins.
  tabs: { ...(Platform.OS !== 'ios' && { marginHorizontal: -space.lg }) },
  panel: { gap: space.lg },
  pinned: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: color.paper,
    ...(Platform.OS === 'ios' && {
      paddingHorizontal: space.lg,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: color.line,
    }),
  },

  activityHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  h2: { ...type.body, fontWeight: '700', color: color.ink },
  h3: { ...type.body, fontWeight: '700', color: color.ink },
  emptyLine: { ...type.body, color: color.inkMuted },
  // As tall as its link has to be to tap, less what that adds over and under the words.
  firstDay: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: -space.md, marginBottom: -space.sm },
  dayLabel: { ...type.caption, fontWeight: '700', color: color.ink },
  dayDate: { fontWeight: '400', color: color.inkFaint },
  listCard: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    overflow: 'hidden',
    ...shadow,
  },
  expenseRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, paddingHorizontal: space.lg },
  rowLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line },
  unsavedCard: { borderColor: color.danger },
  unsavedRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.md, paddingHorizontal: space.lg },
  unsavedNote: { ...type.caption, color: color.danger },
  expenseTile: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: color.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expenseLetter: { ...type.body, fontWeight: '700', color: color.inkMuted },
  expenseName: { ...type.body, fontWeight: '600', color: color.ink },
  expenseMeta: { ...type.caption, color: color.inkMuted },
  expenseSide: { alignItems: 'flex-end' },
  sideLabel: { ...type.caption },
  sideAmount: { ...type.amountMd, fontWeight: '700' },

  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    backgroundColor: color.paper,
  },

  getPaid: { borderColor: color.accent, padding: space.lg, gap: space.sm },
  getPaidTitle: { ...type.body, fontWeight: '600', color: color.ink },
  getPaidBody: { ...type.body, color: color.inkMuted },
  note: { ...type.caption, color: color.inkMuted },
  error: { ...type.caption, color: color.danger },

  whyBody: { ...type.body, color: color.inkMuted },
  table: { borderWidth: StyleSheet.hairlineWidth, borderColor: color.line, borderRadius: radius.md, overflow: 'hidden' },
  tableRow: {
    flexDirection: 'row',
    // Two amounts in rials fill their columns.
    columnGap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  tableHead: { backgroundColor: color.surfaceSunken, borderTopWidth: 0 },
  tableHeadText: { ...type.caption, fontWeight: '600', color: color.inkMuted },
  tableCell: { flex: 1, ...type.caption, color: color.ink },
  tableNum: { textAlign: 'right', ...type.caption, fontFamily: type.amountSm.fontFamily, fontVariant: type.amountSm.fontVariant },
  right: { textAlign: 'right' },
  tableStrong: { fontWeight: '600' },

  bubble: {
    alignSelf: 'flex-start',
    maxWidth: 320,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    borderTopLeftRadius: 4,
    borderTopRightRadius: 16,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    backgroundColor: color.accentWash,
  },
  bubbleText: { ...type.body, color: color.ink },

  section: { gap: space.md },
  sectionRule: { paddingTop: space.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  linkBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    height: 48,
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    backgroundColor: color.surfaceSunken,
  },
  linkText: { flex: 1, ...type.body, fontWeight: '500', color: color.ink },
  qr: { alignSelf: 'center', padding: space.md, borderRadius: radius.md, backgroundColor: '#FFFFFF' },
  infoBox: { flexDirection: 'row', gap: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: color.accentWash },
  infoText: { flex: 1, ...type.caption, color: color.ink },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  addInput: {
    flex: 1,
    minWidth: 0,
    height: 48,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    ...type.body,
    color: color.ink,
    backgroundColor: color.surface,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  suggest: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    height: 48,
    paddingLeft: space.sm,
    paddingRight: space.lg,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
  },
  suggestName: { ...type.caption, fontWeight: '600', color: color.ink },

  waitCard: { padding: space.lg, borderRadius: radius.lg, gap: space.md },
  waitHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  ring: { borderRadius: 999, borderWidth: 2, borderColor: color.surface },
  waitName: { ...type.body, fontWeight: '600', color: color.ink },
  waitMeta: { ...type.caption, color: color.inkMuted },
  waitCode: { ...type.caption, color: color.ink },
  code: { fontFamily: type.amountSm.fontFamily, fontSize: textSize.body, fontWeight: '700', letterSpacing: 2 },

  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingVertical: space.sm },
  memberName: { ...type.body, fontWeight: '600', color: color.ink },
  memberMeta: { ...type.caption, color: color.inkMuted },
  memberSide: { alignItems: 'flex-end' },
  // Lines up under the name: face, gap.
  memberAction: { paddingLeft: 40 + space.md, paddingBottom: space.sm },
}));

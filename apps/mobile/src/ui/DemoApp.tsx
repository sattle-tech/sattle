/**
 * Demo navigator.
 *
 * A deliberately dumb state machine rather than expo-router, so the whole
 * flow is clickable before any routing is configured. App.tsx renders it
 * with the signed-in account's client, or bare against the mock in demo mode.
 *
 * When expo-router lands, each case below becomes a route file and this
 * file gets deleted. Nothing inside the screens changes — they only ever
 * take props and callbacks.
 */

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  canChangeExpense,
  type AppScreen,
  type Debt,
  type Expense,
  type GroupSnapshot,
  type HistoryEntry,
  type Member,
  type PayWays,
  type SyncView,
} from '@sattle/core';
import { billScanner } from '../bill/scanner';
import { isScanning, type ScanAsk } from '../bill/useBillScan';
import type { SattleClient } from '../client/SattleClient';
import type { AppData } from '../data/AppData';
import { ordinaryGroups, placeName, shownGroups, type Friend } from '../data/friends';
import { GROUP_PAGE_HEAD_MS, JOIN_HEAD_MS, readNow, reads, warm } from '../data/reads';
import { useAppData, useGroupSnapshot, useNotices, useView } from '../data/useAppData';
import { MessageHost } from '../messages/MessageHost';
import { useFriendActions } from '../react/useFriendActions';
import { SattleProvider, isMock, useClient, useWarmPaymentMode } from '../react/SattleProvider';
import { AccountPageScreen, useGetPaid, type AccountPage } from './AccountPages';
import { AccountScreen } from './AccountScreen';
import { ActivityScreen } from './ActivityScreen';
import { AddButton } from './AddButton';
import { AddExpenseScreen, type ExpenseStart } from './AddExpenseScreen';
import { useBack, useHistoryDepth } from './backNavigation';
import { FaqScreen } from './FaqScreen';
import { asWho, FriendExpense, type FriendOrName } from './FriendExpense';
import { FriendPicker } from './FriendPicker';
import { FriendScreen } from './FriendScreen';
import { FriendsScreen } from './FriendsScreen';
import { useFriendsTour } from './FriendsTour';
import { GetPaidSheet, useAskToGetPaid } from './GetPaidSheet';
import { IOS } from './glass';
import { GroupDetailScreen, type GroupTab } from './GroupDetailScreen';
import { GroupGuestScreen } from './GroupGuestScreen';
import { GroupSettingsScreen } from './GroupSettingsScreen';
import { GroupsListScreen } from './GroupsListScreen';
import { GuestPayScreen } from './GuestPayScreen';
import { HistoryEntrySheet, HistoryScreen, type EditOffer } from './HistoryScreen';
import { JoinScreen } from './JoinScreen';
import { NewGroupScreen } from './NewGroupScreen';
import { AboveBottomBar, Loading, Screen, Sheet, Toast, useKeyboardUp, useToast } from './primitives';
import { RestoreScreen } from './RestoreScreen';
import { siriAvailable, useSiri, type SiriOpens } from '../siri/siri';
import { homeWidgets } from '../widgets/homeWidgets';
import { askedBy, groupsFor, isBill, type Ask } from '../widgets/links';
import { watchOpened } from '../widgets/opened';
import { SettleUpSheet } from './SettleUpSheet';
import { SettleWithFriend } from './SettleWithFriend';
import { StatsScreen } from './StatsScreen';
import { OfflineBanner } from './OfflineBanner';
import { UpdateBanner } from './UpdateBanner';
import { hasUnsaved } from './unsaved';
import { LeaveAsk, WidgetAsk } from './WidgetAsk';
import { TabBar, useTabBarSpace, type TabItem } from './TabBar';
import { makeStyles, radius, space, type } from './theme';
import { TopLayer } from './TopLayer';

type Route =
  | { name: 'groups' }
  | { name: 'friends' }
  /**
   * `id`: a member they are in one of the user's groups, or what's between just the two of them
   * (friendWith). `from`: where back goes, when that isn't the list.
   */
  | { name: 'friend'; id: string; from?: Route }
  /** Adding a spend between the user and one friend, in no group. */
  | { name: 'friendExpense'; who: FriendOrName; from: Route }
  /** `example`: a name of the kind picked on Home, suggested in the name field. `then`: what it's being made for. */
  | { name: 'newGroup'; example?: string; then?: Ask }
  /**
   * `from`: where back goes, when that isn't the groups list: Activity, or a friend. `tab`: the one to
   * open on. `scan`: to scan a bill in it at once, or read one that was shared.
   */
  | { name: 'group'; groupId: string; from?: Route; tab?: GroupTab; scan?: ScanAsk }
  | ({
      name: 'addExpense';
      groupId: string;
      groupName: string;
      members: Member[];
      currency: string;
      userId: string;
      /** It's with a friend, in no group: `groupName` is theirs. */
      withFriend?: boolean;
      /** Where saving and back go, when that isn't the group. */
      from?: Route;
    } & ExpenseStart)
  | {
      name: 'editExpense';
      groupId: string;
      groupName: string;
      members: Member[];
      currency: string;
      expense: Expense;
      userId: string;
      withFriend?: boolean;
      /** Where saving and back go, when that isn't the group: its History, or a friend. */
      from?: Route;
      /** A bill to be scanned onto it, or one that was shared, to be read. */
      scan?: ScanAsk;
    }
  | { name: 'groupSettings'; groupId: string }
  | { name: 'history'; groupId: string }
  | { name: 'stats'; groupId: string }
  | { name: 'activity' }
  /** `ways`: the ways to get paid that Account shows. A message's button opens it without having been there. */
  | { name: 'faq'; ways?: PayWays }
  /**
   * Without `page`, the list of settings; with one, that setting's page. `errand`: opened to set
   * something up, which its tour would be in the way of.
   */
  | { name: 'account'; page?: AccountPage; errand?: boolean }
  | { name: 'join'; token?: string }
  | { name: 'shared'; token: string }
  | { name: 'restore'; groupId: string; backupKey: string }
  | { name: 'guest'; token: string };

export interface DemoAppProps {
  client?: SattleClient;
  /** The account's AppData, made with the client (buildAppData). */
  data?: AppData;
  /** The token from a /join/<token> link. Opened with one, the app starts on the join screen; tapped later, it goes there. */
  joining?: string | null;
  /** The join screen is finished with that link, whether or not anyone asked to join. */
  onJoinDone?: () => void;
  /**
   * The token from the group's shared link, /g/<token>, tapped on a phone with the app. Someone in
   * the group gets the group, on what there is to settle. Anyone else gets the group's page.
   */
  shared?: string | null;
  /** The app is finished with that link: it has opened the group, gone on to joining, or been left. */
  onSharedDone?: () => void;
  /** The account was deleted on the server. Whoever holds its token should forget it. */
  onAccountDeleted?: () => void;
  /** The account has a new sign-in key, already saved. The client passed in should be swapped for one with it. */
  onKeyReplaced?: (token: string) => void;
  /** This launch has shown how Sattle works. */
  newHere?: boolean;
}

export function DemoApp({
  client,
  data,
  joining,
  onJoinDone,
  shared,
  onSharedDone,
  onAccountDeleted,
  onKeyReplaced,
  newHere = false,
}: DemoAppProps) {
  return (
    <SattleProvider client={client} data={data}>
      <Navigator
        joining={joining ?? null}
        onJoinDone={onJoinDone}
        shared={shared ?? null}
        onSharedDone={onSharedDone}
        onAccountDeleted={onAccountDeleted}
        onKeyReplaced={onKeyReplaced}
        newHere={newHere}
      />
    </SattleProvider>
  );
}

function Navigator({
  joining,
  onJoinDone,
  shared,
  onSharedDone,
  onAccountDeleted,
  onKeyReplaced,
  newHere,
}: {
  joining: string | null;
  onJoinDone?: () => void;
  shared: string | null;
  onSharedDone?: () => void;
  onAccountDeleted?: () => void;
  onKeyReplaced?: (token: string) => void;
  newHere: boolean;
}) {
  const appData = useAppData();
  const { setHidden } = useFriendActions();
  /** Before opening something by its link: one they've hidden is back in sight, since opening it is asking to see it. */
  const unhide = async (groupId: string) => {
    const hidden = () => appData.getView()?.friends?.hidden.includes(groupId) ?? false;
    // The app opens on its own copy, or on nothing yet, and can't tell from that what was hidden since, here or on another device.
    if (!hidden()) await appData.sync();
    if (hidden()) await setHidden([groupId], false).catch(() => {});
  };
  // The first groups there are settle which tab the app opens on, for as long as it's open.
  const opensOn = useSyncExternalStore(
    appData.subscribe,
    useCallback(() => homeOf(appData.getView()), [appData])
  );
  const [settledOn, setSettledOn] = useState(opensOn);
  const home = settledOn ?? 'groups';
  const [route, setRoute] = useState<Route>(
    joining ? { name: 'join', token: joining } : shared ? { name: 'shared', token: shared } : TAB_ROUTES[home]
  );
  // With nothing kept on this device, as for someone who has just joined, those can come after the
  // screen does. They're moved if they're still on the tab it opened on.
  useEffect(() => {
    if (settledOn || !opensOn) return;
    setSettledOn(opensOn);
    setRoute((now) => (now.name === 'groups' ? TAB_ROUTES[opensOn] : now));
  }, [settledOn, opensOn]);
  // For a moment after the expense form saves or closes, taps go nowhere: the second tap of a double
  // tap on Save or × would land on whatever the group behind it has in that place.
  const [guarded, setGuarded] = useState(false);
  const guardTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const guard = useCallback(() => {
    setGuarded(true);
    if (guardTimer.current) clearTimeout(guardTimer.current);
    guardTimer.current = setTimeout(() => setGuarded(false), 400);
  }, []);
  useEffect(() => () => {
    if (guardTimer.current) clearTimeout(guardTimer.current);
  }, []);
  // One debt, or everything with a friend, who is kept as they were when it was opened.
  const [settling, setSettling] = useState<
    | {
        debt: Debt;
        members: Member[];
        /** Absent for what's between the user and a friend, in no group. */
        groupName?: string;
        currency: string;
      }
    | { friend: Friend }
    | null
  >(null);
  // Choosing who a spend is with.
  const [picking, setPicking] = useState(false);
  // The entry of a group's history that is open in full, over the list it was tapped in.
  const [viewing, setViewing] = useState<{
    groupId: string;
    entry: HistoryEntry;
    members: Member[];
    currency: string;
    /** From a friend's page, where a payment that settled several groups is one payment. */
    whole?: boolean;
    edit?: EditOffer;
  } | null>(null);
  const [said, say] = useToast();
  // Which payments the server makes decides who has a Pay button and what the sheet behind it
  // offers: asked now, so the first group opened is drawn on the answer.
  useWarmPaymentMode();
  // What a home screen widget opened the app for, a bill shared with it, or a message's screen in a group, until there's a group for it (WidgetAsk).
  const [asked, setAsked] = useState<{ ask: Ask; tap: number } | null>(null);
  const [asking, setAsking] = useState(false);
  // Where a message's button goes, while they're asked about what's typed on the page it would take them off.
  const [leaving, setLeaving] = useState<Route | null>(null);
  // From then until it's done, nothing else comes up: they opened the app for the one thing.
  const [errand, setErrand] = useState(false);
  // Once, over the list the app opens on, for someone with nowhere yet to be paid. See GetPaidSheet.
  const getPaid = useAskToGetPaid(route.name === home && !asked);
  // The bar is on the tabs themselves, not on what's opened from them. It floats over the screen,
  // so the screen is told how much of its bottom the bar covers, and keeps its last row clear.
  const tab = tabOf(route);
  // Once on a device: where friends are, and what can be done there. See FriendsTour.
  const tour = useFriendsTour({
    tab,
    clear: !getPaid.asking && !getPaid.deciding,
    errand,
    newHere,
    go: (key) => setRoute(TAB_ROUTES[key]),
  });
  const barSpace = useTabBarSpace();
  const insets = useSafeAreaInsets();
  // On a phone the link can arrive after the first screen is up, or while the app is in use.
  useEffect(() => {
    if (joining) setRoute({ name: 'join', token: joining });
  }, [joining]);
  useEffect(() => {
    if (shared) setRoute({ name: 'shared', token: shared });
  }, [shared]);

  // After a change made elsewhere (joining, a payment, Manage): the server is asked again, and the
  // screens update where they are. Nothing is remounted or read again from scratch.
  const refresh = () => void appData.sync();

  const openGroup = (groupId: string) => setRoute({ name: 'group', groupId });
  /** On from this screen, once the server has answered: unless the user has gone somewhere else meanwhile. */
  const goOn = (to: Route) => setRoute((now) => (now === route ? to : now));

  // What Siri asks the app to open (siri.ts): a group, or what's owed to someone, on the sheet that pays it.
  // Whatever sheet is open was about something else, and an iPhone shows no second one over it. The group's
  // own go with its page, which starts afresh even when it's the one that's open. So does the sheet, which can
  // be up already, on somebody else's UPI ID.
  const [siriAsked, setSiriAsked] = useState(0);
  const closeSheets = () => {
    setSettling(null);
    setPicking(false);
    setViewing(null);
    setSiriAsked((n) => n + 1);
  };
  const siriOpens: SiriOpens = {
    openGroup: (groupId) => {
      leaveLink();
      closeSheets();
      openGroup(groupId);
    },
    pay: ({ group, members }, debt) => {
      leaveLink();
      closeSheets();
      setRoute({ name: 'group', groupId: group.id });
      setSettling({ debt, members, groupName: group.pair ? undefined : group.name, currency: group.currency });
    },
    latest: async () => {
      await appData.sync();
      return appData.getView();
    },
  };

  const taps = useRef(0);
  const onAsk = useRef((_ask: Ask) => {});
  onAsk.current = (ask) => {
    // They're adding one already: what they've typed is what they've come back to. So with the camera, when it's up.
    if (ask === 'addExpense' && (route.name === 'addExpense' || route.name === 'friendExpense')) return;
    if (ask === 'scanBill' && isScanning()) return;
    // What's asked is drawn in the page, and an iPhone keeps a sheet over that.
    setSettling(null);
    setPicking(false);
    setViewing(null);
    setLeaving(null);
    taps.current += 1;
    setAsked({ ask, tap: taps.current });
    setErrand(true);
  };
  useEffect(
    () =>
      watchOpened((url) => {
        const ask = askedBy(url);
        if (ask) onAsk.current(ask);
      }),
    []
  );
  useEffect(() => {
    const done = route.name === 'group' ? route.scan === undefined : ['groups', 'friends', 'friend'].includes(route.name);
    if (!asked && done) setErrand(false);
  }, [asked, route]);
  /** Finished with a group's link, when what they've come back for is something else. Tapped again, it's a new one. */
  const leaveLink = () => {
    if (route.name === 'join') onJoinDone?.();
    if (route.name === 'shared') onSharedDone?.();
  };
  /** The group whose expense they're on, which a bill can go onto with whatever's typed there. */
  const onExpenseIn =
    route.name === 'addExpense' ||
    (route.name === 'editExpense' &&
      canChangeExpense(
        route.members.find((m) => m.id === route.expense.paidByMemberId),
        route.userId,
        route.members.find((m) => m.id === route.expense.addedByMemberId)
      ))
      ? route
      : null;
  /**
   * That one, when it's saved already and nothing on it is changed. They may only have been looking at it, so WidgetAsk
   * asks. One with a friend is asked about either way: it's in none of the groups there are to pick from.
   */
  const lookingAt =
    asked && isBill(asked.ask) && onExpenseIn?.name === 'editExpense' && onExpenseIn.currency === 'INR' && (onExpenseIn.withFriend || !hasUnsaved())
      ? onExpenseIn
      : null;
  const goFor = (ask: Ask, { group, members }: GroupSnapshot, userId: string, onto = onExpenseIn) => {
    leaveLink();
    if (ask === 'addExpense') {
      setRoute({ name: 'addExpense', groupId: group.id, groupName: group.name, members, currency: group.currency, userId });
      return;
    }
    if (!isBill(ask)) {
      const itsOwn: Route = { name: ask, groupId: group.id };
      setRoute(itsOwn);
      return;
    }
    const scan: ScanAsk = { from: ask === 'sharedBill' ? 'shared' : 'camera' };
    setRoute(onto && onto.groupId === group.id ? { ...onto, scan } : { name: 'group', groupId: group.id, scan });
  };
  // Asked about one page, it isn't about the next: a group's link, or Siri, can move the app on while it's up.
  useEffect(() => setLeaving(null), [route]);
  const leaveFor = (to: Route) => {
    setLeaving(null);
    leaveLink();
    setRoute(to);
  };
  /** Opens the screen a message's button is for (MessageHost): APP_SCREENS in @sattle/core has them all. */
  const openScreen = (screen: AppScreen) => {
    // The second tap of a double tap on the message's button would land on the page it opens, or on what asks first.
    guard();
    const go = (to: Route) => {
      const there = to.name === 'account' ? route.name === 'account' && route.page === to.page : route.name === to.name;
      if (there) return;
      if (hasUnsaved()) setLeaving(to);
      else leaveFor(to);
    };
    switch (screen) {
      // In a group: which one is asked, and about what's typed, as for a widget.
      case 'group':
      case 'addExpense':
      case 'scanBill':
      case 'history':
      case 'stats':
      case 'groupSettings':
        return onAsk.current(screen);
      case 'groups':
      case 'newGroup':
      case 'join':
      case 'activity':
      case 'account':
      case 'faq':
        return go({ name: screen });
      // The rest are Account's pages, by the same names. One that's neither doesn't compile.
      default:
        return go({ name: 'account', page: screen });
    }
  };
  // A phone that can't scan isn't offered the widget for it.
  useEffect(() => {
    homeWidgets()?.offerScan(billScanner !== null);
  }, []);

  // Where the open group was reached from. Its own screens (an expense, History, Manage) lead back
  // to it, on the tab it was left on, and from there Back still goes where it came from: Activity,
  // a friend, or the groups list.
  const groupFrom = useRef<{ groupId: string; from?: Route; tab?: GroupTab } | null>(null);
  /** Every id the friend whose page was open last has had: the route has one of them, which can go (friendStill). */
  const friendBeen = useRef<string[]>([]);
  useEffect(() => {
    if (route.name === 'group') groupFrom.current = { groupId: route.groupId, from: route.from, tab: route.tab };
  }, [route]);
  const groupRoute = (groupId: string, tab?: GroupTab): Route => {
    const was = groupFrom.current?.groupId === groupId ? groupFrom.current : undefined;
    return { name: 'group', groupId, from: was?.from, tab: tab ?? was?.tab };
  };
  const backToGroup = (groupId: string, tab?: GroupTab) => setRoute(groupRoute(groupId, tab));

  // A group made or joined, once the server has answered. By then a message's button may have opened something
  // else, and that is where they stay: the group is on the list.
  const showing = useRef(route);
  showing.current = route;
  const stillOn = (at: Route) => {
    const now = showing.current;
    // A link the app starts on is gone to twice, as it opens and by the effect above: the same link is the same screen.
    if (now === at || (now.name === 'join' && at.name === 'join' && now.token === at.token)) return true;
    refresh();
    return false;
  };

  // The settling and history sheets are counted by the sheets themselves, as every open sheet is.
  useHistoryDepth(depthOf(route, home, groupRoute));
  // A tab has no arrow, but Android's back button and the browser's go from it to the one the app
  // opens on, and out of the app from there.
  useBack(tab && tab !== home && tab !== 'guest' ? () => setRoute(TAB_ROUTES[home]) : undefined);

  const addWithFriend = () => {
    tour.added();
    setPicking(true);
  };

  const body = (() => {
    switch (route.name) {
      case 'groups':
        return (
          <GroupsListScreen
            onOpenGroup={openGroup}
            onNewGroup={(example) => setRoute({ name: 'newGroup', example })}
            onJoin={() => setRoute({ name: 'join' })}
          />
        );

      case 'friends':
        return (
          <FriendsScreen
            onOpen={(friend) => setRoute({ name: 'friend', id: friend.id })}
            onAdd={addWithFriend}
            addTarget={tour.addTarget}
          />
        );

      case 'friend':
        return (
          // Not a new one for each `id`: it stays on the friend through a change of who they are.
          <FriendScreen
            id={route.id}
            been={friendBeen}
            asked={asked !== null}
            onBack={() => setRoute(route.from ?? { name: 'friends' })}
            onOpenGroup={(groupId) => setRoute({ name: 'group', groupId, from: route })}
            onAddExpense={(friend) => setRoute({ name: 'friendExpense', who: asWho(friend), from: route })}
            onEditExpense={(friend, { snapshot: { group, members } }, expense) =>
              setRoute({
                name: 'editExpense',
                groupId: group.id,
                groupName: group.pair ? friend.name : group.name,
                withFriend: group.pair,
                members,
                currency: group.currency,
                expense,
                userId: appData.getView()!.user.id,
                from: route,
              })
            }
            onRetryExpense={(friend, { snapshot: { group, members } }, expense) =>
              setRoute({
                name: 'addExpense',
                groupId: group.id,
                groupName: friend.name,
                withFriend: true,
                members,
                currency: group.currency,
                userId: appData.getView()!.user.id,
                draft: { expense, changeId: expense.id },
                from: route,
              })
            }
            // As its group's history has it (buildHistory).
            onOpenPayment={({ snapshot: { group, members } }, st, whole) =>
              setViewing({
                groupId: group.id,
                entry: { kind: 'settled', id: `settled-${st.id}`, at: st.updatedAt, byMemberId: st.recordedByMemberId, settlement: st },
                members,
                currency: group.currency,
                whole,
              })
            }
            onSettle={(friend) => setSettling({ friend })}
            onGone={(line) => {
              goOn({ name: 'friends' });
              if (line) say(line);
            }}
            onStay={(id) => goOn({ ...route, id })}
          />
        );

      case 'friendExpense':
        return (
          <FriendExpense
            who={route.who}
            onBack={() => {
              guard();
              setRoute(route.from);
            }}
            // Whoever it was with, they have a page now: a new name included.
            onSaved={(pairId) => {
              guard();
              goOn(route.from.name === 'friend' ? route.from : { name: 'friend', id: pairId });
            }}
          />
        );

      case 'shared':
        return (
          <SharedGroup
            // A second link starts over.
            key={route.token}
            token={route.token}
            // Already in it: the group, on who pays whom, which is what its link's page was for.
            onIn={(groupId) => {
              onSharedDone?.();
              void unhide(groupId);
              setRoute({ name: 'group', groupId, tab: 'settle' });
            }}
            onJoin={() => {
              onSharedDone?.();
              setRoute({ name: 'join', token: route.token });
            }}
            onBack={() => {
              onSharedDone?.();
              setRoute({ name: 'groups' });
            }}
          />
        );

      case 'join':
        return (
          <JoinScreen
            // A second link starts over, not on top of the first one's answers.
            key={route.token}
            token={route.token}
            onBack={() => {
              onJoinDone?.();
              setRoute({ name: 'groups' });
            }}
            onAsked={() => {
              if (!stillOn(route)) return;
              onJoinDone?.();
              refresh();
              setRoute({ name: 'groups' });
            }}
            onJoined={(groupId) => {
              if (!stillOn(route)) return;
              onJoinDone?.();
              refresh();
              openGroup(groupId);
            }}
            onAlreadyIn={(groupId) => {
              if (!stillOn(route)) return;
              onJoinDone?.();
              void unhide(groupId);
              openGroup(groupId);
            }}
          />
        );

      case 'newGroup':
        return (
          <NewGroupScreen
            example={route.example}
            forBill={route.then !== undefined && isBill(route.then)}
            onBack={() => setRoute({ name: 'groups' })}
            onCreated={(groupId) => {
              if (!stillOn(route)) return;
              refresh();
              setRoute({ name: 'group', groupId });
              // On with what it was made for, if it can be: a bill needs one in rupees.
              const view = appData.getView();
              const made = view?.groups.find((g) => g.group.id === groupId);
              if (route.then && made && groupsFor(route.then, [made]).length > 0) goFor(route.then, made, view!.user.id);
            }}
          />
        );

      case 'group':
        return (
          <GroupOrFriend
            groupId={route.groupId}
            onFriend={() => setRoute({ name: 'friend', id: route.groupId, from: route.from })}
          >
            <GroupDetailScreen
              key={`${route.groupId}:${siriAsked}`}
              groupId={route.groupId}
              tab={route.tab}
              onTab={(tab) => {
                if (groupFrom.current) groupFrom.current.tab = tab;
              }}
              scan={route.scan}
              asked={asked !== null}
              covered={settling !== null}
              // As if the link in it had been tapped.
              onInvite={({ page, token }) => setRoute(page === 'join' ? { name: 'join', token } : { name: 'shared', token })}
              onBack={() => setRoute(route.from ?? { name: 'groups' })}
              onAddExpense={(members, currency, userId, groupName, start) =>
                setRoute({ name: 'addExpense', groupId: route.groupId, groupName, members, currency, userId, ...start })
              }
              onEditExpense={(expense, members, currency, userId, groupName) =>
                setRoute({ name: 'editExpense', groupId: route.groupId, groupName, members, currency, expense, userId })
              }
              onManage={() => setRoute({ name: 'groupSettings', groupId: route.groupId })}
              onHistory={() => setRoute({ name: 'history', groupId: route.groupId })}
              onStats={() => setRoute({ name: 'stats', groupId: route.groupId })}
              onOpenWallet={() => setRoute({ name: 'account', errand: true })}
              onSettle={(debt, members, groupName, currency) => setSettling({ debt, members, groupName, currency })}
            />
          </GroupOrFriend>
        );

      case 'restore':
        return (
          <RestoreScreen
            initialKey={route.backupKey}
            onBack={() => setRoute({ name: 'groupSettings', groupId: route.groupId })}
          />
        );

      case 'editExpense':
        return (
          <AddExpenseScreen
            groupId={route.groupId}
            groupName={route.groupName}
            members={route.members}
            currency={route.currency}
            expense={route.expense}
            scan={route.scan}
            userId={route.userId}
            withFriend={route.withFriend}
            onBack={() => {
              guard();
              setRoute(route.from ?? groupRoute(route.groupId));
            }}
            // Already on the group: AppData shows the change at once and sends it behind.
            onAdded={() => {
              guard();
              setRoute(route.from ?? groupRoute(route.groupId));
            }}
          />
        );

      case 'groupSettings':
        return (
          <GroupSettingsScreen
            groupId={route.groupId}
            asked={asked !== null}
            onBack={() => {
              refresh();
              backToGroup(route.groupId);
            }}
            onGone={() => {
              refresh();
              setRoute({ name: 'groups' });
            }}
            // The mock's key is made up, so there's nothing on the relays to read.
            onReadBack={
              isMock() ? undefined : (backupKey) => setRoute({ name: 'restore', groupId: route.groupId, backupKey })
            }
          />
        );

      case 'history':
        return (
          <HistoryScreen
            groupId={route.groupId}
            onBack={() => backToGroup(route.groupId)}
            onOpen={(entry, members, currency, edit) => setViewing({ groupId: route.groupId, entry, members, currency, edit })}
          />
        );

      case 'stats':
        return <StatsScreen groupId={route.groupId} onBack={() => backToGroup(route.groupId)} />;

      case 'addExpense':
        return (
          <AddExpenseScreen
            // A second draft opened starts the form afresh.
            key={route.draft?.changeId ?? 'new'}
            groupId={route.groupId}
            groupName={route.groupName}
            members={route.members}
            currency={route.currency}
            userId={route.userId}
            draft={route.draft}
            withFriend={route.withFriend}
            scanned={route.scanned}
            scan={route.scan}
            onBack={() => {
              guard();
              setRoute(route.from ?? groupRoute(route.groupId));
            }}
            // To where it's listed, whichever tab it was added from.
            onAdded={() => {
              guard();
              setRoute(route.from ?? groupRoute(route.groupId, 'activity'));
            }}
          />
        );

      case 'activity':
        return (
          <ActivityScreen
            onOpenGroup={(groupId) => setRoute({ name: 'group', groupId, from: route, tab: 'activity' })}
            onOpenFriend={(id) => setRoute({ name: 'friend', id, from: route })}
          />
        );

      case 'faq':
        return route.ways ? (
          <FaqScreen ways={route.ways} onBack={() => setRoute({ name: 'account' })} />
        ) : (
          <FaqOnItsOwn onBack={() => setRoute({ name: 'account' })} />
        );

      case 'account':
        return route.page ? (
          <AccountPageScreen
            key={route.page}
            page={route.page}
            onBack={() => setRoute({ name: 'account' })}
            onDeleted={() => onAccountDeleted?.()}
            onKeyReplaced={onKeyReplaced}
          />
        ) : (
          <AccountScreen
            errand={route.errand}
            onOpen={(page) => setRoute({ name: 'account', page })}
            onOpenFaq={(ways) => setRoute({ name: 'faq', ways })}
          />
        );

      case 'guest':
        return (
          <View style={{ flex: 1 }}>
            <GuestPayScreen key={route.token} token={route.token} />
            <GuestScenarios onOpen={(token) => setRoute({ name: 'guest', token })} />
          </View>
        );
    }
  })();

  // Android has no modal views: while something's asked over it, the page is out of a screen reader's reach.
  const under = (asking || leaving) && Platform.OS === 'android' ? 'no-hide-descendants' : 'auto';
  return (
    // What the admin site has to say to everyone using the app, once they're in it: waiting while
    // the launch's own question about getting paid is up, or may yet come up, so the two never
    // stack and nothing goes up only to be taken down for it. The same for the tour of friends. And
    // while they're on what a widget opened the app for.
    <MessageHost held={getPaid.asking || getPaid.deciding || tour.holding || errand || leaving !== null} onScreen={openScreen}>
      {siriAvailable && <SiriBridge opens={siriOpens} />}
      <TakesShares />
      {/* Under the tour it's out of a screen reader's reach, and nothing in it is drawn over the tour. */}
      <View style={{ flex: 1 }} collapsable={false} importantForAccessibility={tour.up ? 'no-hide-descendants' : 'auto'}>
        {/* A screen's tips go over the bar as well, but wait for whatever is being asked. */}
        <TopLayer held={asked !== null || leaving !== null || getPaid.asking}>
          <View style={{ flex: 1 }} pointerEvents={guarded ? 'none' : 'auto'} importantForAccessibility={under}>
            <AboveBottomBar bottom={tab ? barSpace : undefined}>{body}</AboveBottomBar>
          </View>

          <Sheet visible={picking} onClose={() => setPicking(false)}>
            {picking && (
              <FriendPicker
                onPick={(who) => {
                  setPicking(false);
                  setRoute({ name: 'friendExpense', who, from: { name: 'friends' } });
                }}
                onClose={() => setPicking(false)}
              />
            )}
          </Sheet>

          <Sheet visible={settling !== null} onClose={() => setSettling(null)}>
            {settling && 'friend' in settling && (
              <SettleWithFriend
                friend={settling.friend}
                onClose={(note) => {
                  setSettling(null);
                  refresh();
                  if (note) say(note);
                }}
              />
            )}
            {settling && 'debt' in settling && (
              <SettleUpSheet
                key={siriAsked}
                debt={settling.debt}
                members={settling.members}
                groupName={settling.groupName}
                currency={settling.currency}
                onClose={() => {
                  setSettling(null);
                  refresh();
                }}
              />
            )}
          </Sheet>

          <Sheet visible={viewing !== null} onClose={() => setViewing(null)}>
            {viewing && (
              <HistoryEntrySheet
                entry={viewing.entry}
                members={viewing.members}
                currency={viewing.currency}
                whole={viewing.whole}
                edit={viewing.edit}
                onEdit={({ expense, groupName, userId }) => {
                  const { groupId, members, currency } = viewing;
                  setViewing(null);
                  const from: Route = { name: 'history', groupId };
                  setRoute({ name: 'editExpense', groupId, groupName, members, currency, expense, userId, from });
                }}
                onClose={() => setViewing(null)}
              />
            )}
          </Sheet>

          <Sheet visible={getPaid.asking} onClose={getPaid.done}>
            {getPaid.asking && <GetPaidSheet upiOnLinks={getPaid.upiOnLinks} onDone={getPaid.done} />}
          </Sheet>

          {/* Over the bar where there is one, so it never hides them; at the bottom, clear of the home indicator, where there isn't. */}
          {tab ? (
            <View
              pointerEvents="box-none"
              style={{ position: 'absolute', left: 0, right: 0, bottom: barSpace }}
              // A view of its own, so the button's shadow doesn't lift it over what's asked.
              collapsable={false}
              importantForAccessibility={under}
            >
              {tab === 'friends' && !IOS && <AddButton target={tour.addTarget} onPress={addWithFriend} />}
              <OfflineBanner />
              <UpdateBanner />
            </View>
          ) : (
            <BannersBelow inset={insets.bottom} />
          )}
          <Notices />
          <Toast text={said} bottom={150} />
          {tab && (
            <View style={StyleSheet.absoluteFill} pointerEvents="box-none" importantForAccessibility={under}>
              <TabBar
                tabs={TABS.map((t) => (t.key === 'friends' ? { ...t, target: tour.tabTarget } : t))}
                current={tab}
                onSelect={(key) => setRoute(TAB_ROUTES[key])}
              />
            </View>
          )}
        </TopLayer>
        {asked && (
          <WidgetAsk
            // Another tap of a widget starts over.
            key={asked.tap}
            ask={asked.ask}
            staysIn={isBill(asked.ask) ? onExpenseIn?.groupId : undefined}
            open={
              lookingAt
                ? {
                    name: lookingAt.expense.description,
                    onPick: () => {
                      setAsked(null);
                      setRoute({ ...lookingAt, scan: { from: asked.ask === 'sharedBill' ? 'shared' : 'camera' } });
                    },
                  }
                : undefined
            }
            onGroup={(snapshot, userId) => {
              setAsked(null);
              goFor(asked.ask, snapshot, userId, lookingAt ? null : onExpenseIn);
            }}
            onNewGroup={() => {
              setAsked(null);
              leaveLink();
              setRoute({ name: 'newGroup', then: asked.ask });
            }}
            onClose={() => {
              setAsked(null);
              // Nothing comes of it, so what was waiting for it to be done needn't.
              setErrand(false);
            }}
            onUp={setAsking}
          />
        )}
        {leaving && (
          <LeaveAsk
            onLeave={() => {
              // And the second tap of one on Leave, on the page that opens.
              guard();
              leaveFor(leaving);
            }}
            onStay={() => setLeaving(null)}
          />
        )}
        {/* Over a popup that's just come up, too, and the bar: the tap that opened it may be half of a double tap. */}
        {guarded && <View style={StyleSheet.absoluteFill} onStartShouldSetResponder={() => true} />}
      </View>
      {tour.marks}
    </MessageHost>
  );
}

/** The tab the app opens on: the groups, or for someone who only splits with a friend or two, in no group, the friends. */
type Home = 'groups' | 'friends';
const homeOf = (view: SyncView | null): Home | undefined =>
  view ? (ordinaryGroups(view).length === 0 && shownGroups(view).length > 0 ? 'friends' : 'groups') : undefined;

type TabKey = 'groups' | 'friends' | 'activity' | 'account' | 'guest';

/**
 * Friends, Groups, Activity and Account. In demo mode, also a Guest link tab, so a judge can jump
 * straight to the guest page without a second device. It opens the seeded
 * `demo` link and Flat 4B fixtures, which only the mock has.
 */
const TABS: ReadonlyArray<TabItem<TabKey>> = [
  { key: 'friends', label: 'Friends', icon: 'friends' },
  { key: 'groups', label: 'Groups', icon: 'groups' },
  { key: 'activity', label: 'Activity', icon: 'activity' },
  { key: 'account', label: 'Account', icon: 'account' },
  ...(isMock() ? [{ key: 'guest', label: 'Guest link', icon: 'link' } as const] : []),
];

const TAB_ROUTES: Record<TabKey, Route> = {
  groups: { name: 'groups' },
  friends: { name: 'friends' },
  activity: { name: 'activity' },
  account: { name: 'account' },
  guest: { name: 'guest', token: 'demo' },
};

/** The tab this route is, if it's one of them: a tab's own screen, not anything opened from it. */
function tabOf(route: Route): TabKey | null {
  switch (route.name) {
    case 'groups':
    case 'friends':
    case 'activity':
      return route.name;
    case 'account':
      return route.page ? null : 'account';
    case 'guest':
      return isMock() ? 'guest' : null;
    default:
      return null;
  }
}

/**
 * The banners under a screen with no tab bar, below its column. Not while the keyboard is up: they'd
 * be under it, and the room a screen leaves for the keyboard (KeyboardBar) counts from the bottom
 * of the window, so a banner under the column would add its own height to that room, as a blank
 * strip between what's being typed and the keyboard. Its own component, so only it is drawn again
 * as the keyboard comes and goes.
 */
function BannersBelow({ inset }: { inset: number }) {
  if (useKeyboardUp()) return null;
  return (
    <>
      <OfflineBanner inset={inset} />
      <UpdateBanner inset={inset} />
    </>
  );
}

/**
 * A group, unless it's only what's between the user and a friend (Group.pair).
 * That's a group to whatever opens one by its id, a link, joining or Siri, but
 * it has no page of its own: the friend's is where it is, so the app goes
 * there instead, without drawing this first.
 */
function GroupOrFriend({ groupId, onFriend, children }: { groupId: string; onFriend: () => void; children: React.ReactNode }) {
  const pair = useGroupSnapshot(groupId)?.group.pair;
  const go = useRef(onFriend);
  go.current = onFriend;
  useLayoutEffect(() => {
    if (pair) go.current();
  }, [pair]);
  return pair ? null : children;
}

/**
 * A change of the user's that the server refused, said wherever they are,
 * with the group it was in: by the time the server answers, they may have
 * moved on from the screen they made it on. The expense shows as the server
 * has it.
 */
function Notices() {
  const appData = useAppData();
  const notices = useNotices();
  const view = useView();
  const [text, show] = useToast();
  useEffect(() => {
    const notice = notices[0];
    if (!notice) return;
    const pair = view?.groups.find((g) => g.group.id === notice.groupId)?.group.pair;
    const name = placeName(view, notice.groupId);
    show(`Couldn’t save that${name ? ` ${pair ? 'with' : 'in'} ${name}` : ''}: ${notice.text}`, true);
    appData.dismiss(notice.id);
  }, [notices, view, appData, show]);
  return <Toast text={text} bottom={150} />;
}

/**
 * The group's shared link, opened in the app by someone who has an account.
 *
 * If they're in the group, the link is just a way to the group: `onIn`. If
 * they aren't, they get the page the link is for, the same one a browser
 * shows: what's been split, who owes whom, a way to pay, and Join, which here
 * goes on to the app's own join screen. Holding the link is all that page
 * ever asks for, so having the app installed doesn't take it away.
 */
function SharedGroup({
  token,
  onIn,
  onJoin,
  onBack,
}: {
  token: string;
  onIn: (groupId: string) => void;
  onJoin: () => void;
  onBack: () => void;
}) {
  const client = useClient();
  const appData = useAppData();
  const [outside, setOutside] = useState(false);

  // Not being able to tell is no reason to keep the page from them, so a failure reads as not being in it.
  useEffect(() => {
    let live = true;
    // The two screens this leads to, for someone who isn't in the group, are asked for alongside
    // and not one after the other: the group's page, and behind its Join, who the link offers to
    // join as. Both are what holding the link shows anyone, and each screen opens on what's here
    // (reads.ts). For someone who is in the group they're let go.
    void warm(appData, client, reads.groupPage(token), GROUP_PAGE_HEAD_MS);
    void warm(appData, client, reads.joinView(token), JOIN_HEAD_MS);
    readNow(appData, client, reads.joinedGroup(token)).then(
      (group) => {
        if (!live) return;
        if (group) onIn(group.id);
        else setOutside(true);
      },
      () => live && setOutside(true)
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, appData, token]);

  if (!outside) {
    return (
      <Screen title="Sattle" onBack={onBack}>
        <Loading lines={3} />
      </Screen>
    );
  }
  return <GroupGuestScreen token={token} onBack={onBack} onJoin={onJoin} />;
}

/** The FAQ from a message's button. From Account, Account says which ways to get paid it's for; here that's asked. */
function FaqOnItsOwn({ onBack }: { onBack: () => void }) {
  return <FaqScreen ways={useGetPaid().ways} onBack={onBack} />;
}

/**
/**
 * Has the phone list the app when a photo or a PDF is shared from another one, for as long as there's a group a bill
 * can go in. On its own, so the rest isn't drawn again with every change to the groups.
 */
function TakesShares() {
  const view = useView();
  const rupees = view ? groupsFor('sharedBill', view.groups).length > 0 : undefined;
  useEffect(() => {
    if (rupees !== undefined) billScanner?.offerShare?.(rupees);
  }, [rupees]);
  return null;
}

/**
 * How many backs it takes to reach the tab the app opens on, for the browser's back button to walk:
 * one more than wherever back goes from here. `groupRoute` is the group a screen of its own goes back
 * to. The guest page has no way back in the app, so the browser's leaves from there.
 */
function depthOf(route: Route, home: Home, groupRoute: (groupId: string) => Route): number {
  const over = (back: Route) => depthOf(back, home, groupRoute) + 1;
  switch (route.name) {
    case 'guest':
      return 0;
    case 'groups':
    case 'friends':
      return route.name === home ? 0 : 1;
    case 'activity':
      return 1;
    case 'account':
      return route.page ? 2 : 1;
    case 'faq':
      return 2;
    case 'newGroup':
    case 'join':
    case 'shared':
      return over({ name: 'groups' });
    case 'group':
      return over(route.from ?? { name: 'groups' });
    case 'friend':
      return over(route.from ?? { name: 'friends' });
    case 'friendExpense':
      return over(route.from);
    case 'addExpense':
    case 'editExpense':
      return over(route.from ?? groupRoute(route.groupId));
    case 'groupSettings':
    case 'history':
    case 'stats':
      return over(groupRoute(route.groupId));
    case 'restore':
      return over({ name: 'groupSettings', groupId: route.groupId });
  }
}

/**
 * Demo only: jump the guest page into each state it can be in. Links are for
 * Priya's debt in Flat 4B, since the seeded demo link already covers Om's,
 * and come from the group's page as every pay link does, so Fresh link is
 * the same link until it's paid. Set EXPO_PUBLIC_MOCK_ALWAYS_FAIL=true to
 * see a fresh link fail.
 */
function GuestScenarios({ onOpen }: { onOpen: (token: string) => void }) {
  const sheet = useSheet();
  const client = useClient();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  /** The page's link for what Priya still owes, with the debt, or null once it's all paid. */
  const linkFor = async () => {
    const debt = (await client.getDebts('g-flat')).find(
      (d) => d.fromMemberId === 'm-flat-priya' && d.toMemberId === 'm-flat-yash'
    );
    if (!debt) return null;
    const onPage = (await client.getGroupGuestView('demo-group')).debts.find((d) => d.from === 'Priya' && d.to === 'Yash')!;
    const { token } = await client.payFromGroupLink('demo-group', onPage.ref);
    return { token, debt };
  };

  const run = (make: () => Promise<string | null>) => async () => {
    setBusy(true);
    setNote(null);
    try {
      const token = await make();
      if (token) onOpen(token);
      else setNote('Priya’s debt is all paid. Reload to reset the demo.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const scenarios: Array<{ label: string; make: () => Promise<string | null> }> = [
    { label: 'Demo link', make: async () => 'demo' },
    { label: 'Fresh link', make: async () => (await linkFor())?.token ?? null },
    {
      label: 'Already settled',
      make: async () => {
        const link = await linkFor();
        if (!link) return null;
        const { groupId, fromMemberId, toMemberId, amount } = link.debt;
        await client.markSettledManually({ groupId, fromMemberId, toMemberId, amount, note: 'cash' });
        return link.token;
      },
    },
    { label: 'Unknown link', make: async () => 'no-such-link' },
  ];

  return (
    <View style={sheet.scenarios}>
      {scenarios.map((sc) => (
        <Pressable key={sc.label} disabled={busy} onPress={run(sc.make)} style={sheet.chip} accessibilityRole="button">
          <Text style={sheet.chipText}>{sc.label}</Text>
        </Pressable>
      ))}
      {note && <Text style={sheet.note}>{note}</Text>}
    </View>
  );
}

const useSheet = makeStyles((color) => ({
  scenarios: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: space.sm,
    padding: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    backgroundColor: color.surfaceSunken,
  },
  chip: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    backgroundColor: color.surface,
  },
  chipText: { ...type.caption, color: color.inkMuted },
  note: { ...type.caption, color: color.inkMuted, width: '100%', textAlign: 'center' },
}));

/**
 * Keeps what Siri can pick from in step with what the app knows, and opens
 * what Siri asks for (useSiri). Draws nothing: a component of its own so that
 * a sync redraws only it, not the screens.
 */
function SiriBridge({ opens }: { opens: SiriOpens }) {
  useSiri(useView(), opens);
  return null;
}

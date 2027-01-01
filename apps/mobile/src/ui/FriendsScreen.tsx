/**
 * Friends: everyone the user is in a group with, each once however many
 * groups that is, with what the two of them owe each other in all of them
 * together (friendsOf). Whoever they only share spends with, outside any
 * group, is here too. Tapping one opens their page.
 *
 * It's laid out as Groups is: where the user stands in all at the top
 * (BalanceCard), here with the faces of who it's with, then the list. Under
 * each name are the tiles of the groups the two of them share, in the
 * colours those have everywhere else.
 *
 * Adding a spend with one of them, or with somebody new, is the + in the
 * header on an iPhone. On Android, and in a browser, it's a button floating
 * over the list, which the navigator draws (AddButton).
 *
 * The app knows two members are one person when an account joined as both, or
 * the user has said so (matchFriends). When it can't tell, and two friends go
 * by one name, a card at the top asks, and the answer is kept for this user
 * alone.
 *
 * Someone whose spends the user has hidden, and who is in no group with them,
 * is under Hidden at the end, where they can be brought back.
 */

import React, { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { friendsOf, inAll, JUST_YOU_TWO, keepsFriends, listOf, sameNameAnswer, sameNameQuestion, toldApart, type Friend } from '../data/friends';
import { ALL_CURRENT_MS, useFirstLoad, useKeepCurrent, useView } from '../data/useAppData';
import { useCurrencyPrefs } from '../prefs/useCurrencyPrefs';
import { useFriendActions } from '../react/useFriendActions';
import { BalanceCard } from './BalanceCard';
import { BalanceRow, RowCard, RowLine, useLargeText } from './BalanceRow';
import { FriendFace } from './FriendFace';
import { IOS } from './glass';
import { GroupTile } from './GroupsListScreen';
import { HeaderButton } from './HeaderButton';
import { Avatar, Button, Card, ErrorState, Glyph, Loading, Pill, Screen } from './primitives';
import { useJustMoved, type JustMoved } from './secondTap';
import { makeStyles, radius, space, type, useColors } from './theme';

/** Whether the list has a button for adding a spend: with nobody on it yet, the button is in the middle of it instead. */
export const canAddFromList = (friends: readonly Friend[]): boolean => friends.length > 0;

export interface FriendsScreenProps {
  onOpen: (friend: Friend) => void;
  /** Adds a spend with someone. */
  onAdd: () => void;
  /** Set to the + in the header, for a tip to point at. */
  addTarget?: React.Ref<React.ComponentRef<typeof View>>;
}

export function FriendsScreen({ onOpen, onAdd, addTarget }: FriendsScreenProps) {
  useScreenView('Friends');
  const s = useStyles();
  const prefs = useCurrencyPrefs();
  const view = useView();
  const first = useFirstLoad();
  useKeepCurrent(ALL_CURRENT_MS);

  const friends = useMemo(() => (view ? friendsOf(view) : null), [view]);
  const listed = useMemo(() => listOf(friends ?? []), [friends]);
  const notes = useMemo(() => toldApart(friends ?? []), [friends]);
  const hidden = useMemo(() => (friends ?? []).filter((f) => f.shared.length === 0), [friends]);
  const standings = useMemo(() => inAll(listed).map(({ currency, net, ...ways }) => ({ currency, net, ways })), [listed]);
  // A server from before friends keeps nothing the user says about them, so nothing is asked.
  const keeps = keepsFriends(view);
  const asked = useMemo(
    () => (keeps && friends ? sameNameQuestion(friends, view?.friends?.people) : null),
    [keeps, friends, view?.friends?.people]
  );
  // As one goes, by an answer or by being shown again, what was after it is under the finger.
  const answered = useJustMoved();

  return (
    <Screen
      title="Sattle"
      brand
      right={
        IOS && keeps && canAddFromList(friends ?? []) ? (
          // As tall as the glass is, it would push the title lower than the other tabs have theirs.
          <View ref={addTarget} collapsable={false} style={{ marginVertical: -7 }}>
            <HeaderButton name="plus" label="Add expense" onPress={onAdd} />
          </View>
        ) : undefined
      }
    >
      {friends?.length === 0 && <NoFriends onAdd={keeps ? onAdd : undefined} />}
      {/* Not when it couldn't be asked: that isn't the same as nothing being owed. */}
      {(friends ? friends.length > 0 : first.waiting) && (
        <BalanceCard label="Across all friends" standings={standings} waiting={!friends} currency={prefs.newGroups} />
      )}

      {asked && <SamePerson key={asked.map((f) => f.id).join()} asked={asked} notes={notes} answered={answered} />}

      {(!friends || listed.length > 0) && (
        <View style={{ gap: space.sm }}>
          <Text style={s.title} accessibilityRole="header">
            Friends
          </Text>
          {!friends && first.waiting && <Loading lines={3} />}
          {!friends && first.error && <ErrorState message={first.error.message} error={first.error} onRetry={first.retry} />}
          {listed.length > 0 && (
            <RowCard>
              {listed.map((friend, i) => (
                <BalanceRow
                  key={friend.id}
                  face={<FriendFace name={friend.name} />}
                  name={friend.name}
                  note={<Where friend={friend} said={notes.get(friend.id)} />}
                  totals={friend.totals}
                  settled={friend.started && 'said'}
                  last={i === listed.length - 1}
                  onPress={() => {
                    analytics.tap('Friend', { control: 'row' });
                    onOpen(friend);
                  }}
                />
              ))}
            </RowCard>
          )}
        </View>
      )}

      {hidden.length > 0 && <Hidden friends={hidden} notes={notes} answered={answered} />}

      {/* The floating button, where there is one, is clear of the last row. */}
      {!IOS && canAddFromList(friends ?? []) && <View style={{ height: 40 }} />}
    </Screen>
  );
}

/** How many groups have their tile under a name. The words beside them say how many there are. */
const TILES = 3;

/** Under a friend's name: the groups the two of them share, by their tiles, and the one group's name or how many. */
function Where({ friend, said }: { friend: Friend; said?: string }) {
  const s = useStyles();
  const groups = friend.shared.map((x) => x.snapshot.group).filter((g) => !g.pair);
  const [only, another] = groups;
  return (
    <View style={s.where}>
      {groups.length > 0 && (
        <View style={s.tiles}>
          {groups.slice(0, TILES).map((g) => (
            <GroupTile key={g.id} name={g.name} size={18} />
          ))}
        </View>
      )}
      {/* `said` tells them from another friend of the name, which how many groups wouldn't. */}
      <Text style={s.whereText} numberOfLines={1}>
        {said ?? (another ? `${groups.length} groups` : (only?.name ?? JUST_YOU_TWO))}
      </Text>
    </View>
  );
}

/** In place of the list, for someone with nobody on it. */
function NoFriends({ onAdd }: { onAdd?: () => void }) {
  const color = useColors();
  const s = useStyles();
  return (
    <View style={s.start}>
      <View style={s.startFaces} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        <FriendFace name="A" size={44} />
        <View style={s.startFront}>
          <Glyph name="addPerson" ink={color.accent} size={26} weight={1.8} />
        </View>
        <FriendFace name="R" size={44} />
      </View>
      <Text style={s.title}>No friends yet</Text>
      {onAdd && (
        <View style={{ alignSelf: 'stretch' }}>
          <Button label="Add expense" variant="primary" onPress={onAdd} />
        </View>
      )}
    </View>
  );
}

/**
 * Two friends by one name, in groups the app can't join up: whether they're
 * one person. Asked until it's answered, since the totals are wrong for
 * someone who is, and right either way once it has been.
 */
function SamePerson({
  asked,
  notes,
  answered,
}: {
  asked: readonly Friend[];
  notes: ReadonlyMap<string, string>;
  /** The list's, as the next question takes this one's place once it's answered. */
  answered: JustMoved;
}) {
  const s = useStyles();
  const { setPeople } = useFriendActions();
  const large = useLargeText();
  const [busy, setBusy] = useState<'same' | 'different' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = asked[0]!.name;

  const answer = async (same: boolean) => {
    if (busy || answered.just()) return;
    setBusy(same ? 'same' : 'different');
    setError(null);
    try {
      // The list is put right as the answer lands, and this card goes from it.
      await setPeople(sameNameAnswer(asked, same));
      answered.moved();
      analytics.action('same person', { outcome: same ? 'same' : 'different', from: 'list' });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card style={{ gap: space.md }}>
      <View style={s.askHead}>
        <FriendFace name={name} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.askTitle} accessibilityRole="header">
            Same {name}?
          </Text>
          <Text style={s.askWhere}>{asked.map((f) => notes.get(f.id)).filter(Boolean).join(' · ')}</Text>
        </View>
      </View>
      {/* Side by side until the text is too big for two of them on a line. */}
      <View style={[s.askActions, large && { flexDirection: 'column' }]}>
        <Pill label="Different" grow={!large} busy={busy === 'different'} disabled={busy !== null} onPress={() => void answer(false)} />
        <Pill label="Same person" variant="primary" grow={!large} busy={busy === 'same'} disabled={busy !== null} onPress={() => void answer(true)} />
      </View>
      {error && <Text style={s.error}>{error}</Text>}
    </Card>
  );
}

/** Whoever the user has put out of sight, behind a tap, each with a way back. */
function Hidden({
  friends,
  notes,
  answered,
}: {
  friends: readonly Friend[];
  notes: ReadonlyMap<string, string>;
  /** Whoever is shown goes from here, and the next one takes their place. */
  answered: JustMoved;
}) {
  const color = useColors();
  const s = useStyles();
  const { setHidden } = useFriendActions();
  const large = useLargeText();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = async (friend: Friend) => {
    if (answered.just()) return;
    setBusy(friend.id);
    setError(null);
    try {
      await setHidden(friend.hidden.map((x) => x.snapshot.group.id), false);
      answered.moved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ gap: space.sm }}>
      <Pressable
        onPress={() => {
          analytics.tap('Hidden', { control: 'expander', open: !open });
          setOpen(!open);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        style={({ pressed }) => [s.hidden, pressed && { opacity: 0.6 }]}
      >
        <Text style={s.hiddenText}>Hidden</Text>
        <Glyph name={open ? 'chevronDown' : 'chevronRight'} ink={color.inkMuted} size={16} weight={2.2} />
      </Pressable>
      {open && (
        <RowCard>
          {friends.map((friend, i) => (
            <View key={friend.id}>
              <View style={s.hiddenRow}>
                <Avatar name={friend.name} size={40} dim />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.hiddenName} numberOfLines={large ? undefined : 1}>
                    {friend.name}
                  </Text>
                  {notes.has(friend.id) && <Text style={s.askWhere}>{notes.get(friend.id)}</Text>}
                </View>
                <Pill
                  label="Show"
                  accessibilityLabel={`Show ${friend.name}`}
                  busy={busy === friend.id}
                  disabled={busy !== null}
                  onPress={() => void show(friend)}
                />
              </View>
              {i < friends.length - 1 && <RowLine />}
            </View>
          ))}
        </RowCard>
      )}
      {error && <Text style={s.error}>{error}</Text>}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  title: { ...type.heading, color: color.ink },
  where: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  tiles: { flexDirection: 'row', gap: 3 },
  whereText: { ...type.caption, color: color.inkFaint, flexShrink: 1 },
  start: {
    alignItems: 'center',
    backgroundColor: color.accentWash,
    borderWidth: 2,
    borderColor: color.accent,
    borderRadius: radius.lg + 2,
    padding: space.lg,
    paddingTop: space.xl,
    gap: space.md,
  },
  startFaces: { flexDirection: 'row', alignItems: 'center' },
  startFront: {
    width: 60,
    height: 60,
    marginHorizontal: -10,
    zIndex: 1,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.surface,
    borderWidth: 2,
    borderColor: color.accent,
  },
  askHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  askTitle: { ...type.body, fontWeight: '600', color: color.ink },
  askWhere: { ...type.caption, color: color.inkFaint, marginTop: 1 },
  askActions: { flexDirection: 'row', gap: space.sm },
  error: { ...type.caption, color: color.danger },
  hidden: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: space.xs, minHeight: 44 },
  hiddenText: { ...type.label, color: color.inkMuted },
  hiddenRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingVertical: space.md, paddingHorizontal: space.lg },
  hiddenName: { ...type.body, color: color.inkMuted },
}));

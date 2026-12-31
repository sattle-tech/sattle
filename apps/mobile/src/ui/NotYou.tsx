/**
 * Who the user is in a group, and putting it right when that isn't them.
 * Whoever opens a group's link picks which of its people they are
 * (JoinScreen), and can pick the wrong one. "Not you?", in Manage group, asks
 * again: this device is then the one they pick, or somebody new under the
 * name they give.
 *
 * It's one step, so they're never out of the group, and it doesn't wait until
 * they're settled up, as leaving does: what the wrong name owes was never
 * theirs, and stays with the name. When it can't be done, the server says why
 * (PUT /groups/:id/me).
 *
 * What two friends share (Group.pair) has a link too, with the two of them to
 * pick from. There it's asked from the friend's page, behind ⋯ (FriendScreen),
 * and nobody is added to it, so whoever is neither of them leaves.
 *
 * Left out where there's nothing to put right: for whoever made the group,
 * who didn't pick their name from a list, with nobody else to be, for the
 * only one on a name two friends share, which has to stay somebody's, and on
 * a server from before it.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { accountsOf, isHeldBy, type GroupSnapshot, type Member, type WhoIAm } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { isUnconfirmed } from '../data/changes';
import { keepsFriends } from '../data/friends';
import { reads } from '../data/reads';
import { useAppData, useGroupChanges, useGroupSnapshot, useViewPart } from '../data/useAppData';
import { withGroup, withMember, withoutGroup } from '../data/views';
import { useActionKeys, useClient } from '../react/SattleProvider';
import { useLargeText } from './BalanceRow';
import { Avatar, Button, Card, Divider, ErrorState, Pill, SectionLabel, Sheet, SheetBody } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';

/** Manage group: the name the user has in this group, and "Not you?". */
export function NotYou({
  groupId,
  asked,
}: {
  groupId: string;
  /** Something is being asked over the page, which the sheet would hide. */
  asked?: boolean;
}) {
  const s = useStyles();
  const large = useLargeText();
  // The server that keeps friends is the one that can do this.
  const able = useViewPart(keepsFriends);
  const userId = useViewPart((v) => v?.user.id);
  const snap = useGroupSnapshot(groupId);
  const who = useMemo(() => whoIn(snap, userId), [snap, userId]);
  // Who they were as they opened the sheet. It's up for as long as they still are: a switch whose
  // answer was lost has gone through all the same, and the next sync closes it.
  const [askedAs, setAskedAs] = useState<string | null>(null);
  useEffect(() => {
    if (asked) setAskedAs(null);
  }, [asked]);

  if (!able || !who) return null;
  const { me, others } = who;
  const asking = askedAs === me.id;
  const close = () => setAskedAs(null);

  return (
    <View>
      <SectionLabel>You</SectionLabel>
      <Card style={s.you}>
        <Avatar name={me.displayName} me />
        {/* The name has the line to itself when the text is large. */}
        <View style={[s.who, large && s.whoLarge]}>
          <Text style={[s.name, large && s.nameLarge]}>{me.displayName}</Text>
          <Pill label="Not you?" onPress={() => setAskedAs(me.id)} />
        </View>
      </Card>

      {/* Inside the screen's scroll, which lets a tap through while the keyboard is up (Screen). */}
      <Sheet visible={asking} onClose={close}>
        {asking && <WhoAreYou groupId={groupId} me={me} others={others} onClose={close} />}
      </Sheet>
    </View>
  );
}

/** The user and everybody else in the group, or null where there's nothing to put right (see the top). */
export function whoIn(snap: GroupSnapshot | undefined, userId: string | undefined): { me: Member; others: Member[] } | null {
  if (!snap || !userId) return null;
  const { group, members } = snap;
  const me = members.find((m) => isHeldBy(m, userId));
  if (!me || (group.pair && accountsOf(me).length === 1)) return null;
  // On another device of whoever made it, the name was picked like anyone else's.
  if (group.createdByMemberId === me.id && me.claimedByUserId === userId) return null;
  const others = members.filter((m) => m.id !== me.id);
  return others.length > 0 ? { me, others } : null;
}

/** The row that isn't anyone on the list. No member has it as an id. */
const NOBODY = '+';

/**
 * The sheet: everybody else in the group, as the join page lists them, and a
 * name of their own for someone who isn't on it. What to do about it stays
 * under the list, so a long one never hides it, and so does the name's field,
 * which the keyboard would otherwise come up over.
 */
export function WhoAreYou({
  groupId,
  me,
  others,
  pair,
  onSwitch,
  onLeave,
  onClose,
}: {
  groupId: string;
  me: Member;
  others: readonly Member[];
  /** It's what two friends share: someone who isn't on the list leaves. */
  pair?: boolean;
  /** The server is being asked to switch them. Before it answers, since it can have done it and the answer be lost. */
  onSwitch?: () => void;
  /** They've left it, and the app is about to show that. */
  onLeave?: () => void;
  onClose: () => void;
}) {
  useScreenView('Not you', { groupId });
  const color = useColors();
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  const saving = isUnconfirmed(groupId, useGroupChanges(groupId));
  const [choice, setChoice] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Error | null>(null);
  /** They tapped Switch while a change of theirs was still being saved. */
  const [held, setHeld] = useState(false);

  const neither = choice === NOBODY;
  const leaving = neither && pair;
  const adding = neither && !pair;
  const picked = others.find((m) => m.id === choice);
  const name = adding ? draft.trim() : (picked?.displayName ?? '');

  const choose = (next: string) => {
    setChoice(next);
    setFailed(null);
    setHeld(false);
  };

  const submit = async () => {
    if (!(name || leaving) || busy) return;
    setFailed(null);
    // A change on its way was made as the name they have now, and would reach the server as somebody else's.
    setHeld(saving);
    if (saving) return;
    setBusy(true);
    const who: WhoIAm = picked ? { memberId: picked.id } : { displayName: name };
    try {
      if (leaving) {
        await keys.run('leave', { groupId }, (k) => client.leaveGroup(groupId, k));
        onLeave?.();
        appData.known((v) => withoutGroup(v, groupId), groupId);
      } else {
        onSwitch?.();
        const now = await keys.run('be-someone-else', { groupId, who }, (k) => client.beSomeoneElse(groupId, who, k));
        appData.known((v) => withGroup(v, groupId, (g) => nowAs(g, v.user.id, now)), groupId);
      }
      // Whether their UPI ID shows on the group's link was chosen as the name they had, and went with it.
      appData.forget(reads.upiOnGroupLink(groupId).key);
      // For everything: what they share with a friend can change with it.
      void appData.sync();
      onClose();
    } catch (e) {
      setFailed(e instanceof Error ? e : new Error('That didn’t work. Try again.'));
      setBusy(false);
    }
  };

  return (
    <>
      <SheetBody title="Who are you?" onClose={onClose}>
        <Card style={{ padding: 0 }}>
          <View accessibilityRole="radiogroup" accessibilityLabel="Who are you?">
            {others.map((m, i) => {
              const on = m.id === choice;
              return (
                <View key={m.id}>
                  {i > 0 && <Divider />}
                  <Choice
                    label={m.displayName}
                    face={<Avatar name={m.displayName} dim={!on} />}
                    on={on}
                    first={i === 0}
                    disabled={busy}
                    onPress={() => {
                      analytics.tap('Pick name', { control: 'radio', joined: Boolean(m.claimedByUserId) });
                      choose(m.id);
                    }}
                  />
                </View>
              );
            })}
            <Divider />
            <Choice
              label="I’m not on this list"
              face={
                <View style={[s.plus, neither && { backgroundColor: color.surface }]}>
                  <Text style={s.plusText}>{pair ? '×' : '+'}</Text>
                </View>
              }
              on={neither}
              last
              disabled={busy}
              onPress={() => {
                analytics.tap(pair ? 'Neither of them' : 'Add myself', { control: 'radio' });
                choose(NOBODY);
              }}
            />
          </View>
        </Card>
      </SheetBody>

      <View style={s.foot}>
        {adding && (
          // Empty to start with: what the account is called may be the wrong name too.
          <TextInput
            style={s.input}
            value={draft}
            onChangeText={(text) => {
              setDraft(text);
              setFailed(null);
            }}
            onSubmitEditing={submit}
            returnKeyType="done"
            placeholder="Your name"
            placeholderTextColor={color.inkFaint}
            accessibilityLabel="Your name"
            maxLength={40}
            autoCapitalize="words"
            // Done on the keyboard switches at once, so a name the phone had corrected would go unseen.
            autoCorrect={false}
            editable={!busy}
            autoFocus
          />
        )}
        <View accessibilityLiveRegion="polite">
          {failed ? (
            <ErrorState message={failed.message} error={failed} />
          ) : (
            <Text style={s.line}>
              {held && saving
                ? 'Saving your last change. Try again in a moment.'
                : picked?.claimedByUserId
                  ? `${picked.displayName} has already joined. Switch only if that’s you.`
                  : `Everything stays with ${me.displayName}. Only this device ${leaving ? 'leaves' : 'switches'}.`}
            </Text>
          )}
        </View>
        <Button
          label={leaving ? 'Leave' : name ? `Switch to ${name}` : 'Switch'}
          // Only pressable once there's a name.
          track={leaving ? 'Leave' : 'Switch to them'}
          variant="primary"
          busy={busy}
          disabled={!(name || leaving)}
          onPress={submit}
        />
      </View>
    </>
  );
}

/** One of the people they could be, drawn as the join page draws it. */
function Choice({
  label,
  face,
  on,
  first,
  last,
  disabled,
  onPress,
}: {
  label: string;
  face: React.ReactNode;
  on: boolean;
  first?: boolean;
  last?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const s = useStyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled }}
      // A browser is told separately: react-native-web doesn't read accessibilityState.
      aria-checked={on}
      style={({ pressed }) => [s.row, first && s.rowFirst, last && s.rowLast, (on || pressed) && s.rowOn]}
    >
      {face}
      <Text style={s.name}>{label}</Text>
      <View style={[s.radio, on && s.radioOn]}>{on && <View style={s.radioDot} />}</View>
    </Pressable>
  );
}

/**
 * The group with the user as `now` in it, as the server has it. The name they
 * had is its other devices' if there are any, and otherwise nobody's again.
 */
function nowAs(g: GroupSnapshot, userId: string, now: Member): GroupSnapshot {
  const members = g.members.map((m): Member => {
    if (m.id === now.id || !isHeldBy(m, userId)) return m;
    const [first, ...rest] = accountsOf(m).filter((id) => id !== userId);
    return first
      ? { ...m, claimedByUserId: first, alsoHeldBy: rest.length > 0 ? rest : undefined }
      : { id: m.id, groupId: m.groupId, displayName: m.displayName, status: 'ghost' };
  });
  return withMember({ ...g, members }, now);
}

const useStyles = makeStyles((color) => ({
  you: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  who: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
  whoLarge: { flexDirection: 'column', alignItems: 'flex-start', gap: space.sm },
  nameLarge: { flex: undefined },
  name: { ...type.body, flex: 1, fontWeight: '500', color: color.ink },

  // The rows are the join page's (JoinScreen).
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  // The card's corners are rounded and it doesn't clip, so the rows at its ends are too.
  rowFirst: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  rowLast: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg },
  rowOn: { backgroundColor: color.accentWash },
  // The same circle an avatar is, for the row that has no name yet.
  plus: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: color.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusText: { ...type.heading, color: color.accent },
  radio: {
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.lineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: color.accent },
  radioDot: { width: 10, height: 10, borderRadius: radius.pill, backgroundColor: color.accent },

  // As wide as what's above it (SheetBody), and as far off the bottom.
  foot: {
    paddingHorizontal: space.lg + 4,
    paddingTop: space.md,
    paddingBottom: space.xl,
    gap: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  input: {
    minHeight: 46,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    ...type.body,
    color: color.ink,
    backgroundColor: color.paper,
  },
  line: { ...type.caption, color: color.inkMuted, lineHeight: 18 },
}));

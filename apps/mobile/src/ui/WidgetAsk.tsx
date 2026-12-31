/**
 * What a home screen widget opened the app for, a bill shared with it, or a
 * screen in a group that a message's button opens (widgets/links.ts), on its
 * way to a group: none of them can say which one it's for,
 * so with more than one to choose from, this asks. With one, it goes straight
 * there, unless that would lose something they were typing. And with an expense
 * open that they may only have been looking at, it asks whether the bill is for
 * that one: a bill takes the place of the amount and the split it has.
 *
 * A bill needs a group kept in rupees. Someone with groups and none of them in
 * rupees is told so, and someone with no groups at all is told that it takes
 * one. A phone that can't read a bill, or can't just now, says that.
 *
 * It's a popup in the page, like what comes after it, and it closes nothing:
 * whatever's under it is as it was until a group is picked.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { GroupSnapshot } from '@sattle/core';

import { analytics } from '../analytics/analytics';
import { stopWords } from '../bill/scanning';
import { scansBills } from '../bill/useBillScan';
import { ordinaryGroups } from '../data/friends';
import { useView } from '../data/useAppData';
import { groupsFor, isBill, type Ask } from '../widgets/links';
import { GroupTile } from './GroupsListScreen';
import { Button, Popup } from './primitives';
import { makeStyles, space, type, useColors } from './theme';
import { hasUnsaved } from './unsaved';

export interface WidgetAskProps {
  ask: Ask;
  /** The group whose form they're on, if it can go on there with what's typed. */
  staysIn?: string;
  /** The expense that's open, when a bill could be for that one as well as for a new one. */
  open?: { name: string; onPick: () => void };
  /** It's for this group. `userId` is who is signed in. */
  onGroup: (snapshot: GroupSnapshot, userId: string) => void;
  onNewGroup: () => void;
  /** Nothing comes of it. */
  onClose: () => void;
  /** Whether there's something up now, over the page. Until the groups have been read there isn't. */
  onUp: (up: boolean) => void;
}

/** Before something they've tapped takes them off a page with something typed on it. */
export function LeaveAsk({ label = 'Leave', onLeave, onStay }: { label?: string; onLeave: () => void; onStay: () => void }) {
  const s = useStyles();
  return (
    <Popup
      title="Leave this page?"
      onClose={onStay}
      buttons={
        <>
          <Button label={label} variant="primary" onPress={onLeave} />
          <Button label="Stay here" variant="quiet" onPress={onStay} />
        </>
      }
    >
      <Text style={s.body}>What you’ve typed here isn’t saved, and won’t be kept.</Text>
    </Popup>
  );
}

const LEAVE_FOR: Partial<Record<Ask, string>> = { addExpense: 'Add an expense', scanBill: 'Scan the bill', sharedBill: 'Read the bill' };

export function WidgetAsk({ ask, staysIn, open, onGroup, onNewGroup, onClose, onUp }: WidgetAskProps) {
  const color = useColors();
  const s = useStyles();
  // Opened by the widget, the app may still be reading the groups. This waits for them, behind nothing.
  const view = useView();
  const groups = useMemo(() => view && groupsFor(ask, view.groups), [ask, view]);
  const pick = (snapshot: GroupSnapshot) => onGroup(snapshot, view!.user.id);
  // As it was when they came back to it.
  const [typed] = useState(hasUnsaved);

  const can = !isBill(ask) || scansBills('INR');
  const only = groups?.length === 1 ? groups[0]! : null;
  const straight = can && only !== null && !open && (!typed || only.group.id === staysIn);
  useEffect(() => {
    if (straight) pick(only!);
    // Once, as it's known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [straight]);

  const up = !can || (groups !== null && groups !== undefined && !straight);
  useEffect(() => {
    onUp(up);
    return () => onUp(false);
  }, [up, onUp]);

  const notNow = <Button label="Not now" variant="quiet" onPress={onClose} />;
  if (!can) {
    const { title, body } = stopWords('unsupported');
    return (
      <Popup title={title} onClose={onClose} buttons={<Button label="OK" onPress={onClose} />}>
        <Text style={s.body}>{body}</Text>
      </Popup>
    );
  }
  if (!view || !groups || straight) return null;
  if (groups.length === 0 && !open) {
    const none = ordinaryGroups(view).length === 0;
    return (
      <Popup
        title={none ? 'No groups yet' : 'No group in rupees yet'}
        onClose={onClose}
        buttons={
          <>
            <Button label="New group" variant="primary" onPress={onNewGroup} />
            {notNow}
          </>
        }
      >
        <Text style={s.body}>
          {isBill(ask)
            ? `Bills can be ${ask === 'sharedBill' ? 'read' : 'scanned'} in a group kept in rupees.`
            : ask === 'addExpense'
              ? 'An expense goes in a group.'
              : 'You need a group for this.'}
        </Text>
      </Popup>
    );
  }
  if (only && !open) {
    return <LeaveAsk label={LEAVE_FOR[ask]} onLeave={() => pick(only)} onStay={onClose} />;
  }
  return (
    <Popup
      title={open ? 'What is the bill for?' : isBill(ask) ? 'Which group is the bill for?' : ask === 'addExpense' ? 'Which group is it for?' : 'Which group?'}
      onClose={onClose}
      buttons={notNow}
    >
      {typed && (
        <Text style={s.body}>
          What you’ve typed here isn’t saved, and won’t be kept
          {open ? ' if it’s for a new one' : staysIn && groups.some((g) => g.group.id === staysIn) ? ' if it’s for another group' : ''}.
        </Text>
      )}
      <View style={s.list}>
        {open && (
          <Pressable
            onPress={() => {
              analytics.tap('Open expense', { control: 'widget', ask });
              open.onPick();
            }}
            accessibilityRole="button"
            style={({ pressed }) => [s.row, pressed && { backgroundColor: color.surfaceSunken }]}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.name} numberOfLines={1}>
                {open.name}
              </Text>
              <Text style={s.people}>The expense you have open</Text>
            </View>
          </Pressable>
        )}
        {groups.map((snapshot, i) => {
          const { group, members } = snapshot;
          return (
            <Pressable
              key={group.id}
              onPress={() => {
                analytics.tap('Group', { control: 'widget', ask, groupId: group.id });
                pick(snapshot);
              }}
              accessibilityRole="button"
              style={({ pressed }) => [s.row, (i > 0 || open) && s.rowBorder, pressed && { backgroundColor: color.surfaceSunken }]}
            >
              <GroupTile name={group.name} size={36} />
              <View style={{ flex: 1 }}>
                <Text style={s.name} numberOfLines={1}>
                  {group.name}
                </Text>
                <Text style={s.people} numberOfLines={1}>
                  {open ? 'A new expense' : members.length === 1 ? 'Just you' : `${members.length} people`}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </Popup>
  );
}

const useStyles = makeStyles((color) => ({
  body: { ...type.body, color: color.inkMuted },
  // To the card's own edges, so a row pressed is a band across it.
  list: { marginHorizontal: -space.xl, marginTop: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingHorizontal: space.xl, paddingVertical: space.sm },
  rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  name: { ...type.body, fontWeight: '500', color: color.ink },
  people: { ...type.caption, color: color.inkMuted, marginTop: 1 },
}));

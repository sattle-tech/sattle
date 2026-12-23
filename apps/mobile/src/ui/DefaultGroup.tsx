/**
 * The default group: where a spend told to Siri goes when it doesn't name a
 * group, or when the people named are in more than one. One for the account,
 * kept on the server (SyncView.defaultGroupId), so it's the same on every
 * device. Shown only where Siri can use it (siriAvailable): Account has a page
 * for it, with what to say to Siri, and Manage group a switch.
 */

import React, { useState } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { useAppData, useViewPart } from '../data/useAppData';
import { useClient } from '../react/SattleProvider';
import { Card, Divider, SectionLabel } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';

/** The default group, and a way to change it: shown at once, and kept in what the app knows. */
export function useDefaultGroup() {
  const client = useClient();
  const appData = useAppData();
  const groupId = useViewPart((v) => v?.defaultGroupId ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (next: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await client.setDefaultGroup(next);
      appData.known((v) => ({ ...v, defaultGroupId: answer.groupId }));
      void appData.sync();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t change that. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { groupId, choose, busy, error };
}

/** What can be said to Siri, as App Shortcuts lists it (app-intents/SattleShortcuts.swift). */
const SAY: { say: string; does: string }[] = [
  {
    say: 'Ask Sattle',
    does: 'Then anything, in your own words: “how much do I owe Aman”, “what did we spend in Goa trip”, “dinner 2400 with Priya”',
  },
  { say: 'Add a spend in Sattle', does: '“Dinner, 2400, with Priya and Aman”, or “split with everyone”' },
  { say: 'Who owes me in Sattle', does: 'Overall, with someone, or in a group' },
  { say: 'What I spent this month in Sattle', does: 'Or today, this week, last month. “My groups” and “My last expense” too' },
  { say: 'Priya paid me in Sattle', does: 'Marks it paid. “I paid Aman in Sattle” the other way' },
  { say: 'Mark a payment in Sattle', does: '“Priya paid me 500”: part of a debt' },
  { say: 'Pay Aman in Sattle', does: 'Opens what you owe Aman, to pay it' },
  { say: 'Remove my last spend in Sattle', does: 'Takes back the last one you added' },
  { say: 'Make a group in Sattle', does: '“Goa trip with Priya and Aman”' },
  { say: 'Add someone to Goa trip in Sattle', does: 'Asks who, and checks before adding them' },
];

/** Account → Default group: pick one, or none, and what to say to Siri. */
export function DefaultGroupPage() {
  const s = useStyles();
  const color = useColors();
  // What's between the user and a friend is found by the friend's name, so it's never the one meant by saying nothing.
  const groups = (useViewPart((v) => v?.groups) ?? []).filter((g) => !g.group.pair);
  const { groupId, choose, busy, error } = useDefaultGroup();
  const options = [
    ...groups.map((g) => ({ id: g.group.id as string | null, name: g.group.name })),
    { id: null, name: 'None' },
  ];

  return (
    <View style={{ gap: space.lg }}>
      <Text style={s.body}>
        A spend you tell Siri about goes here when you don’t name a group, or when the people you name are in more
        than one. Anything that fits one group goes there.
      </Text>

      <Card style={{ padding: 0 }}>
        {options.map((o, i) => {
          const on = o.id === groupId;
          return (
            <View key={o.id ?? 'none'}>
              {i > 0 && <Divider />}
              <Pressable
                onPress={() => {
                  analytics.tap('Default group', { control: 'radio', none: o.id === null });
                  if (!on) void choose(o.id);
                }}
                disabled={busy}
                accessibilityRole="radio"
                accessibilityState={{ checked: on, disabled: busy }}
                aria-checked={on}
                accessibilityLabel={o.name}
                style={({ pressed }) => [
                  s.row,
                  i === 0 && s.rowFirst,
                  i === options.length - 1 && s.rowLast,
                  (on || pressed) && s.rowOn,
                ]}
              >
                <Text style={[s.name, o.id === null && { color: color.inkMuted }]} numberOfLines={1}>
                  {o.name}
                </Text>
                <View style={[s.radio, on && s.radioOn]}>{on && <View style={s.radioDot} />}</View>
              </Pressable>
            </View>
          );
        })}
      </Card>
      {error && <Text style={s.error}>{error}</Text>}

      <View>
        <SectionLabel>Say to Siri</SectionLabel>
        <Card style={{ gap: space.md }}>
          {SAY.map((x) => (
            <View key={x.say} style={{ gap: 2 }}>
              <Text style={s.say}>“{x.say}”</Text>
              <Text style={s.caption}>{x.does}</Text>
            </View>
          ))}
        </Card>
        <Text style={[s.caption, { marginTop: space.sm }]}>
          Sattle does it at once and says what it did, and in which group. It asks first only when it has to pick a
          group for you, add someone to one, or make one. If it can’t follow, it says what it can do and asks again.
        </Text>
      </View>
    </View>
  );
}

/** Manage group: whether this group is the default. */
export function DefaultGroupSwitch({ groupId }: { groupId: string }) {
  const s = useStyles();
  const color = useColors();
  const current = useDefaultGroup();
  const on = current.groupId === groupId;
  return (
    <View>
      <SectionLabel>Siri</SectionLabel>
      <Card style={{ gap: space.sm }}>
        <View style={s.switchRow}>
          <View style={{ flex: 1, gap: space.xs }}>
            <Text style={s.switchTitle}>Default group</Text>
            <Text style={s.caption}>
              {on
                ? 'A spend you tell Siri about comes here when you don’t name a group.'
                : 'Make this the group a spend you tell Siri about goes to when you don’t name one.'}
            </Text>
          </View>
          <Switch
            value={on}
            onValueChange={(next) => {
              analytics.tap('Default group', { control: 'switch', on: next });
              void current.choose(next ? groupId : null);
            }}
            disabled={current.busy}
            accessibilityLabel="Default group"
            trackColor={{ false: color.lineStrong, true: color.accent }}
            thumbColor={color.surface}
            ios_backgroundColor={color.lineStrong}
          />
        </View>
        {current.error && <Text style={s.error}>{current.error}</Text>}
      </Card>
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  body: { ...type.body, color: color.inkMuted },
  caption: { ...type.caption, color: color.inkMuted, lineHeight: 18 },
  error: { ...type.caption, color: color.danger },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, minHeight: 52 },
  // The card's corners are rounded and it doesn't clip, so the rows at its ends are too.
  rowFirst: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  rowLast: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg },
  rowOn: { backgroundColor: color.accentWash },
  name: { ...type.body, flex: 1, fontWeight: '500', color: color.ink },
  radio: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.lineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: color.accent },
  radioDot: { width: 12, height: 12, borderRadius: radius.pill, backgroundColor: color.accent },
  say: { ...type.body, fontWeight: '600', color: color.ink },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  switchTitle: { ...type.body, fontWeight: '600', color: color.ink },
}));

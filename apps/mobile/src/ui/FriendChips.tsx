/**
 * The user's friends as chips, to put in a group with a tap: under the field
 * a name is typed in, in New group and in Add people. Which of them is
 * friendsToOffer's to say.
 *
 * A tap says more than a name does. Whoever is tapped is then the same friend
 * in this group too, so of two friends by one name, each has what tells them
 * apart under it (toldApart).
 */

import React, { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { friendsOf, toldApart, type Friend } from '../data/friends';
import { useView } from '../data/useAppData';
import { friendsToOffer, type InGroup } from './friendPicks';
import { Avatar, Glyph } from './primitives';
import { useSecondTap } from './secondTap';
import { makeStyles, radius, space, type, useColors } from './theme';

export function FriendChips({
  already,
  typed,
  disabled,
  onPick,
}: {
  /** Who is in the group, or going in. The same array until that changes. */
  already: readonly InGroup[];
  /** What's in the field they're under: only the names that start with it are shown. */
  typed: string;
  disabled?: boolean;
  /** `note` is what the chip has under the name, if anything. */
  onPick: (friend: Friend, note?: string) => void;
}) {
  const color = useColors();
  const s = useStyles();
  const view = useView();
  const friends = useMemo(() => (view ? friendsOf(view) : []), [view]);
  const notes = useMemo(() => toldApart(friends), [friends]);
  const all = useMemo(() => friendsToOffer(friends, already), [friends, already]);
  const shown = useMemo(() => friendsToOffer(friends, already, typed), [friends, already, typed]);
  const typing = typed.trim() !== '';
  // While a name is typed they keep the room they had, or what's under them would move with every letter.
  // In New group the field itself would: the page is scrolled to its end by then, and would get shorter.
  const [room, setRoom] = useState(0);
  // A friend who's tapped moves the rest: a second tap in the same place would add whoever is there by then.
  const isSecondTap = useSecondTap();

  if (all.length === 0) return null;
  return (
    <View
      style={[s.chips, typing && { minHeight: room }]}
      onLayout={(e) => {
        if (!typing) setRoom(e.nativeEvent.layout.height);
      }}
    >
      {shown.map((friend) => {
        const note = notes.get(friend.id);
        return (
          <Pressable
            key={friend.id}
            onPress={(e) => {
              if (isSecondTap(e)) return;
              analytics.tap('Add a friend', { control: 'chip' });
              onPick(friend, note);
            }}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={note ? `Add ${friend.name}, ${note}` : `Add ${friend.name}`}
            style={({ pressed }) => [s.chip, pressed && { opacity: 0.8 }]}
          >
            <Avatar name={friend.name} size={32} />
            <View style={s.words}>
              <Text style={s.name} numberOfLines={1}>
                {friend.name}
              </Text>
              {note && (
                <Text style={s.note} numberOfLines={1}>
                  {note}
                </Text>
              )}
            </View>
            <Glyph name="plus" ink={color.accent} size={14} weight={2.6} />
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    // Taller only when a large text size needs it, and a long name is cut short at the edge.
    minHeight: 44,
    maxWidth: '100%',
    paddingVertical: 5,
    paddingLeft: 6,
    paddingRight: space.md + 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
  },
  words: { flexShrink: 1, minWidth: 0 },
  name: { fontSize: 14, fontWeight: '600', color: color.ink },
  note: { ...type.caption, color: color.inkMuted },
}));

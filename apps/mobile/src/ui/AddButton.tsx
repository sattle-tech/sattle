/**
 * The button that floats over the Friends list, on Android and in a browser:
 * a spend with one of them, or with somebody new. An iPhone has a + in the
 * header instead (FriendsScreen).
 *
 * The navigator draws it, on top of whatever banner is at the bottom, so
 * neither covers the other.
 */

import React from 'react';
import { Platform, Pressable, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { friendsOf, keepsFriends } from '../data/friends';
import { useViewPart } from '../data/useAppData';
import { canAddFromList } from './FriendsScreen';
import { Glyph } from './primitives';
import { makeStyles, space, useColors } from './theme';

export function AddButton({
  target,
  onPress,
}: {
  /** Set to the button, for a tip to point at. */
  target?: React.Ref<React.ComponentRef<typeof View>>;
  onPress: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  const shown = useViewPart((v) => v !== null && keepsFriends(v) && canAddFromList(friendsOf(v)));
  if (!shown) return null;
  return (
    <View ref={target} collapsable={false} style={s.button}>
      <Pressable
        onPress={() => {
          analytics.tap('Add expense', { control: 'floating' });
          onPress();
        }}
        accessibilityRole="button"
        accessibilityLabel="Add expense"
        android_ripple={{ color: 'rgba(255,255,255,0.24)' }}
        style={({ pressed }) => [s.press, pressed && Platform.OS !== 'android' && { opacity: 0.8 }]}
      >
        <Glyph name="plus" ink={color.onAccent} size={24} weight={2.2} />
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  button: {
    alignSelf: 'flex-end',
    margin: space.lg,
    width: 56,
    height: 56,
    borderRadius: 16,
    backgroundColor: color.accent,
    ...(Platform.OS === 'android'
      ? { elevation: 6 }
      : { boxShadow: '0 4px 8px 3px rgba(11,20,38,0.15), 0 1px 3px rgba(11,20,38,0.30)' }),
  },
  // The ripple is kept inside the corners by this one, since the shadow is drawn outside the other's.
  press: { flex: 1, borderRadius: 16, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
}));

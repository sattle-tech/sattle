/**
 * A friend on the Friends tab: their initials on the strong shade of their
 * colour, round where a group's tile is square (GroupTile). On their own
 * page's cover, which is that colour, it's the other way about, as a group's is.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { faceCoverFor, initialsOf, shadow } from './theme';

export function FriendFace({ name, size = 40, onCover }: { name: string; size?: number; onCover?: boolean }) {
  const { bg } = faceCoverFor(name);
  return (
    // Beside the name it's from: a screen reader would only say the name twice.
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[s.face, { width: size, height: size, borderRadius: size / 2, backgroundColor: bg }, onCover && s.onCover]}
    >
      {/* The circle doesn't grow with the phone's text size, so what's in it doesn't either. */}
      <Text allowFontScaling={false} style={[s.letters, { fontSize: Math.round(size * 0.38) }, onCover && { color: bg }]}>
        {initialsOf(name)}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  face: { alignItems: 'center', justifyContent: 'center' },
  onCover: { backgroundColor: '#FFFFFF', ...shadow },
  letters: { fontWeight: '700', color: '#FFFFFF' },
});

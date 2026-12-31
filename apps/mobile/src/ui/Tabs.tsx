/**
 * Tabs inside a screen, for a screen that holds two things people come for at
 * different times: a group's debts and its activity. The bar at the bottom of
 * the app is TabBar.
 *
 *   iPhone    A segmented control: a capsule, with a thumb that slides to the
 *             open tab.
 *   Android   A row of labels across the page with a short bar under the open
 *   and web   one, as Material's tabs have, on a hairline. It wants the page's
 *             whole width, so whoever draws it takes the page's own margin off.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { useReducedMotion } from './Coachmarks';
import { makeStyles, radius, type, useColorMode, useColors } from './theme';

const IOS = Platform.OS === 'ios';
const MOVES = Platform.OS !== 'web';

/** How tall the tabs are. */
export const TABS_HEIGHT = IOS ? 40 : 48;
/** Between the capsule's edge and the thumb. */
const INSET = 3;
/** The bar under the open tab. */
const MARK = 72;

export function Tabs<K extends string>({
  tabs,
  current,
  onSelect,
}: {
  tabs: ReadonlyArray<{ key: K; label: string }>;
  current: K;
  /** Called for the open tab too: tapped again, it goes back to its top. */
  onSelect: (key: K) => void;
}) {
  const color = useColors();
  const mode = useColorMode();
  const s = useStyles();
  const reduce = useReducedMotion();
  const [width, setWidth] = useState(0);
  const at = Math.max(0, tabs.findIndex((t) => t.key === current));
  const slot = width > 0 ? (width - (IOS ? INSET * 2 : 0)) / tabs.length : 0;

  // Where the thumb, or the bar, is. Placed outright the first time, and when nothing should move.
  const x = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  useEffect(() => {
    if (!slot) return;
    const to = at * slot;
    if (!placed.current || !MOVES || reduce) {
      placed.current = true;
      x.setValue(to);
      return;
    }
    const move = IOS
      ? Animated.spring(x, { toValue: to, speed: 20, bounciness: 3, useNativeDriver: true })
      : Animated.timing(x, { toValue: to, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    move.start();
    return () => move.stop();
  }, [at, slot, reduce, x]);

  return (
    <View
      style={IOS ? s.capsule : s.row}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="tablist"
    >
      {slot > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            IOS ? [s.thumb, mode === 'dark' ? s.thumbDark : s.thumbLight] : s.markSlot,
            { width: slot, transform: [{ translateX: x }] },
          ]}
        >
          {!IOS && <View style={s.mark} />}
        </Animated.View>
      )}
      {tabs.map((t, i) => {
        const selected = i === at;
        return (
          <Pressable
            key={t.key}
            onPress={() => {
              analytics.tap(t.label, { control: 'tab' });
              onSelect(t.key);
            }}
            // The capsule is slimmer than a finger.
            hitSlop={IOS ? { top: 4, bottom: 4 } : undefined}
            android_ripple={{ color: color.surfaceSunken }}
            style={s.tab}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            // A browser is told separately: react-native-web doesn't read accessibilityState.
            aria-selected={selected}
          >
            <Text
              style={[s.label, { color: selected ? (IOS ? color.ink : color.accent) : color.inkMuted }]}
              numberOfLines={1}
            >
              {t.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  capsule: { flexDirection: 'row', height: TABS_HEIGHT, padding: INSET, borderRadius: radius.pill, backgroundColor: color.surfaceSunken },
  thumb: { position: 'absolute', top: INSET, bottom: INSET, left: INSET, borderRadius: radius.pill },
  thumbLight: {
    backgroundColor: color.surface,
    shadowColor: '#0B1426',
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  // Lighter than what it slides on, as in the light: a card's own colour is darker than that here.
  thumbDark: { backgroundColor: 'rgba(255,255,255,0.14)' },

  row: {
    flexDirection: 'row',
    height: TABS_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  markSlot: { position: 'absolute', left: 0, bottom: 0, alignItems: 'center' },
  mark: { width: MARK, height: 4, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: color.accent },

  tab: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  label: { ...type.body, fontWeight: '600' },
}));

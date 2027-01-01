/**
 * The menu behind a header's ⋯ (⋮ on Android): a few things to do, each a
 * line of text. It's drawn as each system draws its own.
 *
 *   iPhone    A rounded sheet of glass that opens over the button, its top
 *             right corner on the button's.
 *   Android   A square card that opens under the button, near the edge.
 *   and web
 *
 * It's drawn in the screen, last, and not as a Modal: what it leads to can be
 * a sheet, and an iPhone won't show one while another is closing. So what a
 * Modal does for a browser is done here: the focus goes to the first line and
 * back to the button, and a click beside the app's column closes it too.
 */

import React, { useEffect, useRef } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { useBack } from './backNavigation';
import { useReducedMotion } from './Coachmarks';
import { Glass, IOS } from './glass';
import { HEADER_BUTTON } from './HeaderButton';
import { makeStyles, space, useColorMode, useColors } from './theme';

export interface MenuItem {
  label: string;
  /** What a tap is recorded as, when the label holds a name. */
  track?: string;
  onPress: () => void;
}

export function Menu({
  items,
  top,
  onClose,
}: {
  items: readonly MenuItem[];
  /** Where the button's top edge is on the screen. */
  top: number;
  onClose: () => void;
}) {
  const s = useStyles();
  const color = useColors();
  const dark = useColorMode() === 'dark';
  const reduce = useReducedMotion();
  // The back button closes it before it goes back a screen.
  useBack(onClose, true);
  // So do a browser's Escape and Tab keys. Its arrow keys go from line to line.
  const close = useRef(onClose);
  close.current = onClose;
  const all = useRef<React.ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const here = all.current as unknown as HTMLElement;
    const lines = () => [...here.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const button = document.activeElement as HTMLElement | null;
    lines()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) {
        const of = lines();
        of[(of.indexOf(document.activeElement as HTMLElement) + step + of.length) % of.length]?.focus();
      } else if (e.key === 'Escape' || e.key === 'Tab') close.current();
      else return;
      e.preventDefault();
    };
    // Inside the column, what's under the menu takes the click (below).
    const onDown = (e: PointerEvent) => !here.contains(e.target as Node) && close.current();
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
      button?.focus();
    };
  }, []);

  // It grows out of the button.
  const still = Platform.OS === 'web' || reduce;
  const scale = useRef(new Animated.Value(still ? 1 : 0.6)).current;
  useEffect(() => {
    if (!still) Animated.spring(scale, { toValue: 1, speed: 28, bounciness: IOS ? 5 : 0, useNativeDriver: true }).start();
  }, [scale, still]);

  const pressedOn = dark ? 'rgba(240,243,248,0.10)' : 'rgba(11,20,38,0.10)';
  const rows = items.map((item) => (
    <Pressable
      key={item.label}
      onPress={() => {
        analytics.tap(item.track ?? item.label, { control: 'menu' });
        onClose();
        item.onPress();
      }}
      // VoiceOver has no word for a menu's item, and would leave out that it can be pressed.
      accessibilityRole={IOS ? 'button' : 'menuitem'}
      android_ripple={{ color: pressedOn }}
      style={({ pressed }) => [s.row, pressed && Platform.OS !== 'android' && { backgroundColor: pressedOn }]}
    >
      <Text style={s.label}>{item.label}</Text>
    </Pressable>
  ));

  return (
    <View ref={all} style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close menu" />
      <Animated.View
        style={[s.place, { top: IOS ? top : top + HEADER_BUTTON + space.xs, transform: [{ scale }], transformOrigin: 'top right' }]}
      >
        {IOS ? (
          <Glass style={s.ios} accessibilityRole="menu">
            {/* Clear glass would take on the cover's colour, and some of those are too dark to read ink on. */}
            <View style={[StyleSheet.absoluteFill, { backgroundColor: dark ? 'rgba(22,27,37,0.72)' : 'rgba(255,255,255,0.72)' }]} pointerEvents="none" />
            {rows}
          </Glass>
        ) : (
          // A shadow doesn't show in the dark: there it's a shade lighter than the cards it opens over.
          <View style={[s.docked, dark && { backgroundColor: color.surfaceSunken }]} accessibilityRole="menu">
            {rows}
          </View>
        )}
      </Animated.View>
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  place: { position: 'absolute', right: IOS ? space.lg + 4 : space.sm },
  ios: { width: 250, padding: 10, borderRadius: 34, overflow: 'hidden' },
  docked: {
    minWidth: 112,
    maxWidth: 280,
    paddingVertical: space.sm,
    borderRadius: 4,
    backgroundColor: color.surface,
    overflow: 'hidden',
    ...(Platform.OS === 'android' ? { elevation: 3 } : { boxShadow: '0 2px 6px 2px rgba(11,20,38,0.15), 0 1px 2px rgba(11,20,38,0.30)' }),
  },
  row: IOS
    ? { minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: 22 }
    : { minHeight: 48, justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.sm },
  label: IOS ? { fontSize: 17, color: color.ink } : { fontSize: 14, fontWeight: '500', color: color.ink },
}));

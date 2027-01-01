/**
 * Shared primitives. Every screen is built from these so the app looks like
 * one thing rather than six.
 *
 * Note the three state components at the bottom. Loading, error and empty
 * are not afterthoughts here — the mock client injects latency and failures
 * precisely so these get built, and a judge watching a demo on conference
 * wifi will see all three.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type ViewStyle,
  View,
} from 'react-native';
import { SafeAreaInsetsContext, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { describeRateSource, formatAmount, formatRate, formatSats, isBitcoin, SattleError, type Quote } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useBack, useTapped } from './backNavigation';
import { tapIsForShareSheet } from './share';
import { brandBlue, faceFor, initialsOf, layout, makeStyles, radius, shadow, space, type, useColorMode, useColors } from './theme';

/** The app icon's S, on no background; Logo puts it on its blue tile. */
const LOGO_MARK = require('../../assets/logo-mark.png');

/** The app icon's mark on its blue tile, then the name. The same in both modes but for the name's ink. */
export function Logo({ label = 'Sattle', size = 30 }: { label?: string; size?: number }) {
  const s = useStyles();
  return (
    <View style={s.logo} accessible accessibilityRole="header" accessibilityLabel={label}>
      <View style={[s.logoTile, { width: size, height: size, borderRadius: Math.round(size * 0.26) }]}>
        <Image source={LOGO_MARK} style={{ width: size, height: size }} />
      </View>
      <Text style={[s.logoName, { fontSize: Math.round(size * 0.72) }]}>Sattle</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** What a page scrolls in, and how far down it is. */
export interface Scroller {
  view: React.RefObject<React.ComponentRef<typeof ScrollView> | null>;
  offset: React.RefObject<number>;
}

export function useScroller(): Scroller {
  const view = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  return useMemo(() => ({ view, offset }), []);
}

export function Screen({
  title,
  brand,
  subtitle,
  onBack,
  right,
  footer,
  scroller,
  still = false,
  children,
}: {
  title: string;
  /** Show the logo in place of the title. The title is still what screen readers say. */
  brand?: boolean;
  subtitle?: string;
  onBack?: () => void;
  right?: React.ReactNode;
  /** Stays at the bottom while the rest scrolls, for the one thing the screen is there to do. */
  footer?: React.ReactNode;
  /** For a tip that points at something here, and scrolls to it (Coachmarks.tsx). */
  scroller?: Scroller;
  /** While one is up: a drag in its hole would pull what it points at from under it. */
  still?: boolean;
  children: React.ReactNode;
}) {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  // While someone is typing, the footer steps aside: the screen ends at the keyboard (KeyboardBar),
  // and a bar fixed to its bottom would take up what little room is left to type in.
  const typing = useKeyboardUp();
  // Android's back button and the browser's do what the arrow does.
  useBack(onBack);
  const bar = typing ? null : footer;
  return (
    <View style={s.screen}>
      {/* The app draws under the status bar and the notch, so the header starts below them, as far
          below as its border is under what it holds. A browser has no status bar: there the space
          above matches the space below. */}
      <View style={[s.header, { paddingTop: insets.top + space.md }]}>
        {onBack && (
          <Pressable
            onPress={() => {
              analytics.tap('Back', { control: 'back' });
              onBack();
            }}
            hitSlop={12}
            style={({ pressed }) => [s.back, pressed && { opacity: 0.5 }]}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Text style={s.backText}>‹</Text>
          </Pressable>
        )}
        <View style={{ flex: 1 }}>
          {brand ? (
            <Logo label={title} />
          ) : (
            <Text style={s.headerTitle} numberOfLines={1}>
              {title}
            </Text>
          )}
          {subtitle && <Text style={s.headerSubtitle}>{subtitle}</Text>}
        </View>
        {right}
      </View>
      <ScrollView
        ref={scroller?.view}
        onScroll={
          scroller &&
          ((e) => {
            scroller.offset.current = e.nativeEvent.contentOffset.y;
          })
        }
        scrollEventThrottle={16}
        scrollEnabled={!still}
        // With a footer, that is what keeps clear of the home indicator.
        contentContainerStyle={[s.scrollBody, { paddingBottom: bar ? space.xl : space.xxl + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      {bar && <View style={[s.footer, { paddingBottom: space.md + insets.bottom }]}>{bar}</View>}
      <KeyboardBar />
    </View>
  );
}

/**
 * The room the keyboard takes, kept at the bottom of a screen's column, or a sheet's, so what's
 * above ends where the keyboard begins and nothing is left under it. Goes last. Nothing while the
 * keyboard is down, or in a browser.
 *
 * On an iPhone it's also a strip along the top of the keyboard with one button, which puts the
 * keyboard away: an iPhone's keyboard has no key for that. Android's has one, beside the
 * navigation buttons, and the back button does it too.
 */
export function KeyboardBar() {
  const color = useColors();
  const s = useStyles();
  const keyboard = useKeyboardCover();
  if (!keyboard) return null;
  if (Platform.OS !== 'ios') return <View style={{ height: keyboard }} />;
  return (
    <View style={[s.keyboardBar, { marginBottom: keyboard }]}>
      <Glyph name="keyboardDown" label="Close keyboard" onPress={() => Keyboard.dismiss()} ink={color.inkMuted} weight={1.8} />
    </View>
  );
}

/** Whether the on-screen keyboard is up. Always false in a browser, which doesn't say. */
export function useKeyboardUp() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    // iOS says before the keyboard moves, so the bar is gone by the time it arrives. Android only says after.
    const ios = Platform.OS === 'ios';
    const shown = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setUp(true));
    const hidden = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setUp(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return up;
}

/**
 * How far up the screen the on-screen keyboard reaches, 0 while it's down. It comes up over the
 * app and nothing moves out of its way unless told to: on an iPhone always, and on Android too,
 * where the app draws edge to edge, under the system bars, and so the window isn't shrunk to make
 * room. Always 0 in a browser, which doesn't say.
 */
export function useKeyboardCover() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    // iOS says before the keyboard moves, so what's above is in place by the time it arrives. Android only says after.
    const ios = Platform.OS === 'ios';
    const shown = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setHeight(e.endCoordinates.height));
    const hidden = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  // Android leaves the navigation bar out of the keyboard's height, though the keyboard sits on it. The
  // bar's height is read from the window, not from useSafeAreaInsets: under the tab bar that says the
  // tab bar's (AboveBottomBar).
  return height && Platform.OS === 'android' ? height + (initialWindowMetrics?.insets.bottom ?? 0) : height;
}

/**
 * For a page of fields: keeps the one being typed in above the keyboard, with a little of what's
 * under it. Give the ScrollView `view`, and `onScroll`, and `keep` as its onLayout, since the
 * keyboard coming up leaves it less room, and as each field's onFocus. A browser does it itself.
 */
export function useFieldInView() {
  const view = useRef<React.ComponentRef<typeof ScrollView>>(null);
  /** How far down the page is scrolled. */
  const scrolled = useRef(0);
  const keep = React.useCallback(() => {
    const field = Platform.OS === 'web' ? null : TextInput.State.currentlyFocusedInput();
    const page = view.current;
    if (!field || !page) return;
    field.measureInWindow((_x, y, _width, height) =>
      page.measureInWindow((_left, top, _across, tall) => {
        const under = y + height + space.xxl + space.lg - (top + tall);
        if (under > 0) page.scrollTo({ y: scrolled.current + under, animated: true });
      })
    );
  }, []);
  const onScroll = React.useCallback((e: { nativeEvent: { contentOffset: { y: number } } }) => {
    scrolled.current = e.nativeEvent.contentOffset.y;
  }, []);
  return { view, scrolled, keep, onScroll };
}

/**
 * For a field with selectTextOnFocus. A browser puts the caret where the field was clicked as the
 * click ends, which is after it was selected: that click's end is let go, so the selection stays.
 */
export function keepSelectedOnWeb(e: { target: unknown }) {
  if (Platform.OS !== 'web') return;
  const field = e.target as HTMLInputElement;
  field.select();
  field.addEventListener('mouseup', (up) => up.preventDefault(), { once: true });
}

/**
 * For whatever a bar floats over at the bottom, like the tab bar: `bottom` is how much of
 * the screen the bar covers, which the screens inside keep clear in place of the home
 * indicator. Without it, the insets pass through as they are.
 */
export function AboveBottomBar({ bottom, children }: { bottom?: number; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const value = useMemo(() => (bottom === undefined ? insets : { ...insets, bottom }), [insets, bottom]);
  return <SafeAreaInsetsContext.Provider value={value}>{children}</SafeAreaInsetsContext.Provider>;
}

export function Card({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: ViewStyle;
}) {
  const s = useStyles();
  return <View style={[s.card, style]}>{children}</View>;
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  const s = useStyles();
  return <Text style={s.sectionLabel}>{children}</Text>;
}

export function Divider() {
  const s = useStyles();
  return <View style={s.divider} />;
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

export function Button({
  label,
  track,
  hint,
  onPress,
  href,
  variant = 'secondary',
  disabled,
  busy,
  danger,
  expanded,
}: {
  label: string;
  /**
   * What a tap on it is recorded as (see analytics), when the label holds
   * someone's name or a group's. Without it, the label is: the same button
   * should count as one, and names don't belong in the usage record.
   */
  track?: string;
  hint?: string;
  onPress?: () => void;
  /**
   * In a browser, makes the button a real link there, so the browser does the going and
   * `onPress` isn't needed. That is what gives a phone the chance to hand the address to an
   * app that claims it. Ignored in the installed app.
   *
   * Give one or the other, not both. With both, a browser runs `onPress` and then leaves for
   * the link anyway, cutting off whatever `onPress` started, and the installed app runs only
   * `onPress`.
   */
  href?: string;
  variant?: 'primary' | 'secondary' | 'quiet';
  disabled?: boolean;
  busy?: boolean;
  /** For something that can't be undone. */
  danger?: boolean;
  /** For a button that shows more under it: whether that is showing now. */
  expanded?: boolean;
}) {
  const color = useColors();
  const s = useStyles();
  const isPrimary = variant === 'primary';
  // react-native-web draws anything with an href as <a>. React Native's own types don't have the prop.
  const link = href && Platform.OS === 'web' ? ({ href, accessibilityRole: 'link' } as object) : null;
  const off = !!(disabled || busy);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        // While it spins there's no label to read, so say it here.
        accessibilityLabel={label}
        {...link}
        accessibilityState={{ disabled: off, busy: !!busy, ...(expanded === undefined ? {} : { expanded }) }}
        // A browser is told separately: react-native-web doesn't read accessibilityState.
        aria-expanded={expanded}
        aria-busy={!!busy}
        onPress={() => {
          analytics.tap(track ?? label, { control: 'button', ...(href ? { link: true } : {}) });
          onPress?.();
        }}
        disabled={disabled || busy}
        style={({ pressed }) => [
          s.btn,
          isPrimary && s.btnPrimary,
          variant === 'quiet' && s.btnQuiet,
          danger && variant === 'secondary' && { borderColor: color.danger },
          pressed && { opacity: 0.85 },
          (disabled || busy) && { opacity: 0.4 },
        ]}
      >
        {busy ? (
          <ActivityIndicator color={isPrimary ? color.onAccent : danger ? color.danger : color.ink} />
        ) : (
          <Text style={[s.btnLabel, isPrimary && s.btnLabelPrimary, danger && !isPrimary && { color: color.danger }]}>
            {label}
          </Text>
        )}
      </Pressable>
      {hint && <Text style={s.btnHint}>{hint}</Text>}
    </View>
  );
}

/** Stroked paths on a 24 by 24 grid. */
const ICONS = {
  // Two sheets, one over the other.
  copy: 'M11 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
};

/** An action drawn instead of written, where there is no room for a word. `label` is what a screen reader says in its place. */
export function IconButton({
  icon,
  label,
  onPress,
  busy,
}: {
  icon: keyof typeof ICONS;
  label: string;
  onPress?: () => void;
  busy?: boolean;
}) {
  const color = useColors();
  const s = useStyles();
  return (
    <Pressable
      onPress={() => {
        analytics.tap(label, { control: 'icon' });
        onPress?.();
      }}
      disabled={busy}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [s.iconBtn, pressed && { backgroundColor: color.surfaceSunken }]}
    >
      {busy ? (
        <ActivityIndicator color={color.ink} />
      ) : (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Path d={ICONS[icon]} stroke={color.ink} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      )}
    </Pressable>
  );
}

/**
 * A small card in the middle of the screen, over whatever is showing, with one
 * thing to read and act on. Tapping outside it, or the back button, is
 * `onClose`. Buttons go in as children, under the text.
 */
export function Dialog({
  visible,
  title,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const s = useStyles();
  // The back button closes it before it goes back a screen.
  useBack(visible ? onClose : undefined, true);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={s.dialogBackdrop}
        onPress={() => {
          analytics.tap('Dismiss', { control: 'backdrop' });
          onClose();
        }}
        accessibilityRole="button"
        accessibilityLabel="Close"
      />
      <View style={s.dialogCenter} pointerEvents="box-none">
        <View style={s.dialogCard}>
          <Text style={s.dialogTitle}>{title}</Text>
          {children}
        </View>
      </View>
    </Modal>
  );
}

/**
 * Dialog's card, drawn in the page and not as a Modal, over all of the view it's put last in. For
 * what comes up beside the app's sheets and dialogs, or just before the phone's own camera: an
 * iPhone doesn't put one up while another is up, or on its way down.
 *
 * What it says scrolls when it's more than the screen holds, with `buttons` always in reach under
 * it. `onClose` is for a tap outside it and a browser's Escape key, and without one they do
 * nothing. The back button is `onBack`, or the same as those, and never reaches what's underneath.
 */
export function Popup({
  top,
  title,
  buttons,
  onClose,
  onBack = onClose,
  children,
}: {
  /** From edge to edge over the title: a picture. */
  top?: React.ReactNode;
  title?: string;
  buttons?: React.ReactNode;
  onClose?: () => void;
  onBack?: () => void;
  children?: React.ReactNode;
}) {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  // One that went up by itself waits for a tap before it takes a browser's back button: see useTapped.
  const tapped = useTapped();
  useBack(tapped ? () => onBack?.() : undefined, true);
  const close = useRef(onClose);
  close.current = onClose;
  // Whatever was being typed underneath is put away.
  useEffect(() => Keyboard.dismiss(), []);
  // Listening by the time the card is on the screen, for a key pressed as soon as it's seen.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <View style={s.popup} collapsable={false} accessibilityViewIsModal>
      <Pressable
        style={s.dialogBackdrop}
        onPress={onClose}
        disabled={!onClose}
        accessibilityRole={onClose ? 'button' : undefined}
        accessibilityLabel={onClose ? 'Close' : undefined}
      />
      <View
        style={[s.popupCenter, { paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xl }]}
        pointerEvents="box-none"
      >
        <View style={s.popupCard} accessibilityRole="alert">
          {/* As tall as what it says, up to the screen: past that the words scroll, and the buttons stay put. */}
          <ScrollView style={s.popupScroll} bounces={false}>
            {top}
            <View style={[s.popupWords, !buttons && { paddingBottom: space.xl }]}>
              {title && <Text style={s.dialogTitle}>{title}</Text>}
              {children}
            </View>
          </ScrollView>
          {buttons && <View style={s.popupButtons}>{buttons}</View>}
        </View>
      </View>
    </View>
  );
}

/**
 * Slides up over whatever screen is showing. Tapping outside it closes it, and so does the back button.
 */
export function Sheet({
  visible,
  onClose,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  // The keyboard comes up over the sheet, so the sheet rides up on it (KeyboardBar): what's being typed stays in view.
  const keyboard = useKeyboardCover();
  // The back button closes it before it goes back a screen. One that opened by itself, with no tap, waits for one: see useTapped.
  const tapped = useTapped();
  useBack(visible && tapped ? onClose : undefined, true);
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable
        style={s.dialogBackdrop}
        onPress={() => {
          if (tapIsForShareSheet()) return;
          analytics.tap('Dismiss', { control: 'backdrop' });
          onClose();
        }}
        accessibilityRole="button"
        accessibilityLabel="Close"
      />
      {/* A Modal covers the whole window, past the app's column; the sheet stays as wide as the column, centred under it. */}
      <View style={s.sheetFrame} pointerEvents="box-none" onStartShouldSetResponderCapture={tapIsForShareSheet}>
        {/* The sheet runs to the bottom edge; what's in it stops above the home indicator, or the keyboard. */}
        <View style={[s.sheet, { paddingBottom: keyboard ? 0 : insets.bottom }]}>
          {children}
          <KeyboardBar />
        </View>
      </View>
    </Modal>
  );
}

/**
 * What most sheets hold: the grab handle, a title with a line under it, an ×
 * when there is `onClose`, and the rest scrolling under them when it runs
 * past the screen.
 */
export function SheetBody({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose?: () => void;
  children: React.ReactNode;
}) {
  const s = useStyles();
  return (
    <>
      <View style={s.sheetHandle} />
      <ScrollView
        style={{ flexShrink: 1 }}
        contentContainerStyle={s.sheetBody}
        keyboardShouldPersistTaps="handled"
      >
        <View style={s.sheetHead}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={s.sheetTitle} accessibilityRole="header">
              {title}
            </Text>
            {subtitle && <Text style={s.sheetSubtitle}>{subtitle}</Text>}
          </View>
          {onClose && <Glyph name="close" label="Close" onPress={onClose} />}
        </View>
        {children}
      </ScrollView>
    </>
  );
}

const ANDROID = Platform.OS === 'android';

/** Stroked paths on a 24 by 24 grid, for Glyph. Back and more are drawn as each system draws its own. */
const GLYPHS = {
  back: ANDROID ? 'M20 12H4M11 5l-7 7 7 7' : 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M18 6L6 18',
  addPerson: 'M9 4.5a3.5 3.5 0 1 1 0 7a3.5 3.5 0 1 1 0-7M3 20c1-3.5 3.3-5 6-5s5 1.5 6 5M18 8v6M15 11h6',
  more: ANDROID ? 'M12 5.5v.01M12 12v.01M12 18.5v.01' : 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  chat: 'M12 4a8 8 0 0 0-6.9 12L4 20l4.1-1.1A8 8 0 1 0 12 4z',
  text: 'M4 5h16v11H9l-5 4z',
  mail: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3.5 7.5L12 13l8.5-5.5',
  copy: 'M9 9h11v11H9zM5 15V4h11',
  share: 'M12 15V3M7 8l5-5 5 5M5 13v7h14v-7',
  chevronDown: 'M6 9l6 6 6-6',
  chevronRight: 'M9 5l7 7-7 7',
  info: 'M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18M12 11v6M12 7.5v.5',
  chevronUp: 'M6 15l6-6 6 6',
  minus: 'M5 12h14',
  camera:
    'M4 8h3l1.5-2.5h7L17 8h3a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 8zM12 10a3.3 3.3 0 1 1 0 6.6a3.3 3.3 0 1 1 0-6.6',
  photo:
    'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8.5 8a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3M21 15.5l-5-5L6.5 20',
  file: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6',
  stats: 'M5 20v-7M12 20V4M19 20v-11',
  calendar: 'M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 10h16M8 3v4M16 3v4',
  receipt: 'M6 3.5h12v17l-3-2-3 2-3-2-3 2zM9.5 8.5h5M9.5 12.5h5',
  heart: 'M12 20.5C7 16.5 3 13 3 8.8A4.8 4.8 0 0 1 12 6.6A4.8 4.8 0 0 1 21 8.8C21 13 17 16.5 12 20.5z',
  torch: 'M13 2.5L5 13.5h6l-1 8 8-11h-6z',
  // A keyboard, and an arrow down under it.
  keyboardDown:
    'M5 3h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 7.5h.01M10.3 7.5h.01M13.7 7.5h.01M17 7.5h.01M8 11.5h8M9 18.5l3 3 3-3',
} as const;

export type GlyphName = keyof typeof GLYPHS;

/**
 * A drawn icon. With `onPress` it is a round 44-point button and `label` is
 * what a screen reader says for it; without, it is only a picture. `on` is
 * the button's fill, for one drawn over a colour.
 */
export function Glyph({
  name,
  label,
  track,
  onPress,
  ink,
  on,
  size = 22,
  weight = 2,
  disabled,
  children,
}: {
  name: GlyphName;
  label?: string;
  /** As on Button: what a tap is recorded as when the label holds a name. */
  track?: string;
  onPress?: () => void;
  ink?: string;
  on?: string;
  size?: number;
  weight?: number;
  disabled?: boolean;
  /** Drawn over the button's corner: a count. */
  children?: React.ReactNode;
}) {
  const color = useColors();
  const s = useStyles();
  // The dots are drawn as round caps on zero-length lines, so they want a heavy stroke.
  const icon = (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d={GLYPHS[name]}
        stroke={ink ?? color.ink}
        strokeWidth={name === 'more' ? 3.6 : weight}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
  if (!onPress) return icon;
  return (
    <Pressable
      onPress={() => {
        analytics.tap(track ?? label ?? name, { control: 'icon' });
        onPress();
      }}
      // Android asks for 48 to tap; the circle, where there is one, stays 44.
      hitSlop={ANDROID ? 2 : undefined}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        s.glyphBtn,
        on ? { backgroundColor: on } : null,
        pressed && { opacity: 0.75 },
        disabled && { opacity: 0.4 },
      ]}
    >
      {icon}
      {children}
    </Pressable>
  );
}

/**
 * A round button for a row or a pair: Pay, Remind, Let in. `grow` shares the
 * width with the one beside it.
 */
export function Pill({
  label,
  onPress,
  variant = 'outline',
  busy,
  disabled,
  grow,
  track,
  accessibilityLabel,
  maxFontSizeMultiplier,
}: {
  label: string;
  onPress?: () => void;
  variant?: 'primary' | 'outline' | 'soft';
  busy?: boolean;
  disabled?: boolean;
  grow?: boolean;
  /** As on Button: what a tap is recorded as when the label holds a name. */
  track?: string;
  accessibilityLabel?: string;
  /** As on Text: how far it follows the phone's text size, for a row of them with nowhere to go. */
  maxFontSizeMultiplier?: number;
}) {
  const color = useColors();
  const s = useStyles();
  const primary = variant === 'primary';
  return (
    <Pressable
      onPress={() => {
        analytics.tap(track ?? label, { control: 'pill' });
        onPress?.();
      }}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        s.pill,
        primary && s.pillPrimary,
        variant === 'soft' && s.pillSoft,
        grow && { flex: 1 },
        pressed && { opacity: 0.85 },
        (disabled || busy) && { opacity: 0.4 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={primary ? color.onAccent : color.ink} />
      ) : (
        <Text style={[s.pillLabel, primary && { color: color.onAccent }]} maxFontSizeMultiplier={maxFontSizeMultiplier}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/** What a toast says. `failed`: something didn't work, so there's no tick beside it. */
interface ToastText {
  line: string;
  failed: boolean;
}

/** A line about what just happened, over the bottom of the screen for a few seconds. */
export function Toast({ text, bottom = 96 }: { text: ToastText | null; bottom?: number }) {
  const s = useStyles();
  if (!text) return null;
  return (
    <View style={[s.toast, { bottom }]} accessibilityRole="alert" accessibilityLiveRegion="polite" pointerEvents="none">
      {!text.failed && <Glyph name="check" ink="#7FD3A8" size={18} weight={2.6} />}
      <Text style={s.toastText}>{text.line}</Text>
    </View>
  );
}

/** `[text, show]`: show(line) puts it up, and it goes again after three seconds. show(line, true) for what didn't work. */
export function useToast(): [ToastText | null, (line: string, failed?: boolean) => void] {
  const [text, setText] = useState<ToastText | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const show = React.useCallback((line: string, failed = false) => {
    if (timer.current) clearTimeout(timer.current);
    setText({ line, failed });
    timer.current = setTimeout(() => setText(null), 3000);
  }, []);
  return [text, show];
}

/**
 * Two taps for anything that can't be undone: the first asks, the second
 * does it. `onConfirm` may throw; the message shows under the button and the
 * button goes back to asking.
 */
export function ConfirmButton({
  label,
  confirmLabel,
  track,
  hint,
  confirmHint,
  onConfirm,
}: {
  label: string;
  /** What the second tap says, e.g. "Yes, delete it". */
  confirmLabel: string;
  /** What the first tap is recorded as, when the labels hold a name; the second is this, confirmed. See Button. */
  track?: string;
  hint?: string;
  /** What the second tap leaves behind, said only once the first has asked. */
  confirmHint?: string;
  onConfirm: () => Promise<void>;
}) {
  const color = useColors();
  const [state, setState] = useState<'idle' | 'confirming' | 'busy'>('idle');
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setState('busy');
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
    }
    setState('idle');
  };

  return (
    <View style={{ gap: space.sm }}>
      {state === 'idle' ? (
        <Button label={label} track={track} hint={hint} danger variant="quiet" onPress={() => setState('confirming')} />
      ) : (
        <>
          <Button
            label={confirmLabel}
            track={track && `${track}, confirmed`}
            hint={confirmHint}
            danger
            busy={state === 'busy'}
            onPress={confirm}
          />
          {state === 'confirming' && <Button label="Cancel" variant="quiet" onPress={() => setState('idle')} />}
        </>
      )}
      {error && <Text style={[type.caption, { color: color.danger }]}>{error}</Text>}
    </View>
  );
}

/**
 * The longer explanation of something, out of the way until it's asked for.
 * For what is worth knowing but isn't needed to use the screen. What it's
 * given is set inside one Text, so give it text.
 */
export function LearnMore({ children }: { children: React.ReactNode }) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: space.xs }}>
      <Pressable
        onPress={() => {
          analytics.tap(open ? 'Show less' : 'Learn more', { control: 'link' });
          setOpen(!open);
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        // A browser is told separately: react-native-web doesn't read accessibilityState.
        aria-expanded={open}
        style={{ alignSelf: 'flex-start' }}
      >
        <Text style={s.learnMore}>{open ? 'Show less' : 'Learn more'}</Text>
      </Pressable>
      {open && <Text style={s.learnMoreBody}>{children}</Text>}
    </View>
  );
}

/** One of a few, side by side: the appearance, which currency a group is kept in, or which part of a group is showing. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  const s = useStyles();
  return (
    <View style={s.segments} accessibilityRole="radiogroup">
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => {
              analytics.tap(o.label, { control: 'segment' });
              onChange(o.value);
            }}
            style={[s.segment, selected && s.segmentSelected]}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            // A browser is told separately: react-native-web doesn't read accessibilityState.
            aria-checked={selected}
          >
            <Text style={[s.segmentLabel, selected && s.segmentLabelSelected]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Someone's initials on their own tint (faceFor), or the accent for the person looking. Dim for someone left out. */
export function Avatar({ name, dim, me, size = 36 }: { name: string; dim?: boolean; me?: boolean; size?: number }) {
  const color = useColors();
  const mode = useColorMode();
  const s = useStyles();
  const initials = initialsOf(name);
  const face = me ? { bg: color.accentWash, ink: color.accent } : faceFor(name, mode);
  return (
    // Initials beside the name they're from: a screen reader would only say the name twice.
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={[
        s.avatar,
        { width: size, height: size, backgroundColor: face.bg },
        dim && { backgroundColor: color.surface, borderWidth: 1, borderStyle: 'dashed', borderColor: color.lineStrong },
      ]}
    >
      <Text
        // The circle doesn't grow with the phone's text size, so what's in it doesn't either.
        allowFontScaling={false}
        style={[s.avatarText, { color: face.ink, fontSize: Math.round(size * 0.36) }, dim && { color: color.inkFaint }]}
      >
        {initials}
      </Text>
    </View>
  );
}

export function Badge({ text, tone = 'neutral' }: { text: string; tone?: 'neutral' | 'accent' }) {
  const color = useColors();
  const s = useStyles();
  return (
    <View style={[s.badge, tone === 'accent' && { backgroundColor: color.accentWash }]}>
      <Text style={[s.badgeText, tone === 'accent' && { color: color.accent }]}>{text}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/**
 * Renders a net position with the sign carried by colour and wording rather
 * than a minus sign, because "-₹1,200" reads as an error and "you owe" does
 * not. Zero renders as settled, never as ₹0.
 */
export function Amount({
  minor,
  currency = 'INR',
  size = 'md',
  net,
}: {
  minor: number;
  currency?: string;
  size?: 'lg' | 'md' | 'sm';
  /** When true, colour and sign indicate direction. */
  net?: boolean;
}) {
  const color = useColors();
  const style = size === 'lg' ? type.amountLg : size === 'sm' ? type.amountSm : type.amountMd;

  if (net && minor === 0) {
    return <Text style={[style, { color: color.settled }]}>settled</Text>;
  }

  const tone = !net
    ? color.ink
    : minor > 0
      ? color.owed
      : color.owe;

  return (
    <Text style={[style, { color: tone }]}>
      {formatAmount(Math.abs(minor), currency)}
    </Text>
  );
}

/** The exact sats an invoice is for. Not approximate: the rate is pinned. */
export function SatLine({ sats }: { sats: number }) {
  const s = useStyles();
  return <Text style={s.satLine}>{formatSats(sats)}</Text>;
}

/**
 * How the fiat amount became sats, laid out like a checkout: the rate, where
 * it came from, and the fee on top. The payer sees this before they pay.
 *
 * A group kept in bitcoin is owed in sats, so no rate was used and there is
 * none to show: only the fee, and that the payment is simulated when it is.
 */
export function QuoteBreakdown({ quote, fee = true }: { quote: Quote; fee?: boolean }) {
  const s = useStyles();
  const source = describeRateSource(quote.rateSource);
  const sats = isBitcoin(quote.currency);
  const demo = quote.rateSource?.kind === 'demo';
  if (sats && !fee && !demo) return null;
  return (
    <View style={s.breakdown}>
      {!sats && <BreakdownRow label="Exchange rate" value={formatRate(quote)} numeric />}
      {!sats && source && <BreakdownRow label="Rate from" value={source} />}
      {sats && demo && <BreakdownRow label="Demo" value="No real money moves" />}
      {fee && <BreakdownRow label="Network fee" value={`≈ ${formatSats(quote.feeSat)}, paid on top`} />}
    </View>
  );
}

export function BreakdownRow({ label, value, numeric }: { label: string; value: string; numeric?: boolean }) {
  const s = useStyles();
  return (
    <View style={s.breakdownRow}>
      <Text style={s.breakdownLabel}>{label}</Text>
      <Text style={[s.breakdownValue, numeric && s.breakdownNumeric]} selectable>
        {value}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

export function Loading({ lines = 3 }: { lines?: number }) {
  const s = useStyles();
  return (
    <View style={{ gap: space.sm }}>
      {Array.from({ length: lines }).map((_, i) => (
        <View key={i} style={[s.skeleton, { opacity: 1 - i * 0.18 }]} />
      ))}
    </View>
  );
}

export function ErrorState({
  message,
  error,
  onRetry,
}: {
  message: string;
  /** What was thrown, when the message came from it: the record gets its code. */
  error?: unknown;
  onRetry?: () => void;
}) {
  const color = useColors();
  // Each message put on screen is noted once, however many times it's drawn, but never in its
  // own words: most come from the server, and name a member or the group. Its code, or just
  // that one showed.
  const code = error instanceof SattleError ? error.code : 'error';
  useEffect(() => analytics.error(code), [code, message]);
  return (
    <Card style={{ backgroundColor: color.dangerWash, borderColor: color.danger }}>
      <Text style={[type.body, { color: color.danger }]}>{message}</Text>
      {onRetry && (
        <View style={{ marginTop: space.md }}>
          <Button label="Try again" onPress={onRetry} />
        </View>
      )}
    </Card>
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: React.ReactNode;
}) {
  const color = useColors();
  const s = useStyles();
  return (
    <View style={s.empty}>
      <Text style={[type.heading, { color: color.ink }]}>{title}</Text>
      {body && <Text style={[type.body, { color: color.inkMuted, textAlign: 'center' }]}>{body}</Text>}
      {action}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  screen: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  back: { paddingRight: space.xs },
  backText: { fontSize: 28, lineHeight: 30, color: color.inkMuted },
  headerTitle: { ...type.title, color: color.ink },
  logo: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  logoTile: { backgroundColor: brandBlue, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  logoName: { fontWeight: '800', letterSpacing: -0.6, color: color.ink },
  headerSubtitle: { ...type.caption, color: color.inkFaint, marginTop: 1 },
  scrollBody: { padding: space.lg, gap: space.lg },
  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
    backgroundColor: color.paper,
  },
  // No fill of its own: it's the screen's colour on a screen and the sheet's in a sheet.
  keyboardBar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },

  card: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: space.lg,
    ...shadow,
  },
  sectionLabel: {
    ...type.caption,
    color: color.inkFaint,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: space.sm,
  },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },

  dialogBackdrop: { ...StyleSheet.absoluteFill, backgroundColor: color.scrim },
  dialogCenter: { flex: 1, justifyContent: 'center', padding: space.xl },
  dialogCard: {
    width: '100%',
    maxWidth: layout.dialogWidth,
    alignSelf: 'center',
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    padding: space.xl,
    gap: space.sm,
    ...shadow,
  },
  dialogTitle: { ...type.title, color: color.ink, marginBottom: space.xs },
  // Over the whole window: in a browser that's past the app's column too, as a Modal's would be.
  popup: { position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  popupCenter: { flex: 1, justifyContent: 'center', paddingHorizontal: space.xl },
  popupCard: {
    width: '100%',
    maxWidth: layout.dialogWidth,
    // Never taller than the screen between its insets.
    maxHeight: '100%',
    alignSelf: 'center',
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    overflow: 'hidden',
    ...shadow,
  },
  // No taller than what's in it, and the first to give way when the card runs out of room.
  popupScroll: { flexGrow: 0, flexShrink: 1 },
  popupWords: { paddingHorizontal: space.xl, paddingTop: space.xl, gap: space.sm },
  popupButtons: { gap: space.xs, paddingHorizontal: space.xl, paddingTop: space.sm + space.md, paddingBottom: space.xl },
  // A flow child, not absolutely placed: native layout ignores auto margins on an absolute box.
  sheetFrame: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    width: '100%',
    maxWidth: layout.maxWidth,
    maxHeight: '94%',
    backgroundColor: color.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    marginTop: space.sm + 2,
    borderRadius: radius.pill,
    backgroundColor: color.line,
  },
  sheetBody: { paddingHorizontal: space.lg + 4, paddingTop: space.md, paddingBottom: space.xl, gap: space.lg },
  sheetHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  sheetTitle: { fontSize: 20, fontWeight: '700', color: color.ink },
  sheetSubtitle: { ...type.body, fontSize: 14, color: color.inkMuted },
  glyphBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pill: {
    minHeight: 44,
    minWidth: 76,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillPrimary: { backgroundColor: color.accent, borderColor: color.accent },
  pillSoft: { backgroundColor: color.surfaceSunken, borderColor: color.surfaceSunken },
  pillLabel: { fontSize: 14, fontWeight: '600', color: color.ink },
  toast: {
    position: 'absolute',
    left: space.lg + 4,
    right: space.lg + 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 2,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    borderRadius: radius.md + 2,
    backgroundColor: '#0B1426',
    ...shadow,
  },
  toastText: { flex: 1, fontSize: 14, lineHeight: 20, color: '#FFFFFF' },
  btn: {
    // Taller only when a large text size needs it.
    minHeight: 48,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.lg,
  },
  btnPrimary: { backgroundColor: color.accent, borderColor: 'transparent' },
  btnQuiet: { backgroundColor: 'transparent', borderColor: 'transparent' },
  // Centred for a name long enough to take a second line.
  btnLabel: { ...type.label, fontSize: 15, color: color.ink, textAlign: 'center' },
  btnLabelPrimary: { color: color.onAccent },
  btnHint: {
    ...type.caption,
    color: color.inkFaint,
    marginTop: space.xs,
    marginLeft: space.xs,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },

  learnMore: { ...type.label, color: color.accent },
  learnMoreBody: { ...type.caption, color: color.inkMuted, lineHeight: 18 },

  avatar: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: color.accentWash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...type.label, fontSize: 12, color: color.accent },

  badge: {
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.sm,
    backgroundColor: color.surfaceSunken,
    alignSelf: 'flex-start',
  },
  badgeText: { ...type.caption, fontSize: 11, color: color.inkMuted },

  segments: {
    flexDirection: 'row',
    gap: space.xs,
    padding: space.xs,
    borderRadius: radius.md,
    backgroundColor: color.surfaceSunken,
  },
  // Taller only when a large text size needs it, as Button is.
  segment: { flex: 1, minHeight: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  segmentSelected: {
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  segmentLabel: { ...type.label, color: color.inkMuted, textAlign: 'center' },
  segmentLabelSelected: { color: color.ink },

  satLine: { ...type.amountSm, color: color.inkMuted },

  breakdown: {
    backgroundColor: color.surfaceSunken,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  breakdownRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: space.md,
    paddingVertical: space.xs,
  },
  breakdownLabel: { ...type.caption, color: color.inkFaint },
  // Grows into the room the label leaves: measured to its own width, Android rounds a pixel off and
  // drops the last word ("A shared link" read "A shared").
  breakdownValue: { ...type.caption, color: color.inkMuted, flexGrow: 1, flexShrink: 1, textAlign: 'right' },
  breakdownNumeric: { ...type.amountSm, fontSize: 12 },

  skeleton: {
    height: 56,
    borderRadius: radius.md,
    backgroundColor: color.surfaceSunken,
  },
  empty: { alignItems: 'center', gap: space.sm, paddingVertical: space.xxl },
}));

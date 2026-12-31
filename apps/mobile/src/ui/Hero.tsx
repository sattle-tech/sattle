/**
 * The hero: the one card on a screen that holds what the screen was opened
 * for, with that number, or name, set far larger than anything else there.
 *
 * It's drawn as layers of glass. The card is a cover's colour, the group's or
 * the brand's (theme.ts), with CoverArt's panes on it, and a pane of its own
 * for what's said on it (`Pane`). Each lets what's under it through and has a
 * fine light edge, which is what makes them read as one over another. Behind
 * the card is a soft light of its own colour (`Ambient`).
 *
 * All of it is flat fills and still gradients. There is no live blur: it
 * smears over scrolling content on Android and in a browser, and costs a cheap
 * phone its frames.
 *
 * What's written on it is `heroInk`, and the same in both modes, as the covers
 * are. Red and green are too dark here, so what's owed has lighter ones. Every
 * one of them holds 4.5:1 on a Pane, on all eight covers and the brand's.
 * Straight on the card, `ink` does wherever a long line may reach. `muted` does
 * too, but for the top line of a group's: rust and teal are too light in that
 * corner, so a label there is `ink`, and steps back by its size.
 */

import React, { useId } from 'react';
import { StyleSheet, useWindowDimensions, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

import { CoverArt } from './CoverArt';
import { brandCover, layout, makeStyles, radius, shadow, space, textSize, type, useColorMode, type Cover } from './theme';

export const heroInk = {
  ink: '#FFFFFF',
  muted: '#FFFFFFE6',
  owed: '#B5F0CF',
  owe: '#FFD0C7',
} as const;

/** What someone stands to get or give, on a hero: the word says it too, as it does everywhere. */
export const heroNet = (net: number) => (net > 0 ? heroInk.owed : net < 0 ? heroInk.owe : heroInk.ink);

export function Hero({ cover = brandCover, style, children }: { cover?: Cover; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const s = useStyles();
  return (
    <View>
      <Ambient cover={cover} />
      <View style={[s.card, { backgroundColor: cover.bg }, style]}>
        <CoverArt cover={cover} plain />
        {children}
      </View>
    </View>
  );
}

/** A pane of darker glass on a hero or a cover, for what has to be read there. */
export function Pane({ style, children }: { style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const s = useStyles();
  return <View style={[s.pane, style]}>{children}</View>;
}

/**
 * The light a hero gives off: its own colour, strongest behind the card, and
 * gone before it reaches anything else that has an edge. It falls a little
 * below the card, as a shadow would. Drawn once, and laid out with the card.
 */
export function Ambient({ cover = brandCover, strength = 1 }: { cover?: Cover; strength?: number }) {
  // An id is the whole page's in a browser, where two groups' lights would otherwise be one colour.
  const id = `light${useId().replace(/\W/g, '')}`;
  const dark = useColorMode() === 'dark';
  const color = dark ? cover.glow : cover.light;
  const at = (dark ? 0.34 : 0.5) * strength;
  return (
    <View style={styles.ambient} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id={id} cx={50} cy={50} rx={50} ry={50} fx={50} fy={50} gradientUnits="userSpaceOnUse">
            <Stop offset={0} stopColor={color} stopOpacity={at} />
            <Stop offset={0.6} stopColor={color} stopOpacity={at * 0.6} />
            <Stop offset={0.8} stopColor={color} stopOpacity={at * 0.2} />
            <Stop offset={1} stopColor={color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** The widest a character of an amount gets, in ems, over the faces `mono` picks from. */
const EM = 0.62;

/**
 * How large an amount can be set and stay on one line: the hero's size, or for
 * one too long for that, what fits. An amount broken in two reads as two.
 * `inset` is what's beside it, from one edge of the screen to the other.
 */
export function useHeroSize(inset: number): (amount: string) => number {
  const { width, fontScale } = useWindowDimensions();
  const room = Math.min(width, layout.maxWidth) - inset;
  return (amount) => Math.min(textSize.hero, Math.floor(room / ([...amount].length * EM * fontScale)));
}

/**
 * The same for a name, which can take a second line: never smaller than a title, with its lines
 * and letters as far apart as suits the size.
 */
export function useHeroNameSize(inset: number): (name: string) => TextStyle {
  const sizeOf = useHeroSize(inset);
  return (name) => {
    const fontSize = Math.max(textSize.title, sizeOf(name));
    return { fontSize, lineHeight: fontSize + space.sm, letterSpacing: fontSize === textSize.title ? type.title.letterSpacing : type.display.letterSpacing };
  };
}

/** A hero's own padding, and the page's outside it, both sides. */
export const HERO_INSET = 2 * (space.lg + space.xl);

const styles = StyleSheet.create({
  ambient: { position: 'absolute', top: -space.lg, bottom: -space.xxl, left: -space.lg, right: -space.lg },
});

const useStyles = makeStyles(() => ({
  card: {
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: '#FFFFFF33',
    padding: space.xl,
    gap: space.lg,
    overflow: 'hidden',
    ...shadow,
  },
  pane: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: '#FFFFFF33',
    backgroundColor: '#00000042',
    padding: space.lg,
  },
}));

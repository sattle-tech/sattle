/**
 * Design tokens.
 *
 * Direction: money software, not a crypto app. A cool grey ground with white
 * cards, navy ink rather than pure black, and a single blue accent used only
 * where the user is meant to act: the blue of the payment apps people already
 * trust. Amounts are set in fixed-width digits throughout — it makes columns of
 * numbers line up and reads as financial rather than social.
 *
 * Deliberately no orange gradients, no neon, no dark-mode-by-default. The
 * brief is that Bitcoin's UX is bad marketing for Bitcoin; the way to avoid
 * adding to that is to look like something a person already trusts. The
 * orange lives only in the logo.
 *
 * Dark mode follows the system setting unless the person picks light or
 * dark. It keeps the same register: a deep navy ground rather than pure
 * black, and the same blue, lifted so it still reads as the thing to press.
 * White doesn't hold up on that lighter blue, so dark mode writes on it in ink.
 *
 * Text and the edges of controls meet WCAG AA in both modes: 4.5:1 for text,
 * inkFaint included, and 3:1 for lineStrong. Check a new colour before it goes in.
 *
 * Five rules hold every screen together:
 *
 * 1. One hero. What a screen was opened for is the biggest thing on it, and
 *    alone at that size; labels and the rest step back.
 * 2. An 8-point grid. Gaps, insets and heights are on 8, the small ones on 4 (`space`).
 * 3. Four sizes of text (`textSize`). Weight and colour do the rest.
 * 4. The hero is glass: layers that let what's under them through, each with a
 *    fine light edge (Hero.tsx).
 * 5. The hero gives off a soft light of its own colour, the group's or the
 *    brand's, and nothing else on the screen does.
 */

import { useSyncExternalStore } from 'react';
import { Appearance as NativeAppearance, Platform, StyleSheet, type TextStyle, useColorScheme } from 'react-native';

import { readAppearance, writeAppearance } from './appearanceStore';

const light = {
  // Ground
  paper: '#F5F7FA',
  surface: '#FFFFFF',
  surfaceSunken: '#EDF0F4',

  // Ink
  ink: '#0B1426',
  inkMuted: '#4A5263',
  inkFaint: '#626B7F',

  // Lines. `line` divides; `lineStrong` is the edge of something to type in or tap,
  // so it holds 3:1 against the ground.
  line: '#E3E7ED',
  lineStrong: '#838B98',

  // Accent — actions only, never decoration. The wash marks what's chosen, or, with a 2px accent
  // edge, where to start. What a screen is about stands out by being its hero (Hero.tsx).
  accent: '#0B57D0',
  accentPressed: '#0842A0',
  accentWash: '#E8EEFC',
  onAccent: '#FFFFFF',

  // Money
  owed: '#1F7A4D', // they owe you
  owe: '#B4412E', // you owe them
  settled: '#626B7F',

  // States
  danger: '#B4412E',
  dangerWash: '#F9E4E4',

  // Dims the screen behind a sheet
  scrim: '#0B142666',
  // Dims all but the one thing a tip is about, deep enough that the thing stands out
  scrimStrong: '#0B1426BF',
};

export type Palette = typeof light;

const dark: Palette = {
  paper: '#0C1018',
  surface: '#161B25',
  surfaceSunken: '#212837',

  ink: '#F0F3F8',
  inkMuted: '#AAB2C0',
  inkFaint: '#939CAD',

  line: '#2A3241',
  lineStrong: '#687286',

  accent: '#7FA2FF',
  accentPressed: '#A4BEFF',
  accentWash: '#1A2650',
  onAccent: '#0B1426',

  owed: '#4FB985',
  owe: '#E8786A',
  settled: '#939CAD',

  danger: '#E8786A',
  dangerWash: '#3A1F1B',

  scrim: '#000000A6',
  scrimStrong: '#000000C2',
};

/** Follow the system, or always use one mode. */
export type Appearance = 'system' | 'light' | 'dark';

const APPEARANCES: readonly Appearance[] = ['system', 'light', 'dark'];

let appearance: Appearance = 'system';
const listeners = new Set<() => void>();

function apply(next: Appearance) {
  appearance = next;
  // Native-drawn chrome (keyboard, alerts) follows along. The web has no such override.
  if (Platform.OS !== 'web') NativeAppearance.setColorScheme(next === 'system' ? 'unspecified' : next);
  listeners.forEach((l) => l());
}

export function setAppearance(next: Appearance) {
  apply(next);
  void writeAppearance(next);
}

// The saved choice arrives a moment after launch; until then the system's mode shows.
readAppearance()
  .then((saved) => {
    const valid = APPEARANCES.find((a) => a === saved);
    if (valid) apply(valid);
  })
  .catch(() => {});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, () => appearance);
}

export function useColorMode(): 'light' | 'dark' {
  const choice = useAppearance();
  const system = useColorScheme() === 'dark' ? 'dark' : 'light';
  return choice === 'system' ? system : choice;
}

/** The palette for the system's current light or dark setting. */
export function useColors(): Palette {
  return useColorMode() === 'dark' ? dark : light;
}

/**
 * A stylesheet built from the palette, as a hook. Each mode's sheet is
 * built once, the first time it's asked for.
 */
/** What StyleSheet.create takes. */
type Styles = Parameters<typeof StyleSheet.create>[0];

export function makeStyles<T extends Styles>(build: (color: Palette) => T): () => Readonly<T> {
  const sheets = new Map<Palette, Readonly<T>>();
  return function useStyles() {
    const palette = useColors();
    let sheet = sheets.get(palette);
    if (!sheet) {
      sheet = StyleSheet.create(build(palette));
      sheets.set(palette, sheet);
    }
    return sheet;
  };
}

/** On 8, and on 4 for the small ones. Nothing in between: a gap that needs 10 or 14 is a gap that isn't one of these. */
export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

/**
 * How wide the app gets. On a laptop or a tablet the screens stay a phone's
 * column in the middle, instead of buttons and rows running the width of the
 * window with what they belong to at the far side.
 */
export const layout = {
  maxWidth: 720,
  /** A dialog: one thing to read and answer, narrower still. */
  dialogWidth: 480,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  /** The hero, and a sheet's top. */
  xl: 24,
  pill: 999,
} as const;

/**
 * The face for anything numeric. iOS has Menlo. Android's system monospace is
 * thin and gives its comma a full digit's width ("₹8 , 456"), so Android keeps
 * its own sans-serif and asks for fixed-width digits (`tabular` below), which
 * line columns up just the same without shipping a font file. The web does
 * the same in a browser with no monospace of its own worth having: Chrome on
 * Android passes over the Apple and Windows faces to the system font, never
 * reaching that same monospace.
 */
export const mono = Platform.select({
  ios: 'Menlo',
  android: 'sans-serif',
  default: 'ui-monospace, SFMono-Regular, Menlo, Consolas, system-ui, sans-serif',
});

const tabular: TextStyle['fontVariant'] = ['tabular-nums'];

/**
 * The four sizes text comes in. A letter or a sign drawn as a picture (a tile's initial, an
 * emoji) is sized to its tile instead, and the tab bar keeps the sizes of a system's own.
 */
export const textSize = {
  /** The hero: one to a screen. */
  hero: 40,
  /** What a screen, a sheet or a card is called. */
  title: 20,
  body: 16,
  /** Labels, notes and everything else that steps back. */
  small: 13,
} as const;

/** Lines are on the grid too: 48, 28, 24 and 20 tall, with room in them for scripts taller than Latin. */
export const type = {
  display: { fontSize: textSize.hero, fontWeight: '700' as const, letterSpacing: -1, lineHeight: 48 },
  title: { fontSize: textSize.title, fontWeight: '600' as const, letterSpacing: -0.2, lineHeight: 28 },
  heading: { fontSize: textSize.body, fontWeight: '600' as const, lineHeight: 24 },
  body: { fontSize: textSize.body, fontWeight: '400' as const, lineHeight: 24 },
  label: { fontSize: textSize.small, fontWeight: '500' as const, lineHeight: 20 },
  caption: { fontSize: textSize.small, fontWeight: '400' as const, lineHeight: 20 },
  amountLg: { fontSize: textSize.hero, fontWeight: '600' as const, letterSpacing: -1, lineHeight: 48, fontFamily: mono, fontVariant: tabular },
  amountMd: { fontSize: textSize.body, fontWeight: '500' as const, lineHeight: 24, fontFamily: mono, fontVariant: tabular },
  amountSm: { fontSize: textSize.small, fontWeight: '400' as const, lineHeight: 20, fontFamily: mono, fontVariant: tabular },
} as const;

/** Soft, low-contrast elevation. Nothing should float dramatically. */
export const shadow = Platform.select({
  ios: {
    shadowColor: '#0B1426',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 2 },
  },
  android: { elevation: 2 },
  default: { boxShadow: '0 2px 12px rgba(11,20,38,0.06)' },
}) as object;

/** The logo's tile. The same in both modes, like an app icon. */
export const brandBlue = '#0B57D0';

/**
 * A group's cover colour: the band behind its name and the tile that stands
 * for it on Home. White text holds at least 6:1 on every one. `light` and
 * `dark` are the shapes drawn on the band. `glow` is the same colour for a bar
 * on a dark card (barFor), where the band's own would hardly show.
 */
export const covers = [
  { name: 'blue', bg: '#002D9C', light: '#1440B5', dark: '#00237A', glow: '#7FA2FF' },
  { name: 'teal', bg: '#0F6B63', light: '#18847A', dark: '#0A5049', glow: '#45B5A8' },
  { name: 'plum', bg: '#6B2C75', light: '#82408C', dark: '#511F59', glow: '#C58BD1' },
  { name: 'green', bg: '#1F5E3E', light: '#2D7651', dark: '#15462D', glow: '#55B684' },
  { name: 'red', bg: '#9B2335', light: '#B23A4B', dark: '#7A1828', glow: '#EA7C8C' },
  { name: 'indigo', bg: '#3D3480', light: '#5148A0', dark: '#2B2462', glow: '#A096EA' },
  { name: 'rust', bg: '#A3470F', light: '#BC5E22', dark: '#82380A', glow: '#E5935A' },
  { name: 'slate', bg: '#2E3A4F', light: '#3F4D66', dark: '#1F283A', glow: '#94A5C2' },
] as const;

export type Cover = Readonly<Record<'name' | 'bg' | 'light' | 'dark' | 'glow', string>>;

/**
 * The brand's own cover, for a hero that is no one group's: the logo's blue, deeper, so that it
 * isn't taken for something to press.
 */
export const brandCover: Cover = { name: 'brand', bg: '#0A2C73', light: '#1746A8', dark: '#071F54', glow: '#7FA2FF' };

/**
 * The letter that stands for a name on a tile: its first character, taken
 * whole. A name can start with an emoji, which is two code units, and half
 * of one draws as a broken glyph.
 */
export const initialOf = (name: string) => ([...name.trim()][0] ?? '?').toUpperCase();

/**
 * The cover for a group, from its name. Nothing is stored, so everyone in
 * the group sees the same colour, and New group can show it while the name
 * is being typed. Renaming a group can change it.
 */
export function coverFor(name: string): Cover {
  let h = 0;
  for (const ch of name.trim() || 'Group') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return covers[h % covers.length]!;
}

/** The group's colour for the bars in its stats. At least 5:1 on a card and on a bar's track, in both modes. */
export const barFor = (name: string, mode: 'light' | 'dark'): string => coverFor(name)[mode === 'dark' ? 'glow' : 'bg'];

/**
 * The tints behind people's initials: a wash and the ink on it, for each
 * mode. Picked from the name the way a cover is, so a person keeps their
 * colour on every screen and every device. The person looking is always
 * the accent, so "you" stands out from the rest.
 */
const faces = {
  light: [
    ['#DCF1EF', '#0F5B57'],
    ['#F3E6F5', '#6B2C75'],
    ['#E4F1EA', '#1F5E3E'],
    ['#FBEFD9', '#7A4B0E'],
    ['#E8E6F7', '#3D3480'],
    ['#F9E4E4', '#7A2323'],
  ],
  dark: [
    ['#133B38', '#9FE0D9'],
    ['#3A2140', '#E5BDEB'],
    ['#173A28', '#A8DDBF'],
    ['#3D2C10', '#F0CF95'],
    ['#27234A', '#C4BEF2'],
    ['#3F1C1C', '#F2B3B3'],
  ],
} as const;

/**
 * Two of the faces' washes, by what they mean on a card: green behind money
 * someone says they paid, amber behind someone waiting to be let in.
 */
export function wash(kind: 'paid' | 'waiting', mode: 'light' | 'dark'): string {
  return faces[mode][kind === 'paid' ? 2 : 3]![0];
}

export function faceFor(name: string, mode: 'light' | 'dark'): { bg: string; ink: string } {
  let h = 0;
  for (const ch of name.trim() || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [bg, ink] = faces[mode][h % faces[mode].length]!;
  return { bg, ink };
}

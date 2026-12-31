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

  // Accent — actions only, never decoration. The wash, with a 2px accent edge,
  // marks the one thing on a screen that should stand out: the balance, a chosen chip.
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
  sm: 6,
  md: 10,
  lg: 14,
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

export const type = {
  display: { fontSize: 28, fontWeight: '600' as const, letterSpacing: -0.4 },
  title: { fontSize: 19, fontWeight: '600' as const, letterSpacing: -0.2 },
  heading: { fontSize: 16, fontWeight: '600' as const },
  body: { fontSize: 15, fontWeight: '400' as const, lineHeight: 21 },
  label: { fontSize: 13, fontWeight: '500' as const },
  caption: { fontSize: 12, fontWeight: '400' as const },
  amountLg: { fontSize: 30, fontWeight: '500' as const, fontFamily: mono, fontVariant: tabular },
  amountMd: { fontSize: 16, fontWeight: '500' as const, fontFamily: mono, fontVariant: tabular },
  amountSm: { fontSize: 13, fontWeight: '400' as const, fontFamily: mono, fontVariant: tabular },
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

export type Cover = (typeof covers)[number];

/**
 * The letter that stands for a name on a tile: its first character, taken
 * whole. A name can start with an emoji, which is two code units, and half
 * of one draws as a broken glyph.
 */
export const initialOf = (name: string) => ([...name.trim()][0] ?? '?').toUpperCase();

/** The letters that stand for a person: the first of each of their first two names. */
export const initialsOf = (name: string) =>
  name
    .split(' ')
    .slice(0, 2)
    .map((w) => [...w][0]?.toUpperCase() ?? '')
    .join('');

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
  const [bg, ink] = faces[mode][faceAt(name)]!;
  return { bg, ink };
}

function faceAt(name: string): number {
  let h = 0;
  for (const ch of name.trim() || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % faces.light.length;
}

/** The cover nearest each of the faces, in their order. */
const FACE_COVERS = ['teal', 'plum', 'green', 'rust', 'indigo', 'red'] as const;

/**
 * The cover for a friend's page, and the colour of their face on the Friends
 * tab: the strong shade of the tint behind their initials everywhere else.
 */
export const faceCoverFor = (name: string): Cover => covers.find((c) => c.name === FACE_COVERS[faceAt(name)])!;

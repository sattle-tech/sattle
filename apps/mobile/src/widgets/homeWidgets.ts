/**
 * Putting the app's widgets on the home screen. Only a phone has them
 * (homeWidgets.native.ts): in a browser there are none.
 *
 * The app built for the browser tests, and no other, takes a stand-in from the
 * page (packages/e2e-web/src/widgets.ts).
 */

export type HomeWidget = 'add' | 'scan';

/** What the app can do about its widgets. */
export interface Widgets {
  /** Whether the app can put one on the home screen itself, with nothing for them to go and find. */
  canPin: boolean;
  /** Puts the phone's own question up: add this widget? False when it couldn't be. */
  pin(which: HomeWidget): Promise<boolean>;
  /** Whether Scan bill is among the widgets to choose from. */
  offerScan(offered: boolean): void;
}

/** What there is on this device, or null when it has no widgets of the app's. Asked for when there's something to show or do. */
export const homeWidgets = (): Widgets | null =>
  process.env.EXPO_PUBLIC_E2E === 'true' ? ((globalThis as { sattleWidgets?: Widgets }).sattleWidgets ?? null) : null;

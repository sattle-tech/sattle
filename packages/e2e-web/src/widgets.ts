/**
 * The app's home screen widgets, stood in for. A browser has none, so the app
 * built for these tests takes the link a widget opens it on from the page
 * (apps/mobile/src/widgets/opened.ts), and what a phone lets it do about them
 * (homeWidgets.ts).
 */

import type { Page } from '@playwright/test';

const LINKS = { 'Add expense': 'sattle://add-expense', 'Scan bill': 'sattle://scan-bill' } as const;
export type Widget = keyof typeof LINKS;

/** A tap on a widget with the app already running: the phone brings it back, on the widget's link. */
export const tapWidget = (page: Page, widget: Widget) =>
  page.evaluate((link) => void window.dispatchEvent(new CustomEvent('sattle-opened', { detail: link })), LINKS[widget]);

/** A tap on a widget with the app closed: it starts on the widget's link. */
export async function startFromWidget(page: Page, widget: Widget) {
  await page.addInitScript((link) => {
    (window as unknown as { sattleOpenedWith?: string }).sattleOpenedWith = link;
  }, LINKS[widget]);
  await page.goto('/');
}

/** What a phone does when it's asked to put a widget on the home screen: puts its question up, or says no. Without `pins`, apps there can't ask. */
export interface Phone {
  pins?: 'asks' | 'refuses';
}

/** Opens the app as on a phone with widgets. Before the page is loaded. */
export const withWidgets = (page: Page, { pins }: Phone = {}) =>
  page.addInitScript((how) => {
    const seen = { pinned: [] as string[], offered: null as boolean | null };
    Object.assign(window, {
      seenWidgets: seen,
      sattleWidgets: {
        canPin: how !== null,
        pin: async (which: string) => {
          seen.pinned.push(which);
          return how === 'asks';
        },
        offerScan: (offered: boolean) => void (seen.offered = offered),
      },
    });
  }, pins ?? null);

/** Which widgets the phone was asked to add, and whether Scan bill is on its list. */
export const widgetsSeen = (page: Page) => page.evaluate(() => (window as unknown as { seenWidgets: { pinned: string[]; offered: boolean | null } }).seenWidgets);

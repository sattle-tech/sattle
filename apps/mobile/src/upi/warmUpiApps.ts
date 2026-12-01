/**
 * Asking for the phone's UPI apps ahead of the sheet that lists them
 * (knownApps.ts), with their icons: an iPhone's are addresses on Apple's
 * servers, so they're fetched now too, and are drawn the moment the sheet
 * is rather than a beat after it. Android's are already in hand, read from
 * the phone itself.
 *
 * On its own, apart from knownApps.ts, because it needs React Native's
 * Image, which that file's tests don't have.
 */

import { Image } from 'react-native';

import { upiApps } from './knownApps';

/** Asked again only once what the phone said is this old. */
const FRESH_MS = 60_000;

export function warmUpiApps(fresh = FRESH_MS): void {
  void upiApps.warm(fresh).then((known) => {
    for (const app of known?.apps ?? []) {
      if (!app.icon?.startsWith('https://')) continue;
      try {
        // Best effort: an icon that doesn't come is fetched by the sheet, as before.
        void Image.prefetch(app.icon).catch(() => {});
      } catch {
        // No image loader here: the same.
      }
    }
  });
}

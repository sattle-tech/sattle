/**
 * A browser has no scanner, so there's no camera on the form: null. The phone's
 * is scanner.native.ts; scanning.ts says what one does.
 *
 * The app built for the browser tests, and no other, takes a stand-in from the
 * page (packages/e2e-web/src/scanner.ts).
 */

import type { BillScanner } from './scanning';

export const billScanner: BillScanner | null =
  process.env.EXPO_PUBLIC_E2E === 'true' ? ((globalThis as { sattleBillScanner?: BillScanner }).sattleBillScanner ?? null) : null;

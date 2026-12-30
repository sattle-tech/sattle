/**
 * Which of the screens a message's button can open (APP_SCREENS) this device has. The server is told
 * at each open, and sends nothing that would lead anywhere else: a browser scans no bill, an app with no
 * widgets has no page for them, and only an iPhone with Siri has a default group to pick.
 */

import { APP_SCREENS, type AppScreen } from '@sattle/core';

import { billScanner } from '../bill/scanner';
import { siriAvailable } from '../siri/siri';
import { homeWidgets } from '../widgets/homeWidgets';

export function screensHere(): AppScreen[] {
  const missing = new Set<AppScreen>();
  if (!billScanner) missing.add('scanBill');
  if (!homeWidgets()) missing.add('widgets');
  if (!siriAvailable) missing.add('defaultGroup');
  return APP_SCREENS.filter((screen) => !missing.has(screen));
}

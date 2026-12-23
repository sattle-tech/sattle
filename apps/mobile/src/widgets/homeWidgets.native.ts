/**
 * The phone's widgets. An iPhone has no way for an app to put one on the Home
 * Screen, or to leave one out of the ones to choose from, so there the most the
 * app can do is say how. Android has both, through the app's module for them
 * (modules/home-widgets), where the launcher lets apps ask.
 *
 * An iPhone's widgets are a program of their own inside the app, and a release
 * can be made without it (scripts/ios-release.sh). So whether there are any is
 * whether that's there.
 */

import { requireOptionalNativeModule } from 'expo';
import { Directory, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import type { Widgets } from './homeWidgets';

const IPHONE: Widgets = { canPin: false, pin: async () => false, offerScan: () => {} };

export const homeWidgets = (): Widgets | null => {
  if (Platform.OS !== 'ios') return requireOptionalNativeModule<Widgets>('SattleHomeWidgets');
  return new Directory(Paths.bundle, 'PlugIns', 'SattleWidgets.appex').exists ? IPHONE : null;
};

/**
 * What a screen draws over everything else in the app, its tab bar too: the
 * tips that point at something on it (Coachmarks.tsx). The bar floats over the
 * screens, so a tip drawn in one would be under the bar, which would stay lit,
 * and take taps, while all the rest is dimmed.
 *
 * TopLayer goes around the screens and the bar, and OnTop, in a screen, around
 * what goes over them. While something is up, what's under it is out of a
 * screen reader's reach on Android, which has no modal views.
 *
 * It waits, not drawn, while something else is asking for an answer: one of
 * the admin site's popups, or what the app says through `held`.
 */

import React, { createContext, useContext, useLayoutEffect, useState } from 'react';
import { Platform, View } from 'react-native';

import { useMessageUp } from '../messages/MessageHost';

const Layer = createContext<((over: React.ReactNode) => void) | null>(null);

export function TopLayer({ held = false, children }: { held?: boolean; children: React.ReactNode }) {
  const [over, setOver] = useState<React.ReactNode>(null);
  const messageUp = useMessageUp();
  const up = held || messageUp ? null : over;
  return (
    <Layer.Provider value={setOver}>
      <View
        style={{ flex: 1 }}
        pointerEvents="box-none"
        importantForAccessibility={up && Platform.OS === 'android' ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {up}
    </Layer.Provider>
  );
}

/** Drawn over the screens and the bar for as long as this is there, or right where it is with no TopLayer around it. */
export function OnTop({ children }: { children: React.ReactNode }) {
  const put = useContext(Layer);
  // As it is at each draw of the screen it's in. Only the layer draws again for it, not the screen.
  useLayoutEffect(() => put?.(children));
  useLayoutEffect(() => () => put?.(null), [put]);
  return put ? null : <>{children}</>;
}

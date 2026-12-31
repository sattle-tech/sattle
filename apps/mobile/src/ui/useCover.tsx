/**
 * For a page with a coloured cover at its top, a group's or a friend's: the
 * status bar's icons are white while the cover is under them, like everything
 * else on it, and the theme's own once it has scrolled away. The app's
 * StatusBar (App.tsx) is the theme's, and comes back when the page goes.
 *
 * The page draws `statusBar`, and gives the cover `onLayout` and its
 * ScrollView `onScroll`; `height` is the cover's. The status bar keeps its own state, so scrolling
 * draws only that.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useColorMode } from './theme';

type Tell = React.MutableRefObject<((over: boolean) => void) | null>;

export function useCover() {
  const insets = useSafeAreaInsets();
  const height = useRef(0);
  const tell: Tell = useRef(null);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    height.current = e.nativeEvent.layout.height;
  }, []);
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) =>
      tell.current?.(e.nativeEvent.contentOffset.y + insets.top / 2 < height.current),
    [insets.top]
  );
  return { height, onLayout, onScroll, statusBar: <CoverStatusBar tell={tell} /> };
}

function CoverStatusBar({ tell }: { tell: Tell }) {
  const dark = useColorMode() === 'dark';
  const [over, setOver] = useState(true);
  useEffect(() => {
    tell.current = setOver;
    return () => {
      tell.current = null;
    };
  }, [tell]);
  return <StatusBar style={over || dark ? 'light' : 'dark'} />;
}

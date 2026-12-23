/**
 * What floats over a screen on an iPhone: Apple's Liquid Glass from iOS 26 on,
 * and before that a plain card with a hairline round it. The tab bar has a
 * look of its own (TabBar.tsx) and asks here only what the phone can do.
 */

import React from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';

import { makeStyles, shadow } from './theme';

export const IOS = Platform.OS === 'ios';
/** Whether this iPhone has Liquid Glass. It doesn't change while the app runs. */
export const GLASS = IOS && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

/** `style` gives it its size and corners. Don't fade it in: glass drawn at no opacity stays clear. */
export function Glass({ style, children, ...rest }: ViewProps & { style?: StyleProp<ViewStyle> }) {
  const s = useStyles();
  return GLASS ? (
    <GlassView glassEffectStyle="regular" isInteractive style={style} {...rest}>
      {children}
    </GlassView>
  ) : (
    <View style={[s.plain, style]} {...rest}>
      {children}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  plain: { backgroundColor: color.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line, ...shadow },
}));

/** What the camera sees: the phone's own, through the app's module for it (modules/bill-scanner). */

import React from 'react';
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from 'react-native';
import { requireNativeView } from 'expo';

import type { CameraHandle, CameraViewProps } from './CameraView';

type On<T> = (event: NativeSyntheticEvent<T>) => void;

const NativeCamera = requireNativeView<{
  ref?: React.Ref<CameraHandle>;
  style?: StyleProp<ViewStyle>;
  torch: boolean;
  onReady: On<{ torch: boolean }>;
  onCode: On<{ text: string }>;
  onStop: On<{ code: string }>;
  onShutter: On<object>;
}>('SattleBillScanner');

export const CameraView = ({ onReady, onCode, onStop, onShutter, ...rest }: CameraViewProps) => (
  <NativeCamera
    {...rest}
    onReady={({ nativeEvent }) => onReady(nativeEvent.torch)}
    onCode={({ nativeEvent }) => onCode(nativeEvent.text)}
    onStop={({ nativeEvent }) => onStop(nativeEvent)}
    onShutter={() => onShutter()}
  />
);

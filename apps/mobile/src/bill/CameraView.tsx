/**
 * What the camera sees, on the camera's screen (ScanCamera.tsx). The phone's is
 * CameraView.native.tsx. A browser has none, and never gets here: it has no
 * scanner (scanner.ts). This is the stand-in for the browser tests, which the
 * page they run in tells what to do.
 */

import React, { useEffect, useImperativeHandle } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

export interface CameraHandle {
  /** Takes the picture that's in view, for the scanner to read. What's in view stays as it was then. */
  take: () => Promise<void>;
}

export interface CameraViewProps {
  ref?: React.Ref<CameraHandle>;
  style?: StyleProp<ViewStyle>;
  torch: boolean;
  /** There's something to see. `torch` is whether the phone has one. */
  onReady: (torch: boolean) => void;
  /** A QR code came into view, and this is what it says. */
  onCode: (text: string) => void;
  /** It can't be used, and `code` says why, as an error's would (scanning.ts). */
  onStop: (why: { code: string }) => void;
  /** A button on the phone itself that takes a picture in its own camera app. */
  onShutter: () => void;
}

/** What the page a test runs in has for a camera (packages/e2e-web/src/scanner.ts). */
interface StandIn {
  look: (on: Pick<CameraViewProps, 'onReady' | 'onCode' | 'onStop'>) => void;
  take: () => Promise<void>;
}

export function CameraView({ ref, style, onReady, onCode, onStop }: CameraViewProps) {
  const camera = (globalThis as { sattleCamera?: StandIn }).sattleCamera;
  useImperativeHandle(ref, () => ({ take: () => camera!.take() }));
  useEffect(() => {
    camera?.look({ onReady, onCode, onStop });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <View style={style} />;
}

/**
 * The camera's screen: what it sees, one button to take it, and beside that the
 * two ways round it, a photo that's on the phone already and a file. It's black
 * in both modes, as every camera is.
 *
 * It's the app's own, because the phones' document scanners can't have a button
 * put on them, and make a review page of every picture. Here one tap takes it,
 * and it's read. There's no frame to fit a bill in: bills are any length, and
 * what's in view is what's read.
 *
 * A group's QR code needs no tap. Where only that is wanted (Join a group),
 * there's no button for one.
 *
 * Photos and files need no permission. So when the camera is off, or there's
 * none, they're still here under the words that say so.
 */

import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { analytics } from '../analytics/analytics';
import { useBack } from '../ui/backNavigation';
import { Glyph, type GlyphName } from '../ui/primitives';
import { layout, space, type } from '../ui/theme';
import { CameraView, type CameraHandle } from './CameraView';
import { billScanner } from './scanner';
import { noCameraOf, noCameraWords, type NoCamera } from './scanning';

export function ScanCamera({
  bills,
  invites,
  live,
  typed,
  onTake,
  onPhotos,
  onFiles,
  onCode,
  onClose,
}: {
  /** What's looked for: a bill, a group's invite, or either. */
  bills: boolean;
  invites: boolean;
  /** Off while a picture is being read, and something over this says so. */
  live: boolean;
  /** Whether there's something typed that starting the app again would lose. */
  typed: boolean;
  onTake: (take: () => Promise<void>) => void;
  onPhotos: () => void;
  onFiles: () => void;
  onCode: (text: string) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  /** What a wide screen has on each side of the app's column. It's black here as well. */
  const beside = Math.max(0, (useWindowDimensions().width - layout.maxWidth) / 2);
  const camera = useRef<CameraHandle>(null);
  const [allowed, setAllowed] = useState(false);
  const [why, setWhy] = useState<NoCamera | null>(null);
  /** Null until there's something to see. */
  const [ready, setReady] = useState<{ torch: boolean } | null>(null);
  const [torch, setTorch] = useState(false);
  /** From the tap until the picture's taken, which the torch stays on for. */
  const [taking, setTaking] = useState(false);
  useBack(live ? onClose : undefined, true);

  const here = useRef(true);
  const stop = (error: unknown) => {
    if (!here.current) return;
    setAllowed(false);
    setReady(null);
    setTorch(false);
    setWhy(noCameraOf(error));
  };
  const begin = () => {
    setWhy(null);
    billScanner?.allow().then(() => here.current && setAllowed(true), stop);
  };
  /** Sent to Settings from here. An Android phone comes back to this same screen. */
  const away = useRef(false);
  useEffect(() => {
    here.current = true;
    begin();
    const back = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !away.current) return;
      away.current = false;
      begin();
    });
    return () => {
      here.current = false;
      back.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const take = () => {
    if (!live || !ready || !bills) return;
    setTaking(true);
    onTake(() => camera.current!.take().finally(() => here.current && setTaking(false)));
  };
  const words = why && noCameraWords(why, bills ? 'bill' : 'invite', typed && Platform.OS === 'ios');
  const hint = !bills ? 'Point it at the group’s QR code' : invites ? 'The whole bill, or a group’s QR code' : 'Fit the whole bill in';
  // Under what's over this, nothing here can be reached.
  const hidden = live ? null : ({ accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants', 'aria-hidden': true } as const);

  return (
    <View style={s.screen} collapsable={false} accessibilityViewIsModal={live} {...hidden}>
      <StatusBar style="light" />
      {beside > 0 && <View pointerEvents="none" style={[s.beside, { left: -beside, right: -beside }]} />}
      <View style={[s.top, { paddingTop: insets.top + space.xs }]}>
        <Glyph name="close" label="Close" ink={INK} onPress={onClose} />
        {ready?.torch && (
          <Glyph
            name="torch"
            label={torch ? 'Turn the torch off' : 'Turn the torch on'}
            ink={torch ? '#000000' : INK}
            on={torch ? INK : undefined}
            weight={1.8}
            onPress={() => setTorch(!torch)}
          />
        )}
      </View>

      <View style={s.view}>
        {allowed && (
          <CameraView
            ref={camera}
            style={StyleSheet.absoluteFill}
            torch={torch && (live || taking)}
            onReady={(has) => setReady({ torch: has })}
            onCode={onCode}
            onStop={stop}
            onShutter={take}
          />
        )}
        {words ? (
          <View style={s.off} accessibilityRole="alert">
            <Text style={s.offTitle}>{words.title}</Text>
            <Text style={s.offBody}>{words.body}</Text>
            {words.action && (
              <Pressable
                accessibilityRole="button"
                style={({ pressed }) => [s.offButton, pressed && { opacity: 0.75 }]}
                onPress={() => {
                  analytics.tap(words.action!, { control: 'button' });
                  if (why !== 'off') return begin();
                  away.current = true;
                  void Linking.openSettings().catch(() => {});
                }}
              >
                <Text style={s.offButtonText}>{words.action}</Text>
              </Pressable>
            )}
          </View>
        ) : ready ? (
          <View style={s.hint} pointerEvents="none">
            <Text style={s.hintText}>{hint}</Text>
          </View>
        ) : (
          <ActivityIndicator color={INK} />
        )}
      </View>

      <View style={[s.bottom, { paddingBottom: insets.bottom + space.lg }]}>
        <Way icon="photo" label="Photos" onPress={onPhotos} />
        {bills && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Take photo"
            accessibilityState={{ disabled: !ready }}
            disabled={!ready}
            onPress={() => {
              analytics.tap('Take photo', { control: 'icon' });
              take();
            }}
            style={({ pressed }) => [s.shutter, !ready && { opacity: 0.35 }, pressed && { opacity: 0.7 }]}
          >
            <View style={s.shutterDisc} />
          </Pressable>
        )}
        {bills && <Way icon="file" label="Files" onPress={onFiles} />}
      </View>
    </View>
  );
}

/** One of the ways round the camera: its icon, and its name under that. */
const Way = ({ icon, label, onPress }: { icon: GlyphName; label: string; onPress: () => void }) => (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={label}
    hitSlop={space.sm}
    onPress={() => {
      analytics.tap(label, { control: 'icon' });
      onPress();
    }}
    style={({ pressed }) => [s.way, pressed && { opacity: 0.7 }]}
  >
    <View style={s.wayIcon}>
      <Glyph name={icon} ink={INK} weight={1.8} />
    </View>
    <Text style={s.wayLabel} maxFontSizeMultiplier={1.4}>
      {label}
    </Text>
  </Pressable>
);

const INK = '#FFFFFF';
const FAINT = 'rgba(255,255,255,0.16)';

// The same in light and dark: it's a camera.
const s = StyleSheet.create({
  screen: { position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000000' },
  beside: { position: 'absolute', top: 0, bottom: 0, backgroundColor: '#000000' },
  top: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.md, paddingBottom: space.sm, minHeight: 56 },
  view: { flex: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#111111' },
  hint: { position: 'absolute', bottom: space.lg, maxWidth: '88%', borderRadius: 18, paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: 'rgba(0,0,0,0.6)' },
  hintText: { ...type.label, color: INK, textAlign: 'center' },
  off: { alignItems: 'center', gap: space.sm, paddingHorizontal: space.xxl, maxWidth: 420 },
  offTitle: { ...type.heading, color: INK, textAlign: 'center' },
  offBody: { ...type.body, color: 'rgba(255,255,255,0.8)', textAlign: 'center' },
  offButton: { marginTop: space.md, minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: space.xl, backgroundColor: INK },
  offButtonText: { ...type.heading, color: '#000000' },
  bottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', paddingTop: space.lg },
  shutter: { width: 76, height: 76, borderRadius: 38, borderWidth: 4, borderColor: INK, alignItems: 'center', justifyContent: 'center' },
  shutterDisc: { width: 60, height: 60, borderRadius: 30, backgroundColor: INK },
  way: { width: 72, alignItems: 'center', gap: space.xs },
  wayIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: FAINT },
  wayLabel: { ...type.label, color: INK },
});

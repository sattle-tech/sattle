/**
 * The admin site's messages, put on screen (messages.ts). Wrapped once
 * around the app proper (App.tsx): the welcome screen and everything after
 * it, never a guest's pay or group page, which aren't the app.
 *
 * At each open, the app starting or coming back after OPEN_AFTER_AWAY_MS, it
 * asks for what's due: one popup and one banner at most. A popup is a card
 * in the middle of the screen over a dimmed app: an image across its top if
 * it has one, the title, the words, its button in the message's colour, and
 * a button that closes it. One that can't be closed has no such button, and
 * neither the backdrop nor Android's back button closes it: only its own
 * button, which leads where it says and leaves the popup up, since an update
 * that has to be made is made in the store, not here. A banner is a card
 * along the top, with its button and an ×. The app moves down to make room
 * for it rather than go under it: everything below is told the top of the
 * screen is clear (its safe area's top inset is 0), so no header, back
 * button or Skip is ever covered.
 *
 * Shown, tapped and closed go to the usage record ("message shown" and so
 * on, with the message's id), which is how the admin site counts them.
 */

import React, { useEffect, useState } from 'react';
import { AppState, Image, Linking, Modal, Platform, Pressable, Text, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { OPEN_AFTER_AWAY_MS, type AppMessageView } from '@sattle/core';

import { analytics } from '../analytics/analytics';
import { appPlatform, appVersion } from '../appInfo';
import { API_URL, isMock } from '../react/SattleProvider';
import { Glyph } from '../ui/primitives';
import { makeStyles, radius, shadow, space, type, useColors } from '../ui/theme';
import { MessageBook, fetchMessages, inkOn } from './messages';
import { readMessages, writeMessages } from './messageStore';

let book: MessageBook | null = null;
const theBook = () =>
  (book ??= new MessageBook({ read: readMessages, write: writeMessages }, { platform: appPlatform, version: appVersion }));

/** Opens a message's link: in a new tab on the web, so the app stays open behind it. */
function openLink(url: string) {
  if (Platform.OS === 'web') {
    if (/^https?:/i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
    else window.location.href = url;
    return;
  }
  Linking.openURL(url).catch(() => {
    // No app on this phone takes it (a store the phone hasn't got): nothing to do but stay.
  });
}

const record = (event: 'message shown' | 'message tapped' | 'message closed', m: AppMessageView) =>
  analytics.action(event, { messageId: m.id, style: m.style });

export function MessageHost({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const [popup, setPopup] = useState<AppMessageView | null>(null);
  const [banner, setBanner] = useState<AppMessageView | null>(null);

  useEffect(() => {
    // The demo has no server to ask.
    if (isMock()) return;
    let live = true;
    let awayAt: number | null = null;
    const open = () => {
      void theBook()
        .open(() => fetchMessages(API_URL, { platform: appPlatform, version: appVersion }))
        .then((due) => {
          if (!live) return;
          // One already up stays up: a popup that can't be closed isn't swapped for another.
          setPopup((now) => now ?? due.popup ?? null);
          setBanner((now) => now ?? due.banner ?? null);
        });
    };
    open();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        if (awayAt !== null && Date.now() - awayAt >= OPEN_AFTER_AWAY_MS) open();
        awayAt = null;
      } else {
        awayAt ??= Date.now();
      }
    });
    return () => {
      live = false;
      sub.remove();
    };
  }, []);

  // Counted once each time one goes up.
  useEffect(() => {
    if (!popup) return;
    theBook().shown(popup.id);
    record('message shown', popup);
  }, [popup]);
  useEffect(() => {
    if (!banner) return;
    theBook().shown(banner.id);
    record('message shown', banner);
  }, [banner]);

  const act = (m: AppMessageView, close: () => void) => {
    if (!m.action) return;
    record('message tapped', m);
    theBook().tapped(m.id);
    openLink(m.action.url);
    if (m.dismissible) close();
  };
  const dismiss = (m: AppMessageView, close: () => void) => {
    record('message closed', m);
    close();
  };

  return (
    // The app keeps its place in this tree whether a banner is up or not, so it's never drawn again from scratch.
    <View style={{ flex: 1 }}>
      {banner && (
        <Banner
          message={banner}
          onAct={() => act(banner, () => setBanner(null))}
          onClose={() => dismiss(banner, () => setBanner(null))}
        />
      )}
      <SafeAreaInsetsContext.Provider value={banner ? { ...insets, top: 0 } : insets}>
        <View style={{ flex: 1 }}>{children}</View>
      </SafeAreaInsetsContext.Provider>
      {popup && (
        <Popup
          message={popup}
          onAct={() => act(popup, () => setPopup(null))}
          onClose={popup.dismissible ? () => dismiss(popup, () => setPopup(null)) : undefined}
        />
      )}
    </View>
  );
}

/** The message's button: in its colour, with words that read on it, or the app's own blue. */
function ActionButton({ message, onPress }: { message: AppMessageView; onPress: () => void }) {
  const color = useColors();
  const s = useStyles();
  const background = message.accent ?? color.accent;
  const ink = message.accent ? (inkOn(message.accent) === 'light' ? '#FFFFFF' : '#111418') : color.onAccent;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={message.action!.label}
      style={({ pressed }) => [s.action, { backgroundColor: background }, pressed && { opacity: 0.85 }]}
    >
      <Text style={[s.actionText, { color: ink }]}>{message.action!.label}</Text>
    </Pressable>
  );
}

function Popup({ message, onAct, onClose }: { message: AppMessageView; onAct: () => void; onClose?: () => void }) {
  const s = useStyles();
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      // Android's back button closes it only if it can be closed at all.
      onRequestClose={() => onClose?.()}
    >
      <Pressable
        style={s.backdrop}
        onPress={onClose}
        disabled={!onClose}
        accessibilityRole={onClose ? 'button' : undefined}
        accessibilityLabel={onClose ? 'Close' : undefined}
      />
      <View style={s.center} pointerEvents="box-none">
        <View style={s.card} accessibilityViewIsModal accessibilityRole="alert">
          {message.imageUrl && (
            <Image source={{ uri: message.imageUrl }} style={s.image} resizeMode="cover" accessibilityIgnoresInvertColors />
          )}
          <View style={s.content}>
            <Text style={s.title}>{message.title}</Text>
            {!!message.body && <Text style={s.body}>{message.body}</Text>}
            <View style={s.buttons}>
              {message.action && <ActionButton message={message} onPress={onAct} />}
              {onClose && (
                <Pressable
                  onPress={onClose}
                  accessibilityRole="button"
                  style={({ pressed }) => [s.later, pressed && { opacity: 0.6 }]}
                >
                  <Text style={s.laterText}>{message.dismissLabel ?? 'Not now'}</Text>
                </Pressable>
              )}
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function Banner({ message, onAct, onClose }: { message: AppMessageView; onAct: () => void; onClose: () => void }) {
  const color = useColors();
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const accent = message.accent ?? color.accent;
  return (
    <View style={[s.bannerWrap, { paddingTop: insets.top + space.sm }]}>
      <View style={s.banner} accessibilityRole="summary">
        <View style={[s.stripe, { backgroundColor: accent }]} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.bannerTitle} numberOfLines={1}>
            {message.title}
          </Text>
          {!!message.body && (
            <Text style={s.bannerBody} numberOfLines={2}>
              {message.body}
            </Text>
          )}
          {message.action && (
            <Pressable onPress={onAct} accessibilityRole="link" style={s.bannerAction}>
              <Text style={[s.bannerActionText, { color: accent }]}>{message.action.label}</Text>
            </Pressable>
          )}
        </View>
        <Glyph name="close" label="Close" size={18} ink={color.inkMuted} onPress={onClose} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(10, 14, 22, 0.5)' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  card: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: color.surface,
    borderRadius: radius.lg + 4,
    overflow: 'hidden',
    ...shadow,
  },
  image: { width: '100%', aspectRatio: 16 / 9, backgroundColor: color.surfaceSunken },
  content: { padding: space.xl, gap: space.sm },
  title: { ...type.title, fontSize: 21, color: color.ink },
  body: { ...type.body, color: color.inkMuted },
  buttons: { gap: space.xs, marginTop: space.md },
  action: { minHeight: 48, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  actionText: { fontSize: 16, fontWeight: '600' },
  later: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  laterText: { ...type.body, fontWeight: '500', color: color.inkMuted },

  // In the layout, above the app, which starts where it ends.
  bannerWrap: { paddingHorizontal: space.md, paddingBottom: space.sm },
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    padding: space.md,
    paddingLeft: space.md + 2,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    overflow: 'hidden',
    ...shadow,
  },
  stripe: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 4 },
  bannerTitle: { ...type.heading, color: color.ink },
  bannerBody: { ...type.caption, fontSize: 13, lineHeight: 18, color: color.inkMuted },
  bannerAction: { alignSelf: 'flex-start', marginTop: space.xs, paddingVertical: 2 },
  bannerActionText: { ...type.label, fontSize: 14, fontWeight: '600' },
}));

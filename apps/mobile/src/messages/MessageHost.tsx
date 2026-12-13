/**
 * The admin site's messages, put on screen (messages.ts). Wrapped around the
 * app once someone is in it (Navigator in DemoApp.tsx): never the welcome
 * screen, signing in, the UPI step or the first-launch tour, and never a
 * guest's pay or group page, which aren't the app. While another prompt is
 * up or may yet come up, like the launch's "How should people pay you?"
 * (`held`), what's due waits for it, so two never stack and nothing goes up
 * only to be taken down again.
 *
 * At each open, the app starting or coming back after OPEN_AFTER_AWAY_MS, it
 * asks for what's due: one popup and one banner at most. Both are drawn in
 * the app's own theme, whatever a message says: a popup is the app's dialog
 * (Dialog in primitives.tsx), with an image across its top if it has one,
 * the title, the words, its button as the app's primary Button and a quiet
 * one that closes it. What it says scrolls when it's more than the screen
 * holds, with the buttons always in reach under it. One that can't be closed
 * has no close button, and neither the backdrop nor the back button closes
 * it: only its own button, which leads where it says and leaves the popup
 * up, since an update that has to be made is made in the store, not here. A
 * banner is a card along the top, with its button as a link in the app's
 * blue and an ×. The app moves down to make room for it rather than go under
 * it: everything below is told the top of the screen is clear (its safe
 * area's top inset is 0), so no header, back button or Skip is ever covered.
 *
 * A popup is drawn over the app in the app's own tree, not as a Modal: the
 * app's sheets and dialogs are Modals, and an iPhone doesn't put up a second
 * one while another is up or on its way down, which would leave a message
 * counted as shown that nobody saw.
 *
 * What's up can be taken back. Each open checks it against the latest list,
 * so one that was paused, deleted or changed on the admin site comes down or
 * changes. A popup that can't be closed checks more often, each time the app
 * comes back to the front and every RECALL_CHECK_MS while it's open, since
 * it's the one thing here nobody can get past.
 *
 * Shown, tapped and closed go to the usage record ("message shown" and so
 * on, with the message's id), which is how the admin site counts them.
 */

import React, { useEffect, useRef, useState } from 'react';
import { AppState, Image, Keyboard, Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { OPEN_AFTER_AWAY_MS, type AppMessageView } from '@sattle/core';

import { analytics } from '../analytics/analytics';
import { appPlatform, appVersion } from '../appInfo';
import { API_URL, isMock } from '../react/SattleProvider';
import { useBack, useTapped } from '../ui/backNavigation';
import { Button, Glyph } from '../ui/primitives';
import { layout, makeStyles, radius, shadow, space, type, useColors } from '../ui/theme';
import { MessageBook, fetchMessages } from './messages';
import { readMessages, writeMessages } from './messageStore';

/** How often a popup that can't be closed asks whether it's still meant to be up, while the app is open on it. */
const RECALL_CHECK_MS = 60_000;

let book: MessageBook | null = null;
const theBook = () =>
  (book ??= new MessageBook({ read: readMessages, write: writeMessages }, { platform: appPlatform, version: appVersion }));

const askServer = () => fetchMessages(API_URL, { platform: appPlatform, version: appVersion });

/** One that's up, as the latest list has it, or null once it's no longer sent to this app. */
const stillUp = (up: AppMessageView | null) => (up ? (theBook().current(up.id) ?? null) : null);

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

/**
 * Counts a message as shown once each time it goes up: when it's first on
 * screen, not while it's held back, not again when it comes back from being
 * held, and not when its wording changes under it.
 */
function useShownOnce(up: AppMessageView | null, held: boolean) {
  const counted = useRef<string | null>(null);
  useEffect(() => {
    if (!up) {
      counted.current = null;
      return;
    }
    if (held || counted.current === up.id) return;
    counted.current = up.id;
    theBook().shown(up.id);
    record('message shown', up);
  }, [up, held]);
}

export function MessageHost({ children, held = false }: { children: React.ReactNode; held?: boolean }) {
  const insets = useSafeAreaInsets();
  // What's due, kept while `held`, and on screen otherwise.
  const [popupDue, setPopup] = useState<AppMessageView | null>(null);
  const [bannerDue, setBanner] = useState<AppMessageView | null>(null);
  const popup = held ? null : popupDue;
  const banner = held ? null : bannerDue;

  useEffect(() => {
    // The demo has no server to ask.
    if (isMock()) return;
    let live = true;
    let awayAt: number | null = null;
    const open = () => {
      void theBook()
        .open(askServer)
        .then((due) => {
          if (!live) return;
          // One already up stays up, in its latest wording: a popup that can't be closed isn't swapped for
          // another. Unless the admin site has taken it back since, and then what's due takes its place.
          setPopup((up) => stillUp(up) ?? due.popup ?? null);
          setBanner((up) => stillUp(up) ?? due.banner ?? null);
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

  // A popup that can't be closed keeps asking whether it's still meant to be up (see the top).
  const blocking = popupDue && !popupDue.dismissible ? popupDue.id : null;
  useEffect(() => {
    if (!blocking) return;
    let live = true;
    const check = () => {
      if (AppState.currentState !== 'active') return;
      void theBook()
        .refresh(askServer)
        .then((asked) => {
          // The server couldn't be asked: there's no knowing, so it stays.
          if (live && asked) setPopup(stillUp);
        });
    };
    const timer = setInterval(check, RECALL_CHECK_MS);
    const sub = AppState.addEventListener('change', check);
    return () => {
      live = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [blocking]);

  useShownOnce(popupDue, held);
  useShownOnce(bannerDue, held);

  // Under a popup the app is out of reach: of a touch, which the popup takes, and of a screen reader and the
  // Tab key, which are told so here. A browser has one word for all of that.
  const covered = popup !== null;
  const under = useRef<React.ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    (under.current as unknown as HTMLElement | null)?.toggleAttribute('inert', covered);
  }, [covered]);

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
    <View style={{ flex: 1 }}>
      {/* The app keeps its place in this tree whether a banner is up or not, so it's never drawn again from scratch. */}
      <View
        ref={under}
        style={{ flex: 1 }}
        // A view of its own on the phone too, so nothing in it is drawn over the popup beside it.
        collapsable={false}
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
      >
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
      </View>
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

function Popup({ message, onAct, onClose }: { message: AppMessageView; onAct: () => void; onClose?: () => void }) {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  // An image that can't be had (a dead link, no connection, a site that won't let it be loaded) leaves no
  // hole: the popup goes without it.
  const [failed, setFailed] = useState<string | null>(null);
  const image = message.imageUrl && message.imageUrl !== failed ? message.imageUrl : null;

  // The back button closes it if it can be closed and does nothing if it can't; either way it doesn't reach
  // the screen underneath. It went up by itself, so a browser's waits for a tap first (useTapped).
  const tapped = useTapped();
  useBack(tapped ? () => onClose?.() : undefined, true);
  // A browser's Escape key, the same.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // Whatever was being typed underneath is put away.
    Keyboard.dismiss();
    if (Platform.OS !== 'web') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <View style={s.overlay} collapsable={false} accessibilityViewIsModal>
      <Pressable
        style={s.backdrop}
        onPress={onClose}
        disabled={!onClose}
        accessibilityRole={onClose ? 'button' : undefined}
        accessibilityLabel={onClose ? 'Close' : undefined}
      />
      <View
        style={[s.center, { paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xl }]}
        pointerEvents="box-none"
      >
        <View style={s.card} accessibilityRole="alert">
          {/* As tall as what it says, up to the screen: past that the words scroll, and the buttons stay put. */}
          <ScrollView style={s.scroll} bounces={false}>
            {image && (
              <Image
                source={{ uri: image }}
                style={s.image}
                resizeMode="cover"
                accessibilityIgnoresInvertColors
                onError={() => setFailed(image)}
              />
            )}
            <View style={s.words}>
              <Text style={s.title}>{message.title}</Text>
              {!!message.body && <Text style={s.body}>{message.body}</Text>}
            </View>
          </ScrollView>
          <View style={s.buttons}>
            {/* Recorded as what they are, not as the words the admin site gave them. */}
            {message.action && <Button label={message.action.label} track="Message button" variant="primary" onPress={onAct} />}
            {onClose && <Button label={message.dismissLabel ?? 'Not now'} track="Message close" variant="quiet" onPress={onClose} />}
          </View>
        </View>
      </View>
    </View>
  );
}

function Banner({ message, onAct, onClose }: { message: AppMessageView; onAct: () => void; onClose: () => void }) {
  const color = useColors();
  const s = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.bannerWrap, { paddingTop: insets.top + space.sm }]}>
      <View style={s.banner} accessibilityRole="summary">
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
              <Text style={s.bannerActionText}>{message.action.label}</Text>
            </Pressable>
          )}
        </View>
        <Glyph name="close" label="Close" size={18} ink={color.inkMuted} onPress={onClose} />
      </View>
    </View>
  );
}

/** The app's dialog (Dialog in primitives.tsx), with room for an image across its top. */
const useStyles = makeStyles((color) => ({
  // Over the whole window: in a browser that's past the app's column too, as a Modal's would be.
  overlay: { position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: color.scrim },
  center: { flex: 1, justifyContent: 'center', paddingHorizontal: space.xl },
  card: {
    width: '100%',
    maxWidth: layout.dialogWidth,
    // Never taller than the screen between its insets.
    maxHeight: '100%',
    alignSelf: 'center',
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    overflow: 'hidden',
    ...shadow,
  },
  // No taller than what's in it, and the first to give way when the card runs out of room.
  scroll: { flexGrow: 0, flexShrink: 1 },
  image: { width: '100%', aspectRatio: 16 / 9, backgroundColor: color.surfaceSunken },
  words: { paddingHorizontal: space.xl, paddingTop: space.xl, gap: space.sm },
  title: { ...type.title, color: color.ink, marginBottom: space.xs },
  body: { ...type.body, color: color.inkMuted },
  buttons: { gap: space.xs, paddingHorizontal: space.xl, paddingTop: space.sm + space.md, paddingBottom: space.xl },

  // In the layout, above the app, which starts where it ends.
  bannerWrap: { paddingHorizontal: space.md, paddingBottom: space.sm },
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    padding: space.md,
    paddingLeft: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    ...shadow,
  },
  bannerTitle: { ...type.heading, color: color.ink },
  bannerBody: { ...type.caption, fontSize: 13, lineHeight: 18, color: color.inkMuted },
  bannerAction: { alignSelf: 'flex-start', marginTop: space.xs, paddingVertical: 2 },
  bannerActionText: { ...type.label, fontSize: 14, fontWeight: '600', color: color.accent },
}));

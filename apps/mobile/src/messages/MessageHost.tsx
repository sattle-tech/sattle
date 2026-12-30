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
 * the app's own theme, whatever a message says: a popup is the app's own
 * (Popup in primitives.tsx), with an image across its top if it has one, the
 * title, the words, its button as the app's primary Button and a quiet one
 * that closes it. What it says scrolls when it's more than the screen
 * holds, with the buttons always in reach under it. One that can't be closed
 * has no close button, and neither the backdrop nor the back button closes
 * it: only its own button, which leads where it says and leaves the popup
 * up, since an update that has to be made is made in the store, not here. A
 * button can open one of the app's own screens instead of a link (`onScreen`),
 * and then the popup goes whatever it says, or it would be over that screen. A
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
 * What the app draws over itself in the same way, a tip that points at
 * something, asks whether a popup is up first (useMessageUp): it would be
 * hidden under it, and the next press of the back button would be its.
 *
 * What's up can be taken back. Each open checks it against the latest list,
 * so one that was paused, deleted or changed on the admin site comes down or
 * changes. A popup that can't be closed checks more often, each time the app
 * comes back to the front and every RECALL_CHECK_MS while it's open, since
 * it's the one thing here nobody can get past.
 *
 * An answer to something they reported (feedback.ts in @sattle/core) comes the
 * same way, as a popup for them alone, at each open until it's closed. Closing
 * it tells the server, which is how the admin site knows it was seen.
 *
 * The link for Account's Donate row comes from the same ask, so it's here too
 * (useDonateUrl): the last one sent, until the latest is in.
 *
 * Shown, tapped and closed go to the usage record ("message shown" and so
 * on, with the message's id), which is how the admin site counts them.
 */

import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Image, Linking, Platform, Pressable, Text, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { OPEN_AFTER_AWAY_MS, type AppMessageView, type AppScreen } from '@sattle/core';

import { readToken } from '../account/tokenStore';
import { analytics } from '../analytics/analytics';
import { appPlatform, appVersion } from '../appInfo';
import { API_URL, isMock, useClient } from '../react/SattleProvider';
import { Button, Glyph, Popup } from '../ui/primitives';
import { makeStyles, radius, shadow, space, type, useColors } from '../ui/theme';
import { MessageBook, fetchMessages } from './messages';
import { readMessages, writeMessages } from './messageStore';
import { screensHere } from './screens';

/** How often a popup that can't be closed asks whether it's still meant to be up, while the app is open on it. */
const RECALL_CHECK_MS = 60_000;

/** This app, as the server is told of it, and as what it sends is checked against. */
const thisApp = () => ({ platform: appPlatform, version: appVersion, screens: screensHere() });

let book: MessageBook | null = null;
const theBook = () => (book ??= new MessageBook({ read: readMessages, write: writeMessages }, thisApp()));

/** As whoever is signed in, for what's been answered to them. A token that can't be read leaves what's for everyone. */
const askServer = async () =>
  fetchMessages(API_URL, thisApp(), fetch, await readToken().catch(() => null));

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

const PopupUp = createContext(false);
/** Whether one of the admin site's popups is over the app. */
export const useMessageUp = () => useContext(PopupUp);

const DonateUrl = createContext<string | undefined>(undefined);
/** The link for Account's Donate row, while the admin site has one set for this platform. */
export const useDonateUrl = () => useContext(DonateUrl);

export function MessageHost({
  children,
  held = false,
  onScreen,
}: {
  children: React.ReactNode;
  held?: boolean;
  /** A button that opens one of the app's own screens was tapped. */
  onScreen: (screen: AppScreen) => void;
}) {
  const insets = useSafeAreaInsets();
  const client = useClient();
  // Read when it's needed, not something an open waits on: a new sign-in key makes a new client with
  // the same screen still up, and that isn't the app being opened.
  const clientNow = useRef(client);
  clientNow.current = client;
  // What's due, kept while `held`, and on screen otherwise.
  const [popupDue, setPopup] = useState<AppMessageView | null>(null);
  const [bannerDue, setBanner] = useState<AppMessageView | null>(null);
  // The demo has no server to be sent one by.
  const [donateUrl, setDonateUrl] = useState(() => (isMock() ? undefined : theBook().donateUrl));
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
          setDonateUrl(theBook().donateUrl);
          for (const id of theBook().closedReplies()) clientNow.current.sawReply(id).catch(() => {});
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
    if (m.action.screen) {
      close();
      onScreen(m.action.screen);
      return;
    }
    openLink(m.action.url);
    if (m.dismissible) close();
  };
  const dismiss = (m: AppMessageView, close: () => void) => {
    record('message closed', m);
    if (m.replyTo) {
      theBook().tapped(m.id);
      // Not told now, it's told at the next open.
      client.sawReply(m.id).catch(() => {});
    }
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
          <PopupUp.Provider value={covered}>
            <DonateUrl.Provider value={donateUrl}>
              <View style={{ flex: 1 }}>{children}</View>
            </DonateUrl.Provider>
          </PopupUp.Provider>
        </SafeAreaInsetsContext.Provider>
      </View>
      {popup && (
        <MessagePopup
          message={popup}
          onAct={() => act(popup, () => setPopup(null))}
          onClose={popup.dismissible ? () => dismiss(popup, () => setPopup(null)) : undefined}
        />
      )}
    </View>
  );
}

function MessagePopup({ message, onAct, onClose }: { message: AppMessageView; onAct: () => void; onClose?: () => void }) {
  const s = useStyles();
  // An image that can't be had (a dead link, no connection, a site that won't let it be loaded) leaves no
  // hole: the popup goes without it.
  const [failed, setFailed] = useState<string | null>(null);
  const image = message.imageUrl && message.imageUrl !== failed ? message.imageUrl : null;
  return (
    <Popup
      title={message.title}
      // One that can't be closed stays up whatever is tapped, and the back button does nothing to it.
      onClose={onClose}
      top={
        image && (
          <Image
            source={{ uri: image }}
            style={s.image}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
            onError={() => setFailed(image)}
          />
        )
      }
      buttons={
        <>
          {/* Recorded as what they are, not as the words the admin site gave them. */}
          {message.action && <Button label={message.action.label} track="Message button" variant="primary" onPress={onAct} />}
          {onClose && <Button label={message.dismissLabel ?? 'Not now'} track="Message close" variant="quiet" onPress={onClose} />}
        </>
      }
    >
      {!!message.body && <Text style={s.body}>{message.body}</Text>}
    </Popup>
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

const useStyles = makeStyles((color) => ({
  image: { width: '100%', aspectRatio: 16 / 9, backgroundColor: color.surfaceSunken },
  body: { ...type.body, color: color.inkMuted },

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

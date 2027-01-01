/**
 * Account: who you're signed in as, which opens your name to change, and
 * every setting, as short rows in groups the way a phone's Settings are. Each
 * row shows where it stands and opens a page with the rest (AccountPages):
 *
 *   Get paid      UPI ID, Lightning wallet, Lightning address (and the demo's
 *                 in-app wallet), only the ones that go with what they use,
 *                 or that they’ve set up already (useGetPaid). None for
 *                 someone who only uses dollars: they are paid outside Sattle
 *   Preferences   currencies, appearance, chosen right here, and the widgets,
 *                 on a phone that has them
 *   Sign-in       the sign-in key, and Nostr for someone who uses bitcoin or
 *                 has a key linked already
 *   About         the FAQ, what you're trusting, the privacy policy
 *   Feedback      report a bug, and what came back, or contact us, by email or
 *                 in the group on Signal
 *   Donate        on its own, opening the link the admin site has set. Not
 *                 there without one
 *   Delete account, last, on its own
 *
 * Nothing on it is long: what each thing means is on its page, and how it
 * works is in the FAQ.
 *
 * Feedback and Donate are at the end of it, below what most phones show at
 * once, so the first time a device opens it a short tour goes down to them:
 * Donate while it's there, where to report a bug, and how to reach us. Each is
 * a tip of its own (tips.ts), so one that comes later is still pointed out.
 * It comes up one time and no more, however it ends.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { PayWays } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { useFirstLoad, useViewPart } from '../data/useAppData';
import { useDonateUrl } from '../messages/MessageHost';
import { showsNostr } from '../prefs/currencyPrefs';
import { useCurrencyPrefs } from '../prefs/useCurrencyPrefs';
import { isMock, useWallet } from '../react/SattleProvider';
import { siriAvailable } from '../siri/siri';
import { APP_URL } from '../react/useSettleFlow';
import { homeWidgets } from '../widgets/homeWidgets';
import { AppearancePicker, PAGE_TITLES, useGetPaid, type AccountPage } from './AccountPages';
import { Coachmarks, type Coachmark } from './Coachmarks';
import { currencyName } from './CurrencyPicker';
import { Avatar, Card, Divider, ErrorState, Glyph, Loading, Screen, SectionLabel, useScroller, type GlyphName } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';
import { markTipSeen, useTipSeen, type Tip } from './tips';
import { OnTop } from './TopLayer';

export interface AccountScreenProps {
  onOpen: (page: AccountPage) => void;
  /** The FAQ, for the ways to get paid on show here. */
  onOpenFaq: (ways: PayWays) => void;
  /** They came to set something up, so the tour waits for another time. */
  errand?: boolean;
}

type Spot = React.RefObject<React.ComponentRef<typeof View> | null>;
/** What the tour points at. */
type Pointed = Extract<Tip, 'donate' | 'reportBug' | 'contactUs'>;

export function AccountScreen({ onOpen, onOpenFaq, errand = false }: AccountScreenProps) {
  useScreenView('Account');
  const color = useColors();
  const s = useStyles();
  const prefs = useCurrencyPrefs();
  const wallet = useWallet();
  // Who they are is what the app already has (AppData): nothing to wait for.
  const user = useViewPart((v) => v?.user);
  const defaultGroup = useViewPart((v) => v?.groups.find((g) => g.group.id === v.defaultGroupId)?.group.name);
  const first = useFirstLoad();
  const { connection, receiveAt, upi, show, ways } = useGetPaid();
  // The demo's in-app wallet holds sats, so it goes with Lightning.
  const demoWallet = wallet.isAvailable && ways.lightning;
  const donateUrl = useDonateUrl();
  const nostr = !isMock() && Boolean(user) && (showsNostr(prefs) || Boolean(user?.npub));
  const row = (page: AccountPage, value?: string) => (
    <Row
      key={page}
      label={PAGE_TITLES[page]}
      value={value}
      onPress={() => {
        if (page === 'bug') found('reportBug');
        if (page === 'contact') found('contactUs');
        onOpen(page);
      }}
    />
  );

  const insets = useSafeAreaInsets();
  const scroller = useScroller();
  const bugSpot: Spot = useRef(null);
  const contactSpot: Spot = useRef(null);
  const donateSpot: Spot = useRef(null);
  const hasFeedback = Boolean(user) && !isMock();
  // In the order the tour takes them, with Donate first though it's the last on the page.
  const unseen: Record<Pointed, boolean> = {
    donate: useTipSeen('donate') === false && Boolean(donateUrl),
    reportBug: useTipSeen('reportBug') === false && hasFeedback,
    contactUs: useTipSeen('contactUs') === false && hasFeedback,
  };
  const due = (Object.keys(unseen) as Pointed[]).filter((tip) => unseen[tip]);
  /** Which it's going through, settled as it starts, and how far it has got. Once a visit. */
  const [tour, setTour] = useState<{ tips: Pointed[]; at: number } | 'over' | null>(null);
  const start = !tour && !errand && Boolean(user) && due.length > 0;
  useEffect(() => {
    if (start) setTour({ tips: due, at: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);
  const on = tour === 'over' ? null : tour;
  // As the cards are: the ring is right on the row.
  const tight = { pad: 0, radius: radius.lg };
  const marks: Record<Pointed, Coachmark> = {
    reportBug: { key: 'reportBug', target: bugSpot, title: 'Something not working?', body: 'Tell us here. A screenshot helps.', ...tight },
    contactUs: { key: 'contactUs', target: contactSpot, title: 'Come say hello', body: 'Join our Signal group, or email us.', ...tight },
    donate: { key: 'donate', target: donateSpot, title: 'Enjoying Sattle?', body: 'A small donation keeps it going.', ...tight },
  };
  const endTour = (how: 'done' | 'skipped') => {
    if (!on) return;
    analytics.action('account tour', { outcome: how, step: on.at });
    setTour('over');
    scroller.view.current?.scrollTo({ y: 0, animated: true });
  };
  /** One of them was opened, from the tour or without it: no need to point it out now. */
  const found = (tip: Pointed) => {
    markTipSeen(tip);
    if (!on) return;
    analytics.action('account tour', { outcome: 'opened', step: on.at });
    setTour('over');
  };

  const getPaid = [
    show.upi && row('upi', upi.data ? (upi.data.upiId ?? 'Add') : undefined),
    show.wallet &&
      row('lightningWallet', connection.data ? (connection.data.connected ? (connection.data.alias ?? 'Connected') : 'Connect') : undefined),
    show.address && row('lightningAddress', receiveAt.data ? (receiveAt.data.address ?? 'Add') : undefined),
    demoWallet && row('demoWallet'),
  ].filter(Boolean);

  return (
    <Screen title="Account" scroller={scroller} still={on !== null}>
      {first.waiting && !user && <Loading lines={1} />}
      {first.error && !user && <ErrorState message={first.error.message} error={first.error} onRetry={first.retry} />}

      {user && (
        <Pressable
          onPress={() => {
            analytics.tap(PAGE_TITLES.name, { control: 'row' });
            onOpen('name');
          }}
          accessibilityRole="button"
          accessibilityLabel={`${PAGE_TITLES.name}, ${user.displayName}`}
          style={({ pressed }) => [s.me, pressed && { opacity: 0.6 }]}
        >
          <Avatar name={user.displayName} me size={56} />
          <View style={{ flex: 1 }}>
            <Text style={s.name} numberOfLines={1}>
              {user.displayName}
            </Text>
            <Text style={s.meta}>Signed in on this device</Text>
          </View>
          <Glyph name="chevronRight" ink={color.inkFaint} size={16} weight={2.2} />
        </Pressable>
      )}

      <Group label="Get paid">{getPaid}</Group>

      <Group label="Preferences">
        {row('currencies', currencyNames(prefs.uses))}
        <View style={s.appearance}>
          <Text style={s.label}>Appearance</Text>
          <AppearancePicker />
        </View>
        {homeWidgets() && row('widgets')}
      </Group>

      {siriAvailable && (
        <Group label="Siri">
          {row('defaultGroup', defaultGroup ?? 'None')}
        </Group>
      )}

      {user && !isMock() && (
        <Group label="Sign-in">
          {row('signInKey')}
          {nostr && row('nostr', user.npub ? 'Linked' : undefined)}
        </Group>
      )}

      <Group label="About">
        <Row label="FAQ" onPress={() => onOpenFaq(ways)} />
        {row('trust')}
        <Row label="Privacy policy" external onPress={() => Linking.openURL(`${APP_URL}/privacy`)} />
      </Group>

      {hasFeedback && (
        <Group label="Feedback">
          <View ref={bugSpot} collapsable={false}>
            {row('bug')}
          </View>
          <View ref={contactSpot} collapsable={false}>
            {row('contact')}
          </View>
        </Group>
      )}

      {donateUrl && (
        <View ref={donateSpot} collapsable={false}>
          <Card style={{ padding: 0 }}>
            <Row
              label="Donate"
              icon="heart"
              external
              onPress={() => {
                found('donate');
                Linking.openURL(donateUrl).catch(() => {});
              }}
            />
          </Card>
        </View>
      )}

      {user && (
        <Card style={{ padding: 0 }}>
          <Row label={PAGE_TITLES.delete} danger onPress={() => onOpen('delete')} />
        </Card>
      )}

      {on && (
        <OnTop>
          <Coachmarks
            steps={on.tips.map((tip) => marks[tip])}
            at={on.at}
            onAt={(at) => setTour({ ...on, at })}
            // All of them, with the first: none comes back, wherever it's left.
            onShow={() => markTipSeen(...on.tips)}
            onEnd={endTour}
            scroller={{ ...scroller, covered: insets.bottom }}
            // Long enough to see the page first.
            delay={300}
            label="Help and feedback"
          />
        </OnTop>
      )}
    </Screen>
  );
}

const currencyNames = (uses: readonly string[]) => uses.map(currencyName).join(' · ');

/** A labelled card of rows, with a line between each. */
function Group({ label, children }: { label: string; children: React.ReactNode }) {
  const items = React.Children.toArray(children).filter(Boolean);
  if (items.length === 0) return null;
  return (
    <View>
      <SectionLabel>{label}</SectionLabel>
      <Card style={{ padding: 0 }}>
        {items.map((child, i) => (
          <View key={i}>
            {i > 0 && <Divider />}
            {child}
          </View>
        ))}
      </Card>
    </View>
  );
}

/** One setting: its name, where it stands, and a chevron to its page (an arrow out, for a link). `icon` goes before the name. */
function Row({
  label,
  icon,
  value,
  onPress,
  danger,
  external,
}: {
  label: string;
  icon?: GlyphName;
  value?: string;
  onPress: () => void;
  danger?: boolean;
  external?: boolean;
}) {
  const color = useColors();
  const s = useStyles();
  return (
    <Pressable
      onPress={() => {
        analytics.tap(label, { control: 'row' });
        onPress();
      }}
      accessibilityRole={external ? 'link' : 'button'}
      accessibilityLabel={value ? `${label}, ${value}` : label}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: color.surfaceSunken }]}
    >
      {icon && <Glyph name={icon} ink={color.accent} size={20} />}
      <Text style={[s.rowLabel, danger && { color: color.danger }]}>{label}</Text>
      {/* Takes the space between, so the chevron sits at the end with or without a value. */}
      <Text style={s.rowValue} numberOfLines={1}>
        {value ?? ''}
      </Text>
      {!danger && <Glyph name={external ? 'share' : 'chevronRight'} ink={color.inkFaint} size={16} weight={2.2} />}
    </Pressable>
  );
}

const useStyles = makeStyles((color) => ({
  me: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  name: { ...type.title, fontSize: 22, color: color.ink },
  meta: { ...type.caption, color: color.inkFaint, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 50, paddingHorizontal: space.lg },
  rowLabel: { ...type.body, color: color.ink, flexShrink: 0 },
  rowValue: { ...type.body, color: color.inkFaint, flex: 1, textAlign: 'right' },
  label: { ...type.body, color: color.ink },
  appearance: { gap: space.sm, padding: space.lg },
}));

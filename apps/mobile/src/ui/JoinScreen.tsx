/**
 * Joining a group with its link: arrive on /join/<token>, which is where Join
 * on the group page leads, or paste the link, or scan the QR code that shows it,
 * on a phone that can (bill/useBillScan.tsx). See which group it is, say
 * which of the people in it you are, and you're in. A group that approves
 * joins (Group.approveJoins) makes that an ask: someone already in the group
 * lets you in, and until then you're on the groups list, waiting, with a
 * code they may ask you for (WaitingToJoin).
 *
 * Once in, you are that member, with the balance already on that name, and
 * can see and add to everything in the group. The screen says so under the
 * list. Join stays at the bottom of the screen once someone is picked, so a
 * long list never hides it.
 *
 * Someone with no account on this device is asked what they're called first,
 * as the first screen asks (JoinAsNewScreen). That's their own name, and the
 * account's. Who they are in the group is picked after it, and is the group's:
 * the two can differ, and neither changes the other.
 *
 * Nobody on the list types who they are. The group already has a row for each
 * person, so the page lists them all and the person picks one. Someone who
 * has joined can be picked like anyone else: that is how one person is in the
 * group from a second phone or browser, and how someone gets back in after
 * losing the one they joined with. Both devices are then that member. The
 * screen says so when such a name is picked. Someone the group hasn't listed
 * taps + and joins as a new member, under their own name unless they give
 * another.
 *
 * What two friends share outside every group (Group.pair) is joined here too,
 * and isn't called a group. It's between the two of them, so there's no + for
 * anyone else. The page doesn't start on the one who has still to join: the
 * link is also how the other gets it on a second device, and one tap would
 * make them their friend. What joining lets them see goes unsaid: it's only
 * what's between them already. It never approves joins: the server won't have
 * it turned on.
 *
 * Someone already in the group is one of these people on this device already.
 * For them the link just opens the group.
 *
 * Someone new isn't asked which currencies they use, as the first screen
 * asks: they start on the one the group is kept in, alone, and can change
 * that under Account (currencyPrefs onlyIn).
 *
 * The list is read ahead by whatever led here (the group's page, the link
 * arriving), so the screen opens on it and not on a loading state, and asks
 * again behind it (reads.ts). Once they've joined, the group they're about to
 * be shown is read before the screen hands over, for no longer than
 * JOINED_WAIT_MS: the group then opens whole.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { SattleError, parseGroupLinkToken, type JoinAs, type JoinView } from '@sattle/core';
import { writeToken } from '../account/tokenStore';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { useInviteScan } from '../bill/useBillScan';
import { createAccount } from '../client/ApiClient';
import type { AppData } from '../data/AppData';
import { JOIN_HEAD_MS, readNow, reads, recent, warm } from '../data/reads';
import { useAppData } from '../data/useAppData';
import { onlyIn } from '../prefs/currencyPrefs';
import { chooseCurrencies } from '../prefs/useCurrencyPrefs';
import { API_URL, buildClient, useActionKeys, useAsync, useClient, useRead } from '../react/SattleProvider';
import { FirstRunScreen, NameQuestion } from './FirstRunScreen';
import { Avatar, Button, Card, Divider, ErrorState, Glyph, Loading, Screen, SectionLabel } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';
import { useUnsaved } from './unsaved';

/** The header of the screen that something is on. */
type Frame = Pick<React.ComponentProps<typeof Screen>, 'title' | 'subtitle' | 'onBack'>;

/**
 * How long Join stays busy, once they're in, for the group to be read before
 * it's shown. Past it the group's screen opens anyway and reads for itself.
 */
const JOINED_WAIT_MS = 2500;

/** They joined, or asked to: what was read of the link before isn't so now, with them on the list and in the group. */
function joinedWith(appData: AppData, token: string): void {
  appData.forget(reads.joinedGroup(token).key);
  appData.forget(reads.joinView(token).key);
}

export interface JoinScreenProps {
  /** From the link. Without one, the screen asks for the link first. */
  token?: string;
  onBack: () => void;
  /** They've asked. Someone in the group still has to let them in. */
  onAsked: () => void;
  /** They're in: the group opens. */
  onJoined: (groupId: string) => void;
  /** The link is for a group they're already in: there is nothing to ask, so the group opens. */
  onAlreadyIn: (groupId: string) => void;
}

/** For someone who already has an account on this device. */
export function JoinScreen({ token, onBack, onAsked, onJoined, onAlreadyIn }: JoinScreenProps) {
  useScreenView('Join', { fromLink: token !== undefined });
  const client = useClient();
  const appData = useAppData();
  // A retry after a lost response replays the join instead of finding the name taken.
  const keys = useActionKeys();
  const [active, setActive] = useState(token ?? null);
  // What they're already called, for the name field if they add themselves.
  const me = useAsync(() => client.getCurrentUser(), [client]);
  /**
   * The link they've been found not to be in the group of, so the page can ask who they are.
   * Found so a moment ago, by the group's page they came from: asked who they are at once. It's
   * checked again below all the same, and the group opens if it turns out they're in it.
   */
  const [outside, setOutside] = useState<string | null>(() =>
    token && recent(appData, reads.joinedGroup(token), JOIN_HEAD_MS)?.value === null ? token : null
  );

  // The link is the one in the group's chat, so the people in the group tap it too. Not being
  // able to tell is no reason to stop anyone joining, so a failure reads as not being in it.
  useEffect(() => {
    if (!active) return;
    let live = true;
    // Who the link offers to join as is what's shown next: asked for alongside, not after.
    void warm(appData, client, reads.joinView(active), JOIN_HEAD_MS);
    readNow(appData, client, reads.joinedGroup(active)).then(
      (group) => {
        if (!live) return;
        if (group) onAlreadyIn(group.id);
        else setOutside(active);
      },
      () => live && setOutside(active)
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, appData, active]);

  // What two friends share isn't called a group. Whether it's that is known once the link has been
  // read, which the page that led here has usually done.
  const frame = (view?: JoinView) => ({ title: view?.pair ? 'Join' : 'Join a group', onBack });
  return active && outside === active ? (
    <WhoAreYou
      frame={frame}
      token={active}
      suggestedName={me.data?.displayName}
      join={async (as, _name, atOnce) => {
        const input = { token: active, as };
        if (atOnce) {
          const member = await keys.run('join', input, (k) => client.join(input.token, input.as, k));
          joinedWith(appData, active);
          // The group they're about to be shown, read while Join is still busy.
          await appData.syncWithin(JOINED_WAIT_MS, [member.groupId]);
          onJoined(member.groupId);
        } else {
          await keys.run('ask-to-join', input, (k) => client.askToJoin(input.token, input.as, k));
          joinedWith(appData, active);
          // Their request, for the groups list they're about to be shown.
          await appData.syncWithin(JOINED_WAIT_MS);
          onAsked();
        }
      }}
      otherwise={{ label: 'Use a different link', onPress: () => setActive(null) }}
    />
  ) : active ? (
    <Screen {...frame(recent(appData, reads.joinView(active), JOIN_HEAD_MS)?.value)}>
      <Loading lines={3} />
    </Screen>
  ) : (
    <WhichLink frame={frame()} onToken={setActive} />
  );
}

/**
 * For someone who came to join with no account on this device. They say what
 * they're called, then who they are in the group, and Join makes the account,
 * under their own name, and joins with it. A link that's no use says so
 * without asking them anything.
 */
export function JoinAsNewScreen({
  token,
  onJoined,
  onSkip,
}: {
  token: string;
  /**
   * `accountToken` is the new account's, already saved on this device. They're in the group, or
   * their request is waiting. What it returns is waited for with Join still busy: the app
   * reading their groups before it opens on them.
   */
  onJoined: (accountToken: string) => void | Promise<void>;
  /** The link is no use to them, and they have no account yet. They start the app without it. */
  onSkip: () => void;
}) {
  const [name, setName] = useState('');
  const [named, setNamed] = useState(false);
  // The account made for a join that hasn't gone through yet, and what it's called. It's theirs
  // whoever they end up joining as, so another try uses it.
  const made = useRef<{ token: string; name: string } | null>(null);
  const keys = useActionKeys();
  // Read while they say their name, so the list is there when they go on.
  const link = useRead(reads.joinView(token), { maxAge: JOIN_HEAD_MS });
  const dead = link.error instanceof SattleError && link.error.code !== 'network';
  const asking = !named && !dead;
  useScreenView('Join as new', { step: asking ? 'name' : 'who' });

  if (asking) return <YourName name={name} onChange={setName} onNext={() => setNamed(true)} />;

  return (
    <WhoAreYou
      // Another link starts its answers over. This screen stays, and with it the account in `made`.
      key={token}
      // Not back while Join is on its way: another try would make another account.
      frame={(_view, joining) => ({
        title: 'Sattle',
        subtitle: 'Split bills with friends. Only one of you needs the app.',
        onBack: named
          ? () => {
              if (!joining) setNamed(false);
            }
          : undefined,
      })}
      token={token}
      aboutAccount="No email, phone or password: your account lives on this device. Save your sign-in key from Account to use it anywhere else."
      suggestedName={name.trim()}
      join={async (as, _name, atOnce, currency) => {
        const own = name.trim();
        if (!made.current) {
          const account = await createAccount(API_URL, own);
          await writeToken(account.token);
          made.current = { token: account.token, name: own };
        }
        const accountToken = made.current.token;
        const input = { token, as };
        const client = buildClient(accountToken);
        // They went back and put it right after a try that didn't go through.
        if (made.current.name !== own) {
          await client.setMyName(own);
          made.current.name = own;
        }
        await keys.run<unknown>(atOnce ? 'join' : 'ask-to-join', input, (k) =>
          atOnce ? client.join(input.token, input.as, k) : client.askToJoin(input.token, input.as, k)
        );
        // What the group is kept in is what they use, until they say otherwise under Account.
        const prefs = onlyIn(currency);
        if (prefs) chooseCurrencies(prefs);
        await onJoined(accountToken);
      }}
      otherwise={{
        label: 'Start without it',
        onPress: () => (made.current ? onJoined(made.current.token) : onSkip()),
      }}
    />
  );
}

/** What they're called, asked as the first screen asks it, before who they are in the group. */
function YourName({ name, onChange, onNext }: { name: string; onChange: (name: string) => void; onNext: () => void }) {
  const trimmed = name.trim();
  const next = () => {
    if (trimmed) onNext();
  };
  return (
    <FirstRunScreen
      footer={
        <Button
          label={trimmed ? `Continue as ${trimmed}` : 'Continue'}
          // The label holds their name, which doesn't belong in the usage record.
          track="Continue"
          variant="primary"
          disabled={!trimmed}
          onPress={next}
        />
      }
    >
      <NameQuestion name={name} onChange={onChange} onSubmit={next} />
    </FirstRunScreen>
  );
}

/** For someone with an account who came without a link: it's pasted, or scanned off someone's phone. */
function WhichLink({ frame, onToken }: { frame: Frame; onToken: (token: string) => void }) {
  const color = useColors();
  const s = useStyles();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  useUnsaved(Boolean(draft.trim()));
  const scan = useInviteScan(({ token }) => onToken(token));
  // Android has no modal views: while a popup is up, the page is out of a screen reader's reach.
  const under = scan.popup && Platform.OS === 'android' ? 'no-hide-descendants' : 'auto';

  const submit = () => {
    const token = parseGroupLinkToken(draft);
    if (token) onToken(token);
    else setError('That doesn’t look like a group link.');
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }} importantForAccessibility={under}>
        <Screen {...frame}>
          <Card style={{ gap: space.sm }}>
            <Text style={s.label}>Paste the group link you were sent{scan.camera ? ', or scan its QR code' : ''}.</Text>
            <View style={s.linkRow}>
              <TextInput
                style={[s.input, { flex: 1 }, error !== null && { borderColor: color.danger }]}
                value={draft}
                onChangeText={(text) => {
                  setDraft(text);
                  setError(null);
                }}
                onSubmitEditing={submit}
                returnKeyType="done"
                placeholder="https://…/g/…"
                placeholderTextColor={color.inkFaint}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
              />
              {scan.camera && (
                <Glyph name="camera" label="Scan QR code" weight={1.8} ink={color.accent} onPress={scan.camera.onPress} />
              )}
            </View>
            {error && <Text style={s.error}>{error}</Text>}
          </Card>
          <Button label="Continue" variant="primary" disabled={!draft.trim()} onPress={submit} />
        </Screen>
      </View>
      {scan.popup}
    </View>
  );
}

/** The row that isn't anyone on the list. Refs are base64url or the mock's, so this is never one. */
const NEW = '+';

/**
 * Which group it is, the people in it, and Join. Anyone on the list can be
 * picked, whether or not someone has joined as them. Someone who isn't any of
 * them taps + and is added under a name of their own, except in what two
 * friends share, which nobody else is in. `join` does the joining and leaves the screen; if
 * it throws, the message is shown and the list is read again, since the group
 * may have started approving joins, or the person may have been removed. A
 * group that stopped approving since is found on the tap: they join instead
 * of asking.
 *
 * It draws the screen around it, so Join can sit in the screen's footer.
 */
function WhoAreYou({
  frame,
  token,
  aboutAccount,
  suggestedName,
  join,
  otherwise,
}: {
  /** By what the link is for, not known until it has been read, and whether Join is on its way. */
  frame: (view?: JoinView, joining?: boolean) => Frame;
  token: string;
  /** Said under the list: for someone whose account this tap makes. */
  aboutAccount?: string;
  /** What someone adding themselves is already called, if they have an account. */
  suggestedName?: string;
  /**
   * `name` is what they will be called in the group: the member's, or the one
   * they typed. `atOnce`: the tap makes them a member, with nobody to say yes;
   * otherwise it asks. Off for a group that approves joins. `currency` is
   * what the group is kept in.
   */
  join: (as: JoinAs, name: string, atOnce: boolean, currency: string) => Promise<void>;
  /** The way on when this link can't be used. */
  otherwise: { label: string; onPress: () => void };
}) {
  const color = useColors();
  const s = useStyles();
  const client = useClient();
  // Read ahead by the screen that led here, when one did: the list is there as this opens. It's
  // asked for again behind that, and a link turned off since shows as that.
  const { data, loading, error, reload, refresh } = useRead(reads.joinView(token), { maxAge: JOIN_HEAD_MS });
  const [picked, setPicked] = useState<string | null>(null);
  // Null until they type, so a name that arrives late still fills the field.
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const head = frame(data, busy);

  if (loading) {
    return (
      <Screen {...head}>
        <Loading lines={3} />
      </Screen>
    );
  }

  if (error || !data) {
    // Only a network failure is worth retrying; a dead link stays dead.
    const retry = error instanceof SattleError && error.code === 'network' ? reload : undefined;
    return (
      <Screen {...head}>
        <ErrorState message={error?.message ?? 'Couldn’t open this link.'} error={error} onRetry={retry} />
        <Button label={otherwise.label} onPress={otherwise.onPress} />
      </Screen>
    );
  }

  const { pair } = data;
  const listed = data.members.length;
  // With nobody on the list at all, adding yourself is the only thing to do.
  const adding = !pair && (picked === NEW || listed === 0);
  const member = adding ? null : (data.members.find((m) => m.ref === picked) ?? null);
  const atOnce = !data.approveJoins;
  const draft = typed ?? suggestedName ?? '';
  const name = adding ? draft.trim() : (member?.name ?? '');

  const submit = async () => {
    if (!name || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      // The page was read when it opened, and the group may have stopped approving joins since.
      // Asking then would leave them waiting on a yes nobody has to give, so they join instead.
      const now = atOnce || !(await client.getJoinView(token)).approveJoins;
      await join(member ? { ref: member.ref } : { displayName: name }, name, now, data.currency);
    } catch (e) {
      // The choice stays. After a dropped connection the retry is one tap, with the name still
      // in the field, and it sends the same request again, so one that went through is answered
      // as it was. Anything else reads the list again: the group may now approve joins, or the
      // person picked may have been removed.
      setFailed(e instanceof Error ? e.message : 'Couldn’t join. Try again.');
      setBusy(false);
      if (!(e instanceof SattleError && e.code === 'network')) refresh();
    }
  };

  // Once they've picked a row, Join stays at the bottom of the screen, however long the list is
  // and wherever it's scrolled to. Before that there's nothing to join as, so there's no button.
  // A row picked and then gone from the list, because that person was removed, keeps it: the
  // failure that found them gone is said there.
  const footer =
    picked !== null || adding ? (
      <View style={{ gap: space.md }}>
        {failed && <ErrorState message={failed} />}
        <Button
          label={atOnce ? (name ? `Join as ${name}` : 'Join') : name ? `Ask to join as ${name}` : 'Ask to join'}
          // Only pressable once there's a name.
          track={atOnce ? 'Join as them' : 'Ask to join as them'}
          variant="primary"
          busy={busy}
          disabled={!name}
          onPress={submit}
        />
      </View>
    ) : undefined;

  return (
    <Screen {...head} footer={footer}>
      <Card style={{ gap: space.xs }}>
        <Text style={s.label}>{atOnce ? 'You’re joining' : 'You’re asking to join'}</Text>
        <Text style={s.group}>{data.groupName}</Text>
      </Card>

      <View>
        <SectionLabel>Who are you?</SectionLabel>
        <Card style={{ padding: 0 }}>
          {data.members.map((m, i) => {
            const on = m.ref === member?.ref;
            return (
              <View key={m.ref}>
                {i > 0 && <Divider />}
                <Pressable
                  onPress={() => {
                    analytics.tap('Pick name', { control: 'radio', joined: Boolean(m.joined) });
                    setPicked(m.ref);
                  }}
                  disabled={busy}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  // A browser is told separately: react-native-web doesn't read accessibilityState.
                  aria-checked={on}
                  style={({ pressed }) => [
                    s.row,
                    i === 0 && s.rowFirst,
                    // With no + after it, the last name is the end of the card.
                    pair && i === listed - 1 && s.rowLast,
                    (on || pressed) && s.rowOn,
                  ]}
                >
                  <Avatar name={m.name} dim={!on} />
                  <Text style={s.name}>{m.name}</Text>
                  <View style={[s.radio, on && s.radioOn]}>{on && <View style={s.radioDot} />}</View>
                </Pressable>
              </View>
            );
          })}
          {!pair && (
            <>
              {listed > 0 && <Divider />}
              <Pressable
                onPress={() => {
                  analytics.tap('Add myself', { control: 'radio' });
                  setPicked(NEW);
                }}
                disabled={busy}
                accessibilityRole="radio"
                accessibilityState={{ selected: adding }}
                aria-checked={adding}
                style={({ pressed }) => [
                  s.row,
                  listed === 0 && s.rowFirst,
                  !adding && s.rowLast,
                  (adding || pressed) && s.rowOn,
                ]}
              >
                <View style={[s.plus, adding && { backgroundColor: color.surface }]}>
                  <Text style={s.plusText}>+</Text>
                </View>
                <Text style={s.name}>{listed === 0 ? 'Add yourself' : 'I’m not on this list'}</Text>
                <View style={[s.radio, adding && s.radioOn]}>{adding && <View style={s.radioDot} />}</View>
              </Pressable>
            </>
          )}
          {adding && (
            <View style={[s.adding, s.rowLast]}>
              <TextInput
                style={s.input}
                value={draft}
                onChangeText={setTyped}
                onSubmitEditing={submit}
                returnKeyType="done"
                placeholder="Your name"
                placeholderTextColor={color.inkFaint}
                maxLength={40}
                // Done joins at once, so what goes is what they typed and saw.
                autoCapitalize="words"
                autoCorrect={false}
                editable={!busy}
                autoFocus
              />
            </View>
          )}
        </Card>
        {/* Between two friends, all that needs saying is that someone is that name already. */}
        {(!pair || member?.joined) && (
          <Text style={s.hint}>
            {adding
              ? 'You’ll be added to the group as a new member, with nothing owed either way.'
              : member?.joined
                ? `${member.name} has already joined on another device. You’ll be ${member.name} here too, with the same balance, and both devices stay in.`
                : member
                  ? 'You’ll take over that name as it is, with the balance already on it.'
                  : 'Pick who you are in this group.'}
          </Text>
        )}
      </View>

      {/* What joining lets them see needs no saying between two friends. */}
      {pair ? (
        aboutAccount && <Text style={s.note}>{aboutAccount}</Text>
      ) : (
        <Text style={s.note}>
          {atOnce
            ? 'You’re in as soon as you tap Join, and can see everything in the group and add to it.'
            : 'Someone in the group lets you in. Then you can see everything in it and add to it.'}
          {aboutAccount ? ` ${aboutAccount}` : ''}
        </Text>
      )}
    </Screen>
  );
}

const useStyles = makeStyles((color) => ({
  label: { ...type.label, color: color.inkMuted },
  group: { ...type.display, color: color.ink },
  hint: { ...type.caption, color: color.inkFaint, lineHeight: 18, marginTop: space.sm },
  note: { ...type.caption, color: color.inkFaint, lineHeight: 18 },
  error: { ...type.caption, color: color.danger },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  // The card's corners are rounded and it doesn't clip, so the rows at its ends are too.
  rowFirst: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  rowLast: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg },
  rowOn: { backgroundColor: color.accentWash },
  // The same circle an avatar is, for the row that has no name yet.
  plus: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: color.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusText: { ...type.heading, color: color.accent },
  adding: { backgroundColor: color.accentWash, paddingHorizontal: space.lg, paddingBottom: space.lg },
  name: { ...type.body, flex: 1, fontWeight: '500', color: color.ink },
  radio: {
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: color.lineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: color.accent },
  radioDot: { width: 10, height: 10, borderRadius: radius.pill, backgroundColor: color.accent },
  // The camera's own room to be tapped reaches the card's edge, so the icon lines up with the field's end.
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginRight: -space.sm },
  input: {
    height: 46,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    ...type.body,
    color: color.ink,
    backgroundColor: color.paper,
  },
}));

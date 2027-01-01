/**
 * Managing a group: its name, whether it simplifies its debts, its link, who
 * gets in by it, its backup, who the user is in it (NotYou), leaving it,
 * deleting it.
 * Who else is in it is on the group screen, under Add people. The backup is on
 * Nostr, so it's only shown to someone who uses bitcoin (showsNostr); it is
 * made all the same.
 *
 * Everything here follows one rule, the server's (groupRules.ts): nobody can
 * undo what someone else is owed. So a group is deleted only by whoever made
 * it, once it's settled, and everyone else takes themselves out, once they are.
 *
 * The screen says little until asked. What a thing is sits behind Learn more;
 * what an action leaves behind is said between the first tap and the second.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, Share, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import {
  accountsOf,
  canDeleteGroup,
  groupDebts,
  groupLinkPath,
  isHeldBy,
  isInProgress,
  isSettledUp,
  type GroupLink,
  type UpiOnGroupLink,
} from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import type { AppData } from '../data/AppData';
import { reads } from '../data/reads';
import { KEEP_CURRENT_MS, useAppData, useFirstLoad, useKeepCurrent, useView } from '../data/useAppData';
import { snapshotOf, withGroup, withoutGroup } from '../data/views';
import { useShowsNostr } from '../prefs/useCurrencyPrefs';
import { useActionKeys, useClient, useRead } from '../react/SattleProvider';
import { APP_URL } from '../react/useSettleFlow';
import {
  Badge,
  Button,
  Card,
  ConfirmButton,
  Divider,
  ErrorState,
  LearnMore,
  Loading,
  Screen,
  SectionLabel,
} from './primitives';
import { siriAvailable } from '../siri/siri';
import { DefaultGroupSwitch } from './DefaultGroup';
import { NotYou } from './NotYou';
import { SimplifyDebtsSwitch } from './SimplifyDebts';
import { makeStyles, radius, space, type, useColors } from './theme';
import { useUnsaved } from './unsaved';

export interface GroupSettingsScreenProps {
  groupId: string;
  /** Something the app was opened for is being asked, over the page. A sheet of the page's own would hide it. */
  asked?: boolean;
  onBack: () => void;
  /** The user left the group, or it was deleted: there's nothing to go back to. */
  onGone: () => void;
  /** Reads the group back from Nostr with its backup key, as someone would without Sattle. Absent: no button. */
  onReadBack?: (backupKey: string) => void;
}

interface Settings {
  name: string;
  /** Who the user is in it. */
  memberId: string | undefined;
  simplifyDebts: boolean;
  /** People with an account, the user included. */
  accounts: number;
  settled: boolean;
  /** Whether the user may delete the group: they made it, or theirs is the only account in it (canDeleteGroup). */
  canDelete: boolean;
  /** The name of whoever made the group. Null once they have left it. */
  creator: string | null;
  /** The user made the group, so leaving it leaves nobody who can delete it until one account is left. */
  madeByMe: boolean;
  /** Nothing the user owes here and nothing owed to them, or they stay in on another device: the server lets them leave. */
  canLeave: boolean;
  /** A payment in the group hasn't finished. The server won't delete the group until it has. */
  paying: boolean;
  /** The group's link, if someone has made one. */
  link: GroupLink | null;
  /** Group.approveJoins: whether the link lets people in, or lets them ask. */
  approveJoins: boolean;
  /**
   * Whether that link may show the user's UPI ID. Null when they have none.
   */
  linkUpi: UpiOnGroupLink | null;
}

export function GroupSettingsScreen({ groupId, asked, onBack, onGone, onReadBack }: GroupSettingsScreenProps) {
  useScreenView('Manage group', { groupId });
  const s = useStyles();
  const client = useClient();
  const keys = useActionKeys();

  const appData = useAppData();
  const view = useView();
  const first = useFirstLoad();
  const nostr = useShowsNostr();
  const snap = snapshotOf(view, groupId);
  // Kept current as the group's screen is: a payment finishing decides whether it can be deleted.
  useKeepCurrent(KEEP_CURRENT_MS, groupId);
  // The group's link is a key to it, so it's kept in memory only, never on the device. Both reads
  // open on what was read last: by this screen, or by the group's screen, which reads them ahead
  // so this one is whole as it opens. The rest of the screen doesn't wait for them either way.
  const linkRead = useRead(reads.groupLink(groupId));
  const linkUpiRead = useRead(reads.upiOnGroupLink(groupId));

  // Everything else is what the app already has (AppData): the screen is up at once.
  const data = useMemo((): Omit<Settings, 'link' | 'linkUpi'> | undefined => {
    if (!snap) return undefined;
    const { group, members, expenses, settlements } = snap;
    const debts = groupDebts(group, expenses, settlements);
    const userId = view?.user.id ?? '';
    const me = members.find((m) => isHeldBy(m, userId));
    return {
      name: group.name,
      memberId: me?.id,
      simplifyDebts: group.simplifyDebts,
      // One account for each device anyone has joined from.
      accounts: members.reduce((n, m) => n + accountsOf(m).length, 0),
      settled: debts.length === 0,
      canDelete: canDeleteGroup(group, members, userId),
      creator: members.find((m) => m.id === group.createdByMemberId)?.displayName ?? null,
      madeByMe: Boolean(me) && me!.id === group.createdByMemberId,
      // One device of several going isn't the person leaving, so it isn't held to being settled up.
      canLeave: !me || accountsOf(me).length > 1 || isSettledUp(debts, me.id),
      paying: settlements.some(isInProgress),
      approveJoins: group.approveJoins,
    };
  }, [snap, view?.user.id]);
  const upiShown = Boolean(snap && view?.upiProfile.upiId);
  // Whether their UPI ID shows on the link is the choice of who they are in the group, so once that's
  // somebody else (NotYou) it's read again.
  const memberId = data?.memberId;
  const readAs = useRef(memberId);
  const { reload: readUpiAgain } = linkUpiRead;
  useEffect(() => {
    if (readAs.current && memberId && memberId !== readAs.current) readUpiAgain();
    readAs.current = memberId;
  }, [memberId, readUpiAgain]);
  const refresh = () => void appData.sync();

  if (!data) {
    return (
      <Screen title="Manage group" onBack={onBack}>
        {first.waiting ? (
          <Loading lines={3} />
        ) : (
          <ErrorState
            message={first.error?.message ?? 'That group doesn’t exist.'}
            error={first.error}
            onRetry={first.retry}
          />
        )}
      </Screen>
    );
  }
  const linkReady = linkRead.data !== undefined && (!upiShown || linkUpiRead.data !== undefined || linkUpiRead.error);

  const alone = data.accounts <= 1;

  return (
    <Screen title="Manage group" subtitle={data.name} onBack={onBack}>
      <Rename groupId={groupId} name={data.name} onRenamed={refresh} />

      <SettlingUp groupId={groupId} simplifyDebts={data.simplifyDebts} paying={data.paying} onChanged={refresh} />

      {siriAvailable && <DefaultGroupSwitch groupId={groupId} />}

      {linkReady ? (
        <GroupLinkSection
          groupId={groupId}
          memberId={memberId}
          link={linkRead.data ?? null}
          // Reading it again once they were somebody else (above) may have failed. What's here is then
          // still the old name's choice, and not what the link does now.
          upi={upiShown && !linkUpiRead.error ? (linkUpiRead.data ?? null) : null}
        />
      ) : linkRead.error ? (
        <View>
          <SectionLabel>Group link</SectionLabel>
          <ErrorState message={linkRead.error.message} error={linkRead.error} onRetry={linkRead.reload} />
        </View>
      ) : (
        <View>
          <SectionLabel>Group link</SectionLabel>
          <Loading lines={2} />
        </View>
      )}

      <Joining groupId={groupId} approveJoins={data.approveJoins} />

      {nostr && <LedgerBackupSection groupId={groupId} onReadBack={onReadBack} />}

      <NotYou groupId={groupId} asked={asked} />

      <View>
        <SectionLabel>Leave</SectionLabel>
        <Card style={{ gap: space.md }}>
          {alone ? (
            <Text style={s.body}>Only you have an account here, so delete the group instead.</Text>
          ) : !data.canLeave ? (
            <>
              <Text style={s.body}>Settle up before you leave.</Text>
              <LearnMore>
                You can leave once you owe nothing in this group and nothing is owed to you, so that leaving can’t
                leave a debt behind.
              </LearnMore>
            </>
          ) : (
            <>
              <ConfirmButton
                label="Leave this group"
                confirmLabel="Yes, leave"
                confirmHint={
                  data.madeByMe
                    ? 'You made this group. Once you leave, only the last person in it can delete it.'
                    : 'You’ll stop seeing this group.'
                }
                onConfirm={async () => {
                  await keys.run('leave', { groupId }, (k) => client.leaveGroup(groupId, k));
                  forgetGroup(appData, groupId);
                  onGone();
                }}
              />
              <LearnMore>
                You stop seeing this group. Your name and history stay in it, and the group’s link brings you back.
              </LearnMore>
            </>
          )}
        </Card>
      </View>

      <View>
        <SectionLabel>Delete</SectionLabel>
        <Card style={{ gap: space.md }}>
          {!data.canDelete ? (
            <Text style={s.body}>
              {data.creator
                ? `Only ${data.creator} can delete this group, because they made it.`
                : 'Whoever made this group has left it, so it can be deleted only by the last person in it.'}
            </Text>
          ) : data.paying ? (
            <Text style={s.body}>A payment is still in progress. Delete the group once it has finished.</Text>
          ) : data.settled ? (
            <ConfirmButton
              label="Delete this group"
              confirmLabel="Yes, delete it for everyone"
              confirmHint="Everything in it goes, for everyone. This can’t be undone."
              onConfirm={async () => {
                await keys.run('delete-group', { groupId }, (k) => client.deleteGroup(groupId, k));
                forgetGroup(appData, groupId);
                onGone();
              }}
            />
          ) : (
            <>
              <Text style={s.body}>Settle up first.</Text>
              <LearnMore>
                A group can only be deleted once nothing is owed in it, so that deleting it can’t erase a debt.
              </LearnMore>
            </>
          )}
        </Card>
      </View>
    </Screen>
  );
}

/**
 * Whether the group simplifies its debts. It changes who owes whom for
 * everyone, so it waits while a payment is under way, as the server does
 * (checkDebtsCanChange). A UPI payment that hasn't been confirmed holds it
 * too, but only the two people in it can see that here, so the server's
 * refusal says so.
 */
function SettlingUp({
  groupId,
  simplifyDebts: loaded,
  paying,
  onChanged,
}: {
  groupId: string;
  simplifyDebts: boolean;
  paying: boolean;
  /** Whether anything is owed can change with it, and Delete depends on that. */
  onChanged: () => void;
}) {
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  // Kept here once loaded, so the switch stays where it was put while the rest is read again,
  // and moved to whatever is read next: someone else in the group may have changed it.
  const [on, setOn] = useState(loaded);
  useEffect(() => setOn(loaded), [loaded]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const group = await keys.run('simplify-debts', { groupId, on: next }, (k) =>
        client.setSimplifyDebts(groupId, next, k)
      );
      setOn(group.simplifyDebts);
      appData.known((v) => withGroup(v, groupId, (g) => ({ ...g, group: { ...g.group, simplifyDebts: group.simplifyDebts } })), groupId);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t change that. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <SectionLabel>Settling up</SectionLabel>
      <Card style={{ gap: space.sm }}>
        <SimplifyDebtsSwitch value={on} onChange={change} disabled={busy || paying} />
        {paying && <Text style={s.caption}>A payment is still in progress. Change this once it has finished.</Text>}
        {error && <Text style={s.error}>{error}</Text>}
      </Card>
    </View>
  );
}

/**
 * The group's one link, which Add people on the group screen hands out.
 * Whoever holds it sees the spends and who owes whom and can pay a debt, with
 * no app and no account, and can join, or ask to (Joining, below). This is
 * where it is replaced or turned off: that is how a link that went to the
 * wrong place is taken back.
 *
 * Someone with a UPI ID also chooses here whether this group's link may show
 * it. Account holds that choice for all their groups, on from the start; this
 * is the same choice for this group alone, and it wins.
 */
function GroupLinkSection({
  groupId,
  memberId,
  link: loaded,
  upi: loadedUpi,
}: {
  groupId: string;
  /** Who the user is in the group. What they choose about their UPI ID here is that member's. */
  memberId: string | undefined;
  link: GroupLink | null;
  upi: UpiOnGroupLink | null;
}) {
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  // Kept here once loaded, so replacing it or turning it off doesn't blank the screen to read it all again,
  // and moved to whatever is read next: the screen opens on the last read, and someone may have made a
  // link since, from Add people or on another phone.
  const [link, setLinkHere] = useState(loaded);
  const [upi, setUpiHere] = useState(loadedUpi);
  // Once it's been changed here, that's newer than any read still on its way.
  const changedHere = useRef({ link: false, upi: false });
  // Until they turn out to be somebody else (NotYou): the choice made here was the other name's, and
  // still showing it could say their UPI ID is off the link when it's on it.
  useEffect(() => {
    changedHere.current.upi = false;
  }, [memberId]);
  useEffect(() => {
    if (!changedHere.current.link) setLinkHere(loaded);
  }, [loaded]);
  useEffect(() => {
    if (!changedHere.current.upi) setUpiHere(loadedUpi);
  }, [loadedUpi]);
  // And in what the screen opens on next time, so it never opens on a link that was replaced.
  const setLink = (next: GroupLink | null) => {
    changedHere.current.link = true;
    setLinkHere(next);
    appData.remember(reads.groupLink(groupId).key, next);
  };
  const setUpi = (next: UpiOnGroupLink) => {
    changedHere.current.upi = true;
    setUpiHere(next);
    appData.remember(reads.upiOnGroupLink(groupId).key, next, true);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chooseUpi = async (on: boolean | null) => {
    setBusy(true);
    setError(null);
    try {
      setUpi(await client.setUpiOnGroupLink(groupId, on));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t change that. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <SectionLabel>Group link</SectionLabel>
      <Card style={{ gap: space.md }}>
        {link ? (
          <>
            <Text style={s.url} selectable numberOfLines={1}>
              {`${APP_URL}${groupLinkPath(link.token)}`}
            </Text>
            <LearnMore>
              Anyone holding this link can see the group’s spends and who owes what, and pay a debt, with no app.
              They can’t change anything. They can join the group, or ask to, as Joining below says.
            </LearnMore>
            <ConfirmButton
              label="Make a new link"
              confirmLabel="Yes, replace the link"
              confirmHint="The old one stops working for everyone who has it."
              onConfirm={async () => {
                setLink(await keys.run('replace-link', { groupId, old: link.token }, (k) => client.createGroupLink(groupId, k)));
              }}
            />
            <ConfirmButton
              label="Turn off the link"
              confirmLabel="Yes, turn it off"
              confirmHint="Nobody can open the group with it or join, until someone shares the group again."
              onConfirm={async () => {
                await keys.run('remove-link', { groupId, old: link.token }, (k) => client.removeGroupLink(groupId, k));
                setLink(null);
              }}
            />
          </>
        ) : (
          <Text style={s.body}>No link yet. Add people, on the group screen, makes one.</Text>
        )}

        {upi && (
          <>
            <Divider />
            <Text style={s.label}>Your UPI ID on this group’s link</Text>
            <Text style={s.body}>
              {upi.choice === null
                ? `${upi.on ? 'On' : 'Off'}, as under Account for all your groups.`
                : `${upi.on ? 'On' : 'Off'}, chosen for this group.`}
            </Text>
            <LearnMore>
              {upi.on
                ? 'Someone paying from the link, without the app, can pay you by UPI. They see your UPI ID when they choose to pay you, so turn this off if the link has gone further than people you know.'
                : 'Someone paying from the link, without the app, can’t pay you by UPI. Turn it on and anyone holding the link can see your UPI ID, so only if the link stays with people you know.'}
            </LearnMore>
            <Button
              label={upi.on ? 'Turn off for this group' : 'Turn on for this group'}
              busy={busy}
              onPress={() => chooseUpi(!upi.on)}
            />
            {upi.choice !== null && (
              <Button label="Use my Account setting here" variant="quiet" disabled={busy} onPress={() => chooseUpi(null)} />
            )}
          </>
        )}
        {error && <Text style={s.error}>{error}</Text>}
      </Card>
    </View>
  );
}

/**
 * Whether someone here lets each person in (Group.approveJoins). Off from the
 * start: whoever opens the group's link picks a name and is in, as that
 * person. On, picking a name asks, and the request waits at the top of the
 * group with a four-digit code. Anyone in the group can change it.
 */
function Joining({ groupId, approveJoins: loaded }: { groupId: string; approveJoins: boolean }) {
  const color = useColors();
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  // As SettlingUp: kept where it was put, and moved to whatever is read next.
  const [on, setOn] = useState(loaded);
  useEffect(() => setOn(loaded), [loaded]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const group = await keys.run('approve-joins', { groupId, on: next }, (k) => client.setApproveJoins(groupId, next, k));
      setOn(group.approveJoins);
      appData.known((v) => withGroup(v, groupId, (g) => ({ ...g, group: { ...g.group, approveJoins: group.approveJoins } })), groupId);
      void appData.sync();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t change that. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <SectionLabel>Joining</SectionLabel>
      <Card style={{ gap: space.sm }}>
        <View style={s.switchRow}>
          <View style={s.switchWords}>
            <Text style={s.switchTitle}>Approve who joins</Text>
            <Text style={s.caption}>
              {on
                ? 'Someone here lets each person in, after checking a four-digit code.'
                : 'Whoever opens the group’s link picks their name and is in.'}
            </Text>
          </View>
          <Switch
            value={on}
            onValueChange={(next) => {
              analytics.tap('Approve who joins', { control: 'switch', on: next });
              void change(next);
            }}
            disabled={busy}
            accessibilityLabel="Approve who joins"
            trackColor={{ false: color.lineStrong, true: color.accent }}
            thumbColor={color.surface}
            ios_backgroundColor={color.lineStrong}
          />
        </View>
        <LearnMore>
          The link can be forwarded, and whoever holds it can join as anyone in the group, with the balance on it,
          even someone who has joined. Turn this on if the link has gone further than people you know: picking a
          name then asks to join, and the request waits at the top of the group.
        </LearnMore>
        {error && <Text style={s.error}>{error}</Text>}
      </Card>
    </View>
  );
}

/**
 * The group's ledger on Nostr: how much of it is out on relays, and the key
 * that reads it back. The key decrypts the whole group, so it's copied, not
 * shared to a chat by default.
 */
function LedgerBackupSection({
  groupId,
  onReadBack,
}: {
  groupId: string;
  onReadBack?: (backupKey: string) => void;
}) {
  const s = useStyles();
  // Read ahead by the group's screen, so the section is here as this one opens rather than
  // arriving under what was already drawn. In memory only: it holds the key.
  const { data } = useRead(reads.ledgerBackup(groupId));
  const [note, setNote] = useState<string | null>(null);

  // Nothing to back up before the first expense.
  if (!data || data.entries === 0) return null;

  const hosts = data.relays.map((r) => r.replace(/^wss?:\/\//, '').replace(/\/$/, '')).join(', ');
  const entries = `${data.entries} ${data.entries === 1 ? 'entry' : 'entries'}`;
  const status =
    data.relays.length === 0
      ? `${entries} signed. This server isn’t publishing to relays yet.`
      : data.published < data.entries
        ? `${data.published} of ${entries} on ${hosts}. The rest go out shortly.`
        : `${data.entries === 1 ? 'The entry is' : `All ${entries}`} on ${hosts}.`;

  const copy = async () => {
    if (Platform.OS === 'web') {
      try {
        await navigator.clipboard.writeText(data.uri);
        analytics.action('share backup key', { outcome: 'copied' });
        setNote('Copied. It unlocks this group’s history, so only give it to people in the group.');
      } catch {
        analytics.action('share backup key', { outcome: 'blocked' });
        setNote('Copy the key below by hand:');
      }
      return;
    }
    const r = await Share.share({ message: data.uri }).catch(() => null);
    const sent = r?.action === Share.sharedAction;
    analytics.action('share backup key', { outcome: sent ? 'sent' : 'not-sent' });
    setNote(sent ? 'Saved. Keep it somewhere only you can read.' : 'Here’s the key:');
  };

  return (
    <View>
      <SectionLabel>Backup</SectionLabel>
      <Card style={{ gap: space.sm }}>
        <View style={s.backupTop}>
          <Text style={s.backupTitle}>Backed up on Nostr</Text>
          {data.relays.length > 0 && data.published === data.entries && <Badge text="Up to date" tone="accent" />}
        </View>
        <Text style={s.caption}>{status}</Text>
        <LearnMore>
          Signed and encrypted, so relays keep it without reading it. With the backup key, anyone in the group can
          rebuild these balances without Sattle.
        </LearnMore>
        <View style={s.backupActions}>
          {data.latest && (
            <Button
              label="See it on a relay"
              variant="quiet"
              onPress={() => Linking.openURL(`https://njump.me/${data.latest}`)}
            />
          )}
          <Button label="Copy backup key" variant="quiet" onPress={copy} />
          {onReadBack && data.published > 0 && (
            <Button label="Read it back" variant="quiet" onPress={() => onReadBack(data.uri)} />
          )}
        </View>
        {note && (
          <>
            <Text style={s.caption}>{note}</Text>
            <Text style={s.url} selectable numberOfLines={2}>
              {data.uri}
            </Text>
          </>
        )}
      </Card>
    </View>
  );
}

function Rename({ groupId, name, onRenamed }: { groupId: string; name: string; onRenamed: () => void }) {
  const color = useColors();
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  const [draft, setDraft] = useState(name);
  // By them: the name can also change under what's here, when someone else renames it.
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = draft.trim();
  useUnsaved(typed && Boolean(next) && next !== name && !busy);
  const save = async () => {
    if (!next || next === name || busy) return;
    setBusy(true);
    setError(null);
    try {
      const group = await keys.run('rename', { groupId, name: next }, (k) => client.renameGroup(groupId, next, k));
      appData.known((v) => withGroup(v, groupId, (g) => ({ ...g, group: { ...g.group, name: group.name } })), groupId);
      // The field shows the name as kept: the server trims it.
      setDraft(group.name);
      setTyped(false);
      setBusy(false);
      onRenamed();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t rename it. Try again.');
      setBusy(false);
    }
  };

  return (
    <View>
      <SectionLabel>Name</SectionLabel>
      <Card style={{ gap: space.sm }}>
        <View style={s.renameRow}>
          <TextInput
            style={s.input}
            value={draft}
            onChangeText={(text) => {
              setDraft(text);
              setTyped(true);
            }}
            onSubmitEditing={save}
            returnKeyType="done"
            maxLength={80}
            placeholder="Group name"
            placeholderTextColor={color.inkFaint}
          />
          <Button label="Save" busy={busy} disabled={!next || next === name} onPress={save} />
        </View>
        {error && <Text style={s.error}>{error}</Text>}
      </Card>
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  body: { ...type.body, color: color.inkMuted },
  label: { ...type.label, color: color.inkMuted },
  caption: { ...type.caption, color: color.inkMuted },
  error: { ...type.caption, color: color.danger },
  url: { ...type.amountSm, color: color.inkFaint },
  backupTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  backupTitle: { ...type.body, fontWeight: '600', color: color.ink },
  backupActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  renameRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  // The same row as SimplifyDebtsSwitch's.
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  switchWords: { flex: 1, gap: space.xs },
  switchTitle: { ...type.body, fontWeight: '600', color: color.ink },
  input: {
    flex: 1,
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

/** A group just left or deleted goes from the list at once. */
function forgetGroup(appData: AppData, groupId: string) {
  appData.known((v) => withoutGroup(v, groupId), groupId);
}

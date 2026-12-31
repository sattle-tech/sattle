/**
 * Settle up with a friend: everything the two of them owe each other in one
 * currency, wherever it is, in one go.
 *
 *   one debt        what its own group would open: Settle up when the user
 *                   owes it, and Mark as settled when they're owed it
 *   several, and    Settle up for the difference, listing what it's made of.
 *   the user owes   Paying it by UPI, or marking it, settles every one of them
 *   several, and    the same list, to mark as settled, or to remind them
 *   they're owed
 *   several that    the same list, to call it even
 *   cancel out
 *
 * Several are settled all or none, so there's no paying part of them, and
 * undoing it brings them all back (Settlement.batchId). Money is never added
 * up across currencies: with more than one owed, tabs at the top say which.
 *
 * `friend` is as they were when this opened. What's settled here goes from
 * their page at once, and the sheet still has to say what it was.
 */

import React, { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { canReceive, formatAmount, settledByMarking, UPI_CURRENCY, type Member } from '@sattle/core';
import { useScreenView } from '../analytics/useScreenView';
import { byPlace, debtsToSettle, openIn, placeOf, whoToPay, type Friend, type Shared } from '../data/friends';
import { useViewPart } from '../data/useAppData';
import { usePaymentMode } from '../react/SattleProvider';
import { useSettleTogether } from '../react/useSettleTogether';
import { currencyName } from './CurrencyPicker';
import { listNames, MarkSettledSheet, Reminder, RemindSheet } from './GroupDetailScreen';
import { BreakdownRow, Button, Divider, ErrorState, Segmented } from './primitives';
import { SettleUpSheet } from './SettleUpSheet';
import { makeStyles, space, type } from './theme';

/** How far down the sheet's round corners come. */
const CORNERS = 20;

export interface SettleWithFriendProps {
  friend: Friend;
  /** `note` is a line to show once it has closed: a reminder was sent. */
  onClose: (note?: string) => void;
}

export function SettleWithFriend({ friend, onClose }: SettleWithFriendProps) {
  const s = useStyles();
  const currencies = friend.totals.map((t) => t.currency);
  const [currency, setCurrency] = useState(currencies[0] ?? '');
  const tabs = currencies.length > 1 && (
    <View style={s.tabs}>
      <Segmented options={currencies.map((c) => ({ value: c, label: currencyName(c) }))} value={currency} onChange={setCurrency} />
    </View>
  );
  return <InOne key={currency} friend={friend} currency={currency} tabs={tabs} onClose={onClose} />;
}

function InOne({
  friend,
  currency,
  tabs,
  onClose,
}: SettleWithFriendProps & { currency: string; tabs: React.ReactNode }) {
  const s = useStyles();
  const mode = usePaymentMode();
  const upiId = useViewPart((v) => v?.upiProfile.upiId);
  const [reminding, setReminding] = useState(false);
  const open = openIn(friend, currency);
  const only = open.length === 1 ? open[0]! : null;
  const net = open.reduce((sum, x) => sum + x.net, 0);
  const { name } = friend;
  if (open.length === 0) return null;

  const close = () => onClose();
  // Asking to be paid is no use with nowhere for it to land. Dollars are paid outside Sattle.
  const canBePaid =
    settledByMarking(currency) || canReceive(open[0]!.me, mode) || (currency === UPI_CURRENCY && Boolean(upiId));

  if (reminding) {
    const done = { onSent: (note: string) => onClose(note), onClose: () => setReminding(false) };
    return only ? (
      <RemindSheet
        groupId={only.snapshot.group.id}
        groupName={groupNameOf(only)}
        name={name}
        amount={formatAmount(net, currency)}
        byMarking={settledByMarking(currency)}
        {...done}
      />
    ) : (
      <Reminder name={name} message={askFor(name, open, net, currency)} {...done} />
    );
  }

  // The user owes it: what pays it, or marks it paid.
  if (net < 0) {
    const to = only ?? whoToPay(open)!;
    return (
      <Scrolls>
        <SettleUpSheet
          debt={only ? only.debt! : { ...to.debt!, amount: -net }}
          members={withName(to, name)}
          groupName={only ? groupNameOf(only) : undefined}
          currency={currency}
          together={only ? undefined : { debts: debtsToSettle(open), lines: <Lines open={open} net={net} currency={currency} /> }}
          above={tabs}
          onClose={close}
        />
      </Scrolls>
    );
  }

  const remind = net > 0 && canBePaid && (
    <Button label={`Remind ${name}`} track="Remind" onPress={() => setReminding(true)} />
  );
  return (
    <Scrolls>
      {tabs && <View style={s.over}>{tabs}</View>}
      {only ? (
        <MarkSettledSheet
          debt={only.debt!}
          currency={currency}
          fromName={name}
          toName={null}
          held={() => false}
          onSettled={close}
          onClose={close}
        >
          {remind}
        </MarkSettledSheet>
      ) : (
        <MarkTogether name={name} open={open} net={net} currency={currency} onClose={close}>
          {remind}
        </MarkTogether>
      )}
    </Scrolls>
  );
}

/**
 * What doesn't fit on the screen scrolls: a long list of places, or a large
 * text size. It scrolls from just under the sheet's round corners, since iOS
 * blurs the top edge of what scrolls, and would blur them with it. The room
 * comes out of the space over the title.
 */
function Scrolls({ children }: { children: React.ReactNode }) {
  const s = useStyles();
  return (
    <>
      <View style={s.corners} />
      <ScrollView style={{ flexShrink: 1 }} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled">
        <View style={s.underCorners}>{children}</View>
      </ScrollView>
    </>
  );
}

/** Several debts that come to something the user is owed, or to nothing: marked as settled, all at once. */
function MarkTogether({
  name,
  open,
  net,
  currency,
  onClose,
  children,
}: {
  name: string;
  open: readonly Shared[];
  net: number;
  currency: string;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  useScreenView('Settle up', { step: 'choosing', groups: open.length });
  const s = useStyles();
  const settleTogether = useSettleTogether();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settle = async () => {
    setBusy(true);
    setError(null);
    try {
      await settleTogether(debtsToSettle(open));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t mark it settled. Try again.');
      setBusy(false);
    }
  };

  return (
    <View style={s.sheet}>
      <Text style={s.title} accessibilityRole="header">
        {net > 0 ? `${name} owes you ${formatAmount(net, currency)}` : `You and ${name} are even`}
      </Text>
      <Lines open={open} net={net} currency={currency} />
      {error && <ErrorState message={error} />}
      <Button label="Mark as settled" variant="primary" busy={busy} onPress={settle} />
      {children}
      <Button label="Cancel" variant="quiet" disabled={busy} onPress={onClose} />
    </View>
  );
}

/** What's owed in each place, and what it comes to. What goes the other way is taken off. */
function Lines({ open, net, currency }: { open: readonly Shared[]; net: number; currency: string }) {
  const s = useStyles();
  const fmt = (minor: number) => formatAmount(Math.abs(minor), currency);
  return (
    <View style={s.lines}>
      {placesOf(open).map(({ group, amount }) => {
        const back = amount > 0 !== net >= 0;
        return (
          <BreakdownRow key={group.id} label={placeOf(group)} value={`${back && amount !== 0 ? '−' : ''}${fmt(amount)}`} numeric />
        );
      })}
      <Divider />
      <BreakdownRow label="In all" value={fmt(net)} numeric />
    </View>
  );
}

/** What's owed in each place, more than 0 when it's the user who is owed. */
const placesOf = (open: readonly Shared[]) => byPlace(open, (x) => x.snapshot.group, (x) => x.net);

const groupNameOf = ({ snapshot: { group } }: Shared) => (group.pair ? undefined : group.name);

/** The people where the debt is, with the friend by the name their page has for them. */
const withName = ({ snapshot, them }: Shared, name: string): Member[] =>
  snapshot.members.map((m) => (m.id === them.id ? { ...m, displayName: name } : m));

/** "Hey Aman, you owe me ₹750 in all: ₹300 for Goa trip and ₹500 for Flat 4B, less ₹50 I owe you. …" */
function askFor(name: string, open: readonly Shared[], net: number, currency: string): string {
  const fmt = (minor: number) => formatAmount(Math.abs(minor), currency);
  const places = placesOf(open);
  const owed = places
    .filter((x) => x.amount > 0)
    .map(({ group, amount }) => `${fmt(amount)} ${group.pair ? 'between us' : `for ${group.name}`}`);
  const back = places.reduce((sum, x) => sum + Math.min(x.amount, 0), 0);
  // All of it between just the two of them: there's nothing to add up.
  const made = places.length > 1 ? ` in all: ${listNames(owed)}${back ? `, less ${fmt(back)} I owe you` : ''}` : '';
  return `Hey ${name}, you owe me ${fmt(net)}${made}. Pay me back whenever you get a sec.`;
}

const useStyles = makeStyles((color) => ({
  sheet: { padding: space.xl, gap: space.sm },
  title: { ...type.title, color: color.ink, marginBottom: space.xs },
  tabs: { marginBottom: space.sm },
  // The sheet under it has as much room again over its own title, which would be too much.
  over: { paddingHorizontal: space.xl, paddingTop: space.xl, marginBottom: -space.md },
  lines: { gap: space.xs, marginBottom: space.md },
  corners: { height: CORNERS },
  underCorners: { marginTop: -CORNERS },
}));

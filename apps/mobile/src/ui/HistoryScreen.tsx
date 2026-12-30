/**
 * A group's history: every expense added, changed or removed, and every debt
 * settled or undone, newest first. It opens from Settle up, where what it
 * answers gets asked: was this paid, when, and how do we know.
 *
 * A row says what happened, who did it and when. Tapping one opens the rest
 * in a sheet (HistoryEntrySheet). For a payment that is when it was paid or
 * marked as paid, how, and its proof if it has one: a Lightning payment does,
 * and one settled on someone's word has their name in its place, or says it
 * was said on a shared link, whose holder isn't known. A UPI payment settled
 * because the payer's UPI app said it went through has the ids that app
 * handed back, to find it by in a statement, and one the payer said went
 * through has the reference they gave, if they gave one. For an expense it
 * is who paid and each person's part, and for a change, both sides of it.
 *
 * An expense's sheet has Edit expense, which opens it in the form as it
 * reads now, for whoever may change it: its payer or whoever added it, or
 * anyone when the payer hasn't joined (canChangeExpense, which the server
 * holds to as well).
 * Anyone else is told who can. Saving the edit comes back here, where it
 * shows as a change of its own.
 *
 * A payment settled on someone's word has Undo payment instead, for its
 * payer, the person owed, or whoever marked it (canUndo, which the server
 * holds to as well). Nobody is asked to confirm such a payment, so this is
 * how one that never arrived is put right: it stops counting, what it paid
 * is owed again, and the history keeps it, struck through, with its undoing
 * as an entry of its own. A Lightning payment can't be undone: the money
 * moved. Changes to the group can't be edited.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';

import {
  canChangeExpense,
  canUndo,
  whoCanChangeExpense,
  dateFormat,
  describeGroupChange,
  formatAmount,
  formatConversion,
  formatFiat,
  formatRate,
  formatSats,
  isBitcoin,
  partChanges,
  sameExpense,
  type Expense,
  type HistoryEntry,
  type Member,
  type Settlement,
} from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { isLocalId, marksFor } from '../data/changes';
import { reads } from '../data/reads';
import { useAppData, useGroupChanges, useView } from '../data/useAppData';
import { snapshotOf, upsert, withGroup } from '../data/views';
import { useActionKeys, useClient, useRead } from '../react/SattleProvider';
import { splitSummary } from './GroupDetailScreen';
import { Amount, BreakdownRow, Button, Card, Divider, ErrorState, Loading, Screen } from './primitives';
import { copyText } from './share';
import { makeStyles, radius, space, type, useColors } from './theme';
import { UpiReceiptRows } from './UpiReceiptRows';

/**
 * What an entry's sheet can do with the expense it is about, as that reads
 * now: open it to edit, or say why not. Absent for anything that isn't an
 * expense still being added to or changed.
 */
export type EditOffer = { expense: Expense; groupName: string; userId: string } | { why: string };

export interface HistoryScreenProps {
  groupId: string;
  onBack: () => void;
  /**
   * Opens one entry in full. The members and the currency are what it takes to name the people and
   * amounts in it; `edit`, what it can offer to do with an expense.
   */
  onOpen: (entry: HistoryEntry, members: Member[], currency: string, edit?: EditOffer) => void;
}

export function HistoryScreen({ groupId, onBack, onOpen }: HistoryScreenProps) {
  useScreenView('History', { groupId });
  const color = useColors();
  const s = useStyles();

  // The group and its people are what the app already has (AppData). The history itself is
  // its own read, kept so the screen opens on the last one and catches up behind it.
  const view = useView();
  const snap = snapshotOf(view, groupId);
  const history = useRead(reads.history(groupId));
  // Edits still on their way: the expense can't be opened again until the server has it.
  const changes = useGroupChanges(groupId);
  const data = snap && history.data && {
    name: snap.group.name,
    currency: snap.group.currency,
    members: snap.members,
    entries: history.data,
  };
  // Gone from what's known while this was open: deleted, or left on another device.
  const gone = view !== null && !snap;
  const loading = !data && !history.error && !gone;
  const error = history.error;
  const reload = history.reload;
  // Something changed in the group while this is open (an expense, a payment): the history has it too.
  const opened = useRef(snap);
  const { refresh } = history;
  useEffect(() => {
    if (snap === opened.current) return;
    opened.current = snap;
    refresh();
  }, [snap, refresh]);

  if (gone) {
    return (
      <Screen title="History" onBack={onBack}>
        <ErrorState message="This group isn’t here any more. It was deleted, or you left it on another device." />
      </Screen>
    );
  }

  if (loading) {
    return (
      <Screen title="History" onBack={onBack}>
        <Loading lines={4} />
      </Screen>
    );
  }

  if (error || !data) {
    return (
      <Screen title="History" onBack={onBack}>
        <ErrorState message={error?.message ?? 'Could not load this group’s history.'} error={error} onRetry={reload} />
      </Screen>
    );
  }

  const nameOf = namer(data.members);
  const userId = view?.user.id;

  /** Edit for an expense that's still there and theirs to change, or why it isn't. */
  const offerFor = (entry: HistoryEntry): EditOffer | undefined => {
    if (!snap || (entry.kind !== 'expense_added' && entry.kind !== 'expense_changed')) return undefined;
    const now = snap.expenses.find((e) => e.id === entry.expense.id);
    if (!now) return { why: 'It has been removed since, so there’s nothing to edit.' };
    if (isLocalId(now.id) || marksFor(groupId, changes).get(now.id)?.state === 'sending') {
      return { why: 'A change to it is still saving. Try again in a moment.' };
    }
    const payer = snap.members.find((m) => m.id === now.paidByMemberId);
    const adder = snap.members.find((m) => m.id === now.addedByMemberId);
    if (!userId || !canChangeExpense(payer, userId, adder)) return { why: whoCanChangeExpense(payer, adder, 'edit') };
    return { expense: now, groupName: snap.group.name, userId };
  };

  return (
    <Screen title="History" subtitle={data.name} onBack={onBack}>
      {data.entries.length === 0 ? (
        <Text style={s.empty}>Nothing yet. What gets added, changed and paid in this group, and changes to the group, show up here.</Text>
      ) : (
        <Card style={{ padding: 0 }}>
          {data.entries.map((entry, i) => {
            const what = happened(entry, doer(entry, data.members));
            const line = (
              <View style={{ flex: 1 }}>
                <Text style={s.rowTitle}>{titleOf(entry, nameOf)}</Text>
                <Text style={s.rowMeta}>{what ? `${what} · ${when(entry.at)}` : when(entry.at)}</Text>
              </View>
            );
            return (
              <View key={entry.id}>
                {i > 0 && <Divider />}
                {entry.kind === 'group_changed' ? (
                  // Its line says all there is: nothing more to open.
                  <View style={s.row}>{line}</View>
                ) : (
                  <Pressable
                    onPress={() => {
                      analytics.tap('History entry', { control: 'row', kind: entry.kind });
                      onOpen(entry, data.members, data.currency, offerFor(entry));
                    }}
                    accessibilityRole="button"
                    style={({ pressed }) => [s.row, pressed && { backgroundColor: color.surfaceSunken }]}
                  >
                    {line}
                    <RowAmount entry={entry} currency={data.currency} />
                  </Pressable>
                )}
              </View>
            );
          })}
        </Card>
      )}
    </Screen>
  );
}

type NameOf = (memberId: string) => string;
type ExpenseEntry = Extract<HistoryEntry, { kind: 'expense_added' | 'expense_changed' | 'expense_removed' }>;
type PaymentEntry = Extract<HistoryEntry, { kind: 'settled' | 'settlement_undone' }>;

/** A payment, or its undoing: either way the entry is about a settlement. */
const isPayment = (entry: HistoryEntry): entry is PaymentEntry => entry.kind === 'settled' || entry.kind === 'settlement_undone';

const namer =
  (members: Member[]): NameOf =>
  (id) =>
    members.find((m) => m.id === id)?.displayName ?? 'Someone';

/** Who did it, when that was kept and they are still in the group. Otherwise the entry goes without a name. */
const doer = (entry: HistoryEntry, members: Member[]) => members.find((m) => m.id === entry.byMemberId)?.displayName;

/** The expense as the entry left it. For a removal that is how it read before, and nothing at all if that wasn't kept. */
const expenseOf = (entry: ExpenseEntry) => (entry.kind === 'expense_removed' ? entry.before : entry.expense);

/** Lightning, whichever way the invoice was reached. The other two are someone's word. */
const overLightning = (st: Settlement) => st.rail !== 'manual' && st.rail !== 'upi';

function titleOf(entry: HistoryEntry, nameOf: NameOf): string {
  // A change to the group says who made it in its own words: "Om turned on Simplify debts".
  if (entry.kind === 'group_changed') return describeGroupChange(entry.change, entry.byMemberId && nameOf(entry.byMemberId));
  if (!isPayment(entry)) return expenseOf(entry)?.description ?? 'An expense';
  // Its undoing is titled as the payment is, as a removal is titled as the expense: the line under it says what happened.
  const { fromMemberId, toMemberId, rail } = entry.settlement;
  // Marked as settled covers cash and a debt let go, so it doesn't say that anything was paid.
  return `${nameOf(fromMemberId)} ${rail === 'manual' ? 'settled with' : 'paid'} ${nameOf(toMemberId)}`;
}

/**
 * What happened and who did it: "Added by Yash", "Marked as settled by Om",
 * "Paid over Lightning", "Undone by Alex". A change to the group has said it
 * all in its title.
 */
function happened(entry: HistoryEntry, by: string | undefined): string | null {
  const who = by ? ` by ${by}` : '';
  switch (entry.kind) {
    case 'group_changed':
      return null;
    case 'expense_added':
      return `Added${who}`;
    case 'expense_changed':
      return `Changed${who}`;
    case 'expense_removed':
      return `Removed${who}`;
    case 'settled': {
      const how = howSettled(entry.settlement, by);
      return entry.settlement.status === 'undone' ? `${how}, since undone` : how;
    }
    case 'settlement_undone':
      return `Undone${who}`;
  }
}

/** How a payment was settled, and on whose word: the line under it in the list. */
function howSettled(st: Settlement, by: string | undefined): string {
  // Whoever held the link didn't sign in, so there's no name to give.
  if (st.viaLink) return st.rail === 'manual' ? 'Marked as settled on a shared link' : 'Paid by UPI, said on a shared link';
  if (st.rail === 'manual') return `Marked as settled${by ? ` by ${by}` : ''}`;
  // Settled on the payer's side's word, and `by` is the payer. Nobody confirmed it.
  if (st.upi?.byPayer) return by ? `Paid by UPI, as ${by} said` : 'Paid by UPI, as the payer said';
  if (st.upi) return by ? `Paid by UPI, as ${by}’s UPI app reported` : 'Paid by UPI, as the UPI app reported';
  if (st.rail === 'upi') return by ? `Paid by UPI, as ${by} said` : 'Paid by UPI';
  return 'Paid over Lightning';
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * "Today, 6:42 pm", "Yesterday, 9:10 am", "3 Oct, 6:42 pm", and with the year once it isn't this one.
 * On a phone whose clock is behind the server's, something can land on what the phone still
 * thinks is tomorrow. That shows its date, which is right, where calling it today would not be.
 */
function when(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const time = dateFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(d);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  const date = dateFormat(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(d);
  return `${date}, ${time}`;
}

/** The whole date and the time, for the sheet: "5 Oct 2026, 7:01 pm". */
const exactly = (iso: string) =>
  dateFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso)
  );

/** "split equally, 3 ways" as the start of a line. */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function RowAmount({ entry, currency }: { entry: HistoryEntry; currency: string }) {
  const s = useStyles();
  if (entry.kind === 'group_changed') return null;
  if (isPayment(entry)) {
    // The undoing: what it took back, plain, and "undone" in the colour of money owed, since the
    // debt is owed again. Marked apart from the payment it undid, which stays where it was.
    if (entry.kind === 'settlement_undone') {
      return (
        <View style={s.rowAmountUndo}>
          <Text style={s.rowAmountQuiet}>{formatAmount(entry.settlement.amount, currency)}</Text>
          <Text style={s.rowUndone}>undone</Text>
        </View>
      );
    }
    // The payment itself, struck through once undone: it no longer counts towards what anyone owes.
    if (entry.settlement.status === 'undone') {
      return <Text style={s.rowAmountGone}>{formatAmount(entry.settlement.amount, currency)}</Text>;
    }
    return <Amount minor={entry.settlement.amount} currency={currency} size="md" />;
  }
  const expense = expenseOf(entry);
  if (!expense) return null;
  // Struck through: it no longer counts towards what anyone owes.
  if (entry.kind === 'expense_removed') return <Text style={s.rowAmountGone}>{formatAmount(expense.amount, currency)}</Text>;
  return <Amount minor={expense.amount} currency={currency} size="md" />;
}

export interface HistoryEntrySheetProps {
  entry: HistoryEntry;
  members: Member[];
  currency: string;
  /** What it can do with the expense the entry is about (HistoryScreen's EditOffer). */
  edit?: EditOffer;
  /** Opens the expense, as it reads now, in the form. */
  onEdit?: (offer: Extract<EditOffer, { expense: Expense }>) => void;
  onClose: () => void;
}

/** One entry in full. Drawn inside the navigator's sheet, like settling up. */
export function HistoryEntrySheet({ entry, members, currency, edit, onEdit, onClose }: HistoryEntrySheetProps) {
  useScreenView('History entry', { kind: entry.kind });
  const s = useStyles();
  const { height } = useWindowDimensions();
  const nameOf = namer(members);
  const by = doer(entry, members);
  const userId = useView()?.user.id;
  // The payment as it is now: undone here, it shows undone without waiting for the history to be read again.
  const [settlement, setSettlement] = useState(isPayment(entry) ? entry.settlement : undefined);

  return (
    // A split between many people is taller than the screen, so past most of its height the sheet scrolls.
    <ScrollView style={{ maxHeight: height * 0.85 }} contentContainerStyle={s.sheet}>
      <Text style={s.title}>{titleOf(entry, nameOf)}</Text>
      {settlement ? (
        <>
          <SettlementDetail settlement={settlement} members={members} nameOf={nameOf} />
          {entry.kind === 'settled' && userId && (
            <UndoPayment settlement={settlement} members={members} userId={userId} nameOf={nameOf} onUndone={setSettlement} />
          )}
        </>
      ) : entry.kind === 'group_changed' ? (
        <Text style={s.rowMeta}>{exactly(entry.at)}</Text>
      ) : (
        !isPayment(entry) && <ExpenseDetail entry={entry} by={by} nameOf={nameOf} currency={currency} />
      )}
      {edit && 'expense' in edit && onEdit ? (
        <>
          {/* An older entry: the form opens on how it reads now, which isn't what's above. */}
          {(entry.kind === 'expense_added' || entry.kind === 'expense_changed') && !sameExpense(entry.expense, edit.expense) && (
            <Text style={s.note}>It has changed since. Edit opens it as it reads now.</Text>
          )}
          <Button label="Edit expense" variant="primary" onPress={() => onEdit(edit)} />
        </>
      ) : (
        edit && 'why' in edit && <Text style={s.note}>{edit.why}</Text>
      )}
      <Button label="Close" variant="quiet" onPress={onClose} />
    </ScrollView>
  );
}

/**
 * Undo payment, for a payment settled on someone's word that this user may
 * undo (canUndo): asked once, then undone, and the group's balances move at
 * once. Anyone else is told who can. A Lightning payment, or one already
 * undone, has nothing here.
 */
function UndoPayment({
  settlement: st,
  members,
  userId,
  nameOf,
  onUndone,
}: {
  settlement: Settlement;
  members: Member[];
  userId: string;
  nameOf: NameOf;
  onUndone: (s: Settlement) => void;
}) {
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  const [state, setState] = useState<'idle' | 'asking' | 'busy' | { failed: string }>('idle');

  if (st.status !== 'manually_confirmed') return null;
  if (!canUndo(st, members, userId)) {
    const recorder =
      st.recordedByMemberId && st.recordedByMemberId !== st.fromMemberId && st.recordedByMemberId !== st.toMemberId
        ? `, or ${nameOf(st.recordedByMemberId)} who marked it,`
        : '';
    return (
      <Text style={s.note}>
        If this wasn’t paid, {nameOf(st.fromMemberId)} or {nameOf(st.toMemberId)}
        {recorder} can undo it.
      </Text>
    );
  }

  const undo = async () => {
    setState('busy');
    try {
      const undone = await keys.run('undo-payment', { id: st.id }, (k) => client.undoSettlement(st.id, k));
      // Undone on screen at once: the balances move with the settlement the server answered.
      appData.known((v) => withGroup(v, st.groupId, (g) => ({ ...g, settlements: upsert(g.settlements, undone) })), st.groupId);
      onUndone(undone);
    } catch (e) {
      setState({ failed: e instanceof Error ? e.message : 'Couldn’t undo it. Try again.' });
    }
  };

  return state === 'asking' || state === 'busy' ? (
    <View style={s.ask}>
      <Text style={s.askTitle}>Undo this?</Text>
      <Text style={s.note}>What it paid will be owed again. The history keeps both the payment and its undoing.</Text>
      <Button label="Yes, undo it" variant="primary" danger busy={state === 'busy'} onPress={undo} />
      <Button label="Cancel" variant="quiet" disabled={state === 'busy'} onPress={() => setState('idle')} />
    </View>
  ) : (
    <>
      <Button label="Undo payment" danger onPress={() => setState('asking')} />
      {typeof state === 'object' && <Text style={s.error}>{state.failed}</Text>}
    </>
  );
}

function SettlementDetail({
  settlement: st,
  members,
  nameOf,
}: {
  settlement: Settlement;
  members: Member[];
  nameOf: NameOf;
}) {
  const s = useStyles();
  /** A name, only for someone still in the group. */
  const known = (id: string | undefined) => members.find((m) => m.id === id)?.displayName;
  /** Whose word settled it, for one settled on someone's word. */
  const by = known(st.recordedByMemberId);
  const lightning = overLightning(st);
  /** The payer's side said it went through, and that settled it. */
  const reported = Boolean(st.upi);
  /** It was the payer who said so, and not their UPI app. */
  const byPayer = Boolean(st.upi?.byPayer);
  // In sats the amount owed is the amount sent, and no rate joined them.
  const quote = lightning && !isBitcoin(st.currency) ? st.quote : undefined;
  // What was noted when it was settled says how, and for UPI it has the reference in it.
  const how = lightning ? 'Lightning' : (st.note ?? (st.rail === 'upi' ? 'Paid by UPI' : 'Settled outside the app'));
  const undoer = st.undone && known(st.undone.byMemberId);

  return (
    <>
      <View style={s.amountBlock}>
        <Text style={[s.amount, st.undone && s.amountGone]}>{formatAmount(st.amount, st.currency)}</Text>
      </View>
      <View style={s.rows}>
        {/* Settled when it was last changed until undone, and undoing doesn't move that. */}
        <BreakdownRow label={st.rail === 'manual' ? 'Marked as settled' : 'Paid'} value={exactly(st.updatedAt)} />
        {st.viaLink ? (
          <BreakdownRow label="Said on" value="A shared link" />
        ) : (
          by &&
          (reported ? (
            <BreakdownRow label="Reported by" value={byPayer ? by : `${by}’s UPI app`} />
          ) : (
            <BreakdownRow label="Marked by" value={by} />
          ))
        )}
        <BreakdownRow label="How" value={how} />
        {st.original && (
          <>
            <BreakdownRow label="Paid" value={formatAmount(st.original.amount, st.original.currency)} numeric />
            <BreakdownRow label="Rate" value={formatConversion(st.original, st.currency)} numeric />
          </>
        )}
        {st.upi && <UpiReceiptRows receipt={st.upi} />}
        {quote && (
          <>
            <BreakdownRow label="Sent" value={formatSats(quote.amountSat)} numeric />
            <BreakdownRow label="Exchange rate" value={formatRate(quote)} numeric />
          </>
        )}
        {st.undone && (
          <>
            <BreakdownRow label="Undone" value={exactly(st.undone.at)} />
            {undoer && <BreakdownRow label="Undone by" value={undoer} />}
          </>
        )}
      </View>
      {st.undone ? (
        <Text style={s.note}>This was undone, so it no longer counts. What it paid is owed again.</Text>
      ) : (
        <Proof settlement={st} by={by} payerName={nameOf(st.fromMemberId)} payeeName={nameOf(st.toMemberId)} />
      )}
    </>
  );
}

/** Why a payment has no proof, and whose word it was settled on instead. */
function whyNoProof(st: Settlement, by: string | undefined, payerName: string, payeeName: string): string {
  if (st.viaLink) {
    return st.rail === 'manual'
      ? `No payment proof. Someone on a shared link said ${payerName} paid another way, and Sattle can’t check that. ${payeeName} can undo it if it didn’t arrive.`
      : `No payment proof. Someone on a shared link said ${payerName} paid by UPI, and Sattle can’t check that. ${payeeName} can undo it if it didn’t arrive.`;
  }
  if (st.rail === 'manual') {
    return `No payment proof. This was settled outside the app, on ${by ? `${by}’s word` : 'the word of whoever marked it'}.`;
  }
  if (st.upi?.byPayer) {
    return st.upi.reference
      ? `No payment proof. ${payerName} said this went through and gave the reference above, and Sattle can’t check that. The reference is for finding it in a bank or UPI statement.`
      : `No payment proof. ${payerName} said this went through, and Sattle can’t check that. They gave no reference to find it by.`;
  }
  if (st.upi) {
    // An app can say it went through and hand back no ids at all. The rows above then say so.
    return st.upi.txnId || st.upi.approvalRef || st.upi.txnRef
      ? `No payment proof. ${payerName}’s UPI app said this went through, and Sattle can’t check that. The ids above are for finding it in a bank or UPI statement.`
      : `No payment proof. ${payerName}’s UPI app said this went through, and Sattle can’t check that. It gave no ids to find it by.`;
  }
  if (st.rail === 'upi') {
    return `No payment proof. Sattle can’t see a UPI payment, so this is settled on ${by ? `${by}’s word` : 'someone’s word'}.`;
  }
  return `No payment proof was kept. ${payeeName}’s wallet said the invoice was paid.`;
}

/**
 * The proof that a payment was made, or why there is none. Only a Lightning
 * payment can have one. Anything else was settled because someone said so,
 * and the sheet names them instead.
 */
function Proof({
  settlement: st,
  by,
  payerName,
  payeeName,
}: {
  settlement: Settlement;
  by: string | undefined;
  payerName: string;
  payeeName: string;
}) {
  const s = useStyles();
  const [copied, setCopied] = useState<string | null>(null);

  if (!st.preimage) {
    return <Text style={s.note}>{whyNoProof(st, by, payerName, payeeName)}</Text>;
  }

  const { preimage } = st;
  return (
    <View style={s.proof}>
      <Text style={s.proofLabel}>Payment proof</Text>
      <Text style={s.proofValue} selectable>
        {preimage}
      </Text>
      <Text style={s.proofNote}>
        {st.quote?.rateSource?.kind === 'demo'
          ? 'Payments here are simulated, so this one is made up. A real one comes from the payer’s wallet.'
          : 'The payer’s wallet got this code when it paid. It matches the invoice, and nobody can make one up.'}
      </Text>
      <Button label="Copy proof" onPress={async () => setCopied(await copyText(preimage))} />
      {copied && <Text style={s.proofNote}>{copied}</Text>}
    </View>
  );
}

function ExpenseDetail({ entry, by, nameOf, currency }: { entry: ExpenseEntry; by: string | undefined; nameOf: NameOf; currency: string }) {
  const s = useStyles();
  const expense = expenseOf(entry);
  // Only a change has two sides to show.
  const before = entry.kind === 'expense_changed' ? entry.before : undefined;
  const label = entry.kind === 'expense_added' ? 'Added' : entry.kind === 'expense_changed' ? 'Changed' : 'Removed';
  const money = (minor: number) => formatAmount(minor, currency);
  /** Something an edit could have changed: both sides when it did, and how it reads when it didn't. */
  const sides = (was: string | undefined, is: string) => (was !== undefined && was !== is ? `${was} → ${is}` : is);

  const parts = !expense
    ? []
    : before
      ? partChanges(before, expense).map((p) => ({
          memberId: p.memberId,
          value:
            p.after === undefined
              ? `${money(p.before ?? 0)}, taken out`
              : p.before === undefined
                ? `${money(p.after)}, added`
                : sides(money(p.before), money(p.after)),
        }))
      : expense.parts.map((p) => ({ memberId: p.memberId, value: money(p.amount) }));

  return (
    <>
      {expense && (
        <View style={s.amountBlock}>
          <Text style={[s.amount, entry.kind === 'expense_removed' && s.amountGone]}>{money(expense.amount)}</Text>
        </View>
      )}
      <View style={s.rows}>
        <BreakdownRow label={label} value={exactly(entry.at)} />
        {by && <BreakdownRow label={`${label} by`} value={by} />}
        {expense && (
          <>
            {before && before.description !== expense.description && (
              <BreakdownRow label="Name" value={`${before.description} → ${expense.description}`} />
            )}
            {before && before.amount !== expense.amount && (
              <BreakdownRow label="Amount" value={`${money(before.amount)} → ${money(expense.amount)}`} numeric />
            )}
            {expense.original && (
              <BreakdownRow label="Paid" value={formatFiat(expense.original.amount, expense.original.currency)} numeric />
            )}
            {expense.original && <BreakdownRow label="Rate" value={formatConversion(expense.original, currency)} numeric />}
            <BreakdownRow
              label="Paid by"
              value={sides(before && nameOf(before.paidByMemberId), nameOf(expense.paidByMemberId))}
            />
            <BreakdownRow
              label="Split"
              value={sides(before && sentence(splitSummary(before, nameOf)), sentence(splitSummary(expense, nameOf)))}
            />
          </>
        )}
      </View>

      {parts.length > 0 && (
        <>
          <Text style={s.rowsLabel}>Each person’s part</Text>
          <View style={s.rows}>
            {parts.map((p) => (
              <BreakdownRow key={p.memberId} label={nameOf(p.memberId)} value={p.value} numeric />
            ))}
          </View>
        </>
      )}

      {!expense && <Text style={s.note}>What it said wasn’t kept.</Text>}
      {entry.kind === 'expense_changed' && !entry.before && (
        <Text style={s.note}>How it read before this change wasn’t kept. This is how it read after.</Text>
      )}
    </>
  );
}

const useStyles = makeStyles((color) => ({
  empty: { ...type.caption, color: color.inkFaint },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  rowTitle: { ...type.body, fontWeight: '500', color: color.ink },
  rowMeta: { ...type.caption, color: color.inkFaint, marginTop: 1 },
  rowAmountGone: { ...type.amountMd, color: color.inkFaint, textDecorationLine: 'line-through' },
  rowAmountUndo: { alignItems: 'flex-end' },
  rowAmountQuiet: { ...type.amountMd, color: color.inkFaint },
  rowUndone: { ...type.caption, color: color.owe, marginTop: 1 },

  sheet: { padding: space.xl, gap: space.sm },
  title: { ...type.title, color: color.ink, marginBottom: space.xs },
  amountBlock: { alignItems: 'center', marginBottom: space.md },
  amount: { ...type.amountLg, color: color.ink },
  amountGone: { color: color.inkFaint, textDecorationLine: 'line-through' },
  rows: {
    backgroundColor: color.surfaceSunken,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  rowsLabel: { ...type.caption, color: color.inkFaint, marginTop: space.sm },
  note: { ...type.caption, color: color.inkMuted, lineHeight: 18 },
  error: { ...type.caption, color: color.danger, lineHeight: 18 },
  ask: { gap: space.sm, padding: space.md, borderRadius: radius.md, backgroundColor: color.surfaceSunken },
  askTitle: { ...type.body, fontWeight: '600', color: color.ink },
  proof: {
    backgroundColor: color.surfaceSunken,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  proofLabel: { ...type.caption, color: color.inkFaint },
  proofValue: { ...type.amountSm, color: color.ink },
  proofNote: { ...type.caption, color: color.inkMuted, lineHeight: 18 },
}));

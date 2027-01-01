/**
 * Settle up.
 *
 * Three screens in one sheet, chosen by flow.step:
 *
 *   opening           nothing to ask yet: the server hasn't said which payments it makes
 *   choosing          how much, all of it unless the payer says part (SettleAmount),
 *                     and the rails under it, which pay that much. Or the blocked
 *                     screen if the recipient can't receive, whose Mark as settled
 *                     asks how much on its own (MarkSettledForm)
 *   entering_address  paste an address for someone who never installed the app
 *   paying / done     lifecycle; on the invoice rail, the invoice to pay
 *   upi               what to pay in a UPI app. On Android, the phone's UPI
 *                     apps to pick from; one that says the payment went
 *                     through settles it there and then, and the sheet goes
 *                     to done
 *   upi_copied        the same, under a popup saying the UPI ID was copied
 *                     for an app that isn't sent the link (all but CRED,
 *                     and on Android Paytm), with the button that opens
 *                     it. Why is for the FAQ, not the popup
 *   upi_ask           "Did the payment go through?", asked when the payer
 *                     comes back from a UPI app that says nothing (an iPhone,
 *                     a browser). Yes settles it, with the reference their
 *                     UPI app showed if they type it in. "I've paid" reports
 *                     straight away without going here
 *
 * The blocked screen is not an error state. It offers the routes to the
 * same outcome that can work here, ordered by how likely they are to: get an
 * address (fastest, no install), invite them (best long-term), remind them to
 * connect a wallet, or record that it was handled outside the app. Which ones
 * apply comes from resolveSettlementOptions.
 *
 * In a group kept in bitcoin the debt is in sats, so the invoice is for that
 * many and there is no rate to show.
 *
 * In a group kept in dollars or rials (settledByMarking) Mark as settled is an
 * ordinary way to settle, and records it at once, like anywhere else. Someone
 * who uses bitcoin can also pay it over Lightning, in sats at the rate of the
 * moment. The amount's sign says what it's paid in (PaidIn.tsx): in another
 * currency it's paid outside the app, so then there's only marking it.
 *
 * From the UPI step on, the amount is the one chosen: the link asks for it,
 * and Settled says what's still owed when it was part.
 *
 * From a friend's page it's also where everything between the two is settled
 * at once (`together`, SettleWithFriend). Then in place of how much it lists
 * what the amount is made of, and someone who can't be paid here isn't a
 * dead end to explain: marking it settled is what's left, and it's offered.
 */

import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  currencyWord,
  formatAmount,
  isBitcoin,
  settledByMarking,
  type Debt,
  type DebtToSettle,
  type Member,
  type PayWays,
} from '@sattle/core';
import { useScreenView } from '../analytics/useScreenView';
import { useSettleFlow } from '../react/useSettleFlow';
import { InvoicePanel } from './InvoicePanel';
import { Button, Card, Dialog, ErrorState, QuoteBreakdown, SatLine } from './primitives';
import { share } from './share';
import { makeStyles, radius, space, type, useColors } from './theme';
import { usePaidIn } from './PaidIn';
import { MarkSettledForm, SettleAmount, useAmountChoice } from './SettleAmount';
import { copyToPayLine, UpiPanel } from './UpiPanel';
import { UpiReceiptRows } from './UpiReceiptRows';

export interface SettleUpSheetProps {
  debt: Debt;
  members: Member[];
  /** Absent for what's between two friends, in no group. */
  groupName?: string;
  currency?: string;
  /** Every debt between the payer and one friend, settled as one: `debt` is then the difference. `lines` says what's in it. */
  together?: { debts: readonly DebtToSettle[]; lines: React.ReactNode };
  /** Over the title, until a way to pay is picked. */
  above?: React.ReactNode;
  onClose: () => void;
}

export function SettleUpSheet({
  debt,
  members,
  groupName,
  currency = 'INR',
  together,
  above,
  onClose,
}: SettleUpSheetProps) {
  const color = useColors();
  const s = useStyles();
  const flow = useSettleFlow(debt, members, groupName, currency, together?.debts);
  // Each step of paying is its own showing, so where people stop is in the record.
  useScreenView('Settle up', { groupId: debt.groupId, step: flow.step });
  const [draft, setDraft] = useState('');
  // The reference the payer may type in for a UPI payment they say went through.
  const [reference, setReference] = useState('');
  // The quote ran out on screen before the server marked the invoice expired.
  const [lapsed, setLapsed] = useState(false);
  useEffect(() => setLapsed(false), [flow.settlement?.id]);
  const [invite, setInvite] = useState<
    { kind: 'idle' } | { kind: 'busy' } | { kind: 'sent'; url: string; note: string } | { kind: 'failed'; message: string }
  >({ kind: 'idle' });
  // How much to pay, above the ways to pay. Kept here, so coming back from UPI finds it as it was left.
  const byMarking = settledByMarking(currency);
  const paidIn = usePaidIn(currency);
  const choice = useAmountChoice(debt.amount, currency, byMarking ? paidIn : undefined);
  // On the blocked screen, Mark as settled asking how much.
  const [marking, setMarking] = useState(false);

  const sendInvite = async () => {
    setInvite({ kind: 'busy' });
    try {
      const { url, message, sentNote } = await flow.createInvite();
      setInvite({ kind: 'sent', url, note: await share(message, sentNote) });
    } catch (e) {
      setInvite({ kind: 'failed', message: e instanceof Error ? e.message : 'Couldn’t make the link. Try again.' });
    }
  };

  const recipient = members.find((m) => m.id === debt.toMemberId);
  // What this payment is for, once one has started: all of the debt, or the part chosen.
  const amount = formatAmount(flow.amount, currency);
  // What's owed, all of it.
  const owed = formatAmount(debt.amount, currency);
  const sats = isBitcoin(currency);
  const [reminder, setReminder] = useState<string | null>(null);

  const sendReminder = async () => {
    if (!recipient) return;
    const message = `${recipient.displayName}, I want to pay you ${owed}${groupName ? ` for ${groupName}` : ''} on Sattle. ${howToGetPaid(flow.ways)}`;
    setReminder(await share(message, 'Sent.'));
  };

  if (!recipient || !flow.options) return null;

  // -- UPI -----------------------------------------------------------------

  if (flow.step === 'upi_ask') {
    const name = recipient.displayName;
    return (
      <View style={s.sheet}>
        <Text style={s.title}>Did the payment go through?</Text>
        <Text style={s.body}>
          {amount} to {name}
        </Text>

        {!flow.paidByHand && (
          <>
            <TextInput
              style={[s.input, flow.error && s.inputError]}
              value={reference}
              onChangeText={(text) => {
                setReference(text);
                if (flow.error) flow.clearError();
              }}
              placeholder="UPI reference, if you have it"
              placeholderTextColor={color.inkFaint}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            <Text style={s.fieldNote}>
              The 12-digit number your UPI app shows.
            </Text>
          </>
        )}
        {flow.error && <Text style={s.error}>{flow.error.message}</Text>}

        <Button
          label="Yes, it went through"
          variant="primary"
          busy={flow.busy}
          onPress={() => flow.confirmPaid(flow.paidByHand ? '' : reference)}
        />
        <Button label="No, it didn’t go through" variant="quiet" disabled={flow.busy} onPress={flow.notPaid} />
      </View>
    );
  }

  if ((flow.step === 'upi' || flow.step === 'upi_copied') && flow.upi) {
    // Only Android hears back from the UPI app. Whatever it said short of success leaves it to the payer.
    const said = flow.payWith ? flow.upi.outcome?.status : undefined;
    const instructions =
      said === 'success'
        ? // Only still on this step if telling the server failed: otherwise the sheet has gone to Settled.
          'Paid, but not saved here yet. Tap Try again. Don’t pay twice.'
        : said === 'failed'
          ? 'It didn’t go through. Try again.'
          : said === 'pending'
            ? 'Still going through. Tap I’ve paid once it has.'
            : said === 'unknown'
              ? 'Did it go through? If so, tap I’ve paid.'
              : flow.upi.apps?.length
                ? // The same whichever apps they are. One that needs the UPI ID pasted in says so
                  // in its own popup once it's picked (upi_copied).
                  'Pick your UPI app.'
                : // No list at all: the one button that opens whatever takes the link. On an iPhone
                  // that may be an app that refuses it, so it promises nothing. An empty list is a
                  // phone with no UPI app, which the panel says.
                  flow.payWith && !flow.upi.apps && Platform.OS === 'android'
                  ? 'Your UPI app opens with the amount filled in.'
                  : Platform.OS === 'web'
                    ? copyToPayLine(amount)
                    : `Pay in any UPI app, then tap I’ve paid.`;
    return (
      <View style={s.sheet}>
        <Text style={s.title}>Pay {recipient.displayName} by UPI</Text>
        <View style={s.amountBlock}>
          <Text style={s.amount}>{amount}</Text>
        </View>
        <Text style={s.body}>{instructions}</Text>

        <UpiPanel
          payee={flow.upi.payee}
          uri={flow.upi.uri}
          busy={flow.busy}
          apps={flow.upi.apps}
          onPay={flow.payWith ?? undefined}
          onOpened={flow.leftForUpi}
        />
        {flow.error && <ErrorState message={flow.error.message} error={flow.error} />}

        {flow.recordUpiSuccess ? (
          <Button label="Try again" variant="primary" busy={flow.busy} onPress={flow.recordUpiSuccess} />
        ) : (
          <Button
            label="I’ve paid"
            variant={Platform.OS === 'web' ? 'primary' : 'secondary'}
            busy={flow.busy}
            onPress={flow.sayPaid}
          />
        )}
        <Button label="Back" variant="quiet" onPress={flow.leaveUpi} />

        {flow.copiedFor && (
          <Dialog visible={flow.step === 'upi_copied'} title="UPI ID copied" onClose={flow.dismissCopied}>
            <Text style={s.body}>
              Paste it in {flow.copiedFor.name} and pay {amount}. Then come back and tap I’ve paid.
            </Text>
            <Text style={s.copiedId} selectable>
              {flow.upi.payee.upiId}
            </Text>
            <Button label={`Open ${flow.copiedFor.name}`} variant="primary" onPress={flow.openCopiedApp} />
            <Button label="Cancel" variant="quiet" onPress={flow.dismissCopied} />
          </Dialog>
        )}
      </View>
    );
  }

  // -- paying / done -------------------------------------------------------

  // The payer pays this from their own wallet, so show them what to pay.
  const invoice =
    flow.step === 'paying' &&
    flow.settlement?.rail === 'invoice' &&
    flow.settlement.status === 'awaiting_payment' &&
    flow.settlement.destination
      ? flow.settlement
      : null;

  if (invoice) {
    return (
      <View style={s.sheet}>
        <Text style={s.title}>Pay {recipient.displayName}</Text>
        <View style={s.amountBlock}>
          <Text style={s.amount}>{amount}</Text>
          {/* Under a rupee amount, what it comes to. A sats amount says it already. */}
          {invoice.quote && !sats && <SatLine sats={invoice.quote.amountSat} />}
        </View>
        {invoice.quote && !lapsed && <QuoteBreakdown quote={invoice.quote} />}

        {lapsed ? (
          <>
            <Text style={s.body}>
              {sats
                ? 'Expired. Get a new invoice if you haven’t paid.'
                : 'Expired, and the rate has moved. Get a new invoice if you haven’t paid.'}
            </Text>
            <Button
              label="Get a new invoice"
              variant="primary"
              busy={flow.busy}
              // For the part they chose: left out, it would be for the whole debt.
              onPress={() => flow.choose('invoice', flow.amount)}
            />
          </>
        ) : (
          <>
            <InvoicePanel
              invoice={invoice.destination!}
              expiresAt={invoice.quote?.expiresAt}
              onExpired={() => setLapsed(true)}
              sats={sats}
            />
            <View style={s.waitingInline}>
              <ActivityIndicator color={color.accent} size="small" />
              <Text style={s.waitingNote}>Waiting for the payment…</Text>
            </View>
          </>
        )}
      </View>
    );
  }

  if (flow.step === 'paying' || flow.step === 'done') {
    const done = flow.step === 'done';
    // Set when it was settled because the payer's UPI app said the payment went through.
    const upiReceipt = done ? flow.settlement?.upi : undefined;
    // Paid in part: what that leaves. All of the payer's debt goes down by what they paid, whoever it's owed to after.
    const { original } = flow.settlement ?? {};
    const inOther = original ? ` You paid ${formatAmount(original.amount, original.currency)}.` : '';
    const left = flow.partial ? ` The other ${formatAmount(debt.amount - flow.amount, currency)} is still owed.` : '';
    return (
      <View style={s.sheet}>
        <Text style={s.title}>{done ? (flow.partial ? 'Part settled' : 'Settled') : 'Waiting for payment'}</Text>
        <Text style={s.body}>
          {upiReceipt
            ? `${
                upiReceipt.byPayer
                  ? `${amount} to ${recipient.displayName} is settled.`
                  : `Your UPI app says ${amount} went to ${recipient.displayName}, so it’s settled.`
              }${left} ${recipient.displayName} has nothing to confirm.`
            : done
              ? `${amount} to ${recipient.displayName} is settled.${inOther}${left}`
              : `Sending ${amount} to ${recipient.displayName}.`}
        </Text>

        {!done && (
          <View style={s.waiting}>
            <ActivityIndicator color={color.accent} />
            <Text style={s.waitingStep}>
              {flow.settlement?.status === 'in_flight'
                ? 'Sending'
                : 'Getting ready'}
            </Text>
            <Text style={s.waitingNote}>
              This updates on its own.
            </Text>
          </View>
        )}

        {done && flow.settlement?.preimage && (
          <View style={s.receipt}>
            <Text style={s.receiptLabel}>Payment proof</Text>
            <Text style={s.receiptValue} numberOfLines={1}>
              {flow.settlement.preimage}
            </Text>
          </View>
        )}

        {/* What the UPI app handed back, or the reference the payer gave, and the app it was paid in:
            kept with the payment and shown in the group's history. A payer who gave none has nothing to show here. */}
        {upiReceipt && !(upiReceipt.byPayer && !upiReceipt.reference && !upiReceipt.paidWith) && (
          <View style={s.receiptRows}>
            <UpiReceiptRows receipt={upiReceipt} />
          </View>
        )}

        {done && <Button label="Done" variant="primary" onPress={onClose} />}
      </View>
    );
  }

  // -- address entry -------------------------------------------------------

  if (flow.step === 'entering_address') {
    return (
      <View style={s.sheet}>
        <Text style={s.title}>Where should this go?</Text>
        <Text style={s.body}>
          Ask {recipient.displayName} for their Lightning address.
        </Text>

        <TextInput
          style={[s.input, flow.error && s.inputError]}
          value={draft}
          onChangeText={(text) => {
            setDraft(text);
            if (flow.error) flow.clearError();
          }}
          placeholder="aman@walletofsatoshi.com"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
        />
        {flow.error && <Text style={s.error}>{flow.error.message}</Text>}

        <Button
          label="Save address"
          variant="primary"
          busy={flow.busy}
          onPress={() => flow.savePayoutAddress(draft)}
        />
        <Button label="Back" variant="quiet" onPress={flow.cancelAddressEntry} />
      </View>
    );
  }

  // -- opening: nothing to ask until the server says which payments it makes --

  if (flow.opening) {
    return (
      <View style={s.sheet}>
        <Text style={s.title}>Pay {recipient.displayName}</Text>
        <View style={s.waiting}>
          <ActivityIndicator color={color.accent} />
        </View>
      </View>
    );
  }

  // -- blocked: recipient has nowhere to receive ---------------------------

  if (flow.options.blocked) {
    const { message, remedies } = flow.options.blocked;
    const first = remedies[0];
    if (marking) {
      return (
        <MarkSettledForm
          question={`How much did you pay ${recipient.displayName}?`}
          owed={debt.amount}
          currency={currency}
          busy={flow.busy}
          error={flow.error?.message}
          onSettle={(paid, original) => flow.markManual('Settled outside the app', paid, original)}
          onCancel={() => {
            flow.clearError();
            setMarking(false);
          }}
          cancelLabel="Back"
        />
      );
    }
    return (
      <View style={s.sheet}>
        {above}
        <Text style={s.title}>You owe {recipient.displayName} {owed}</Text>
        <Text style={s.body}>{message}</Text>

        {remedies.includes('add_address') && (
          <Button
            label="Add their Lightning address"
            variant={first === 'add_address' ? 'primary' : 'secondary'}
            onPress={flow.startAddressEntry}
          />
        )}

        {remedies.includes('remind') && (
          <>
            <Button
              label={reminder ? `Remind ${recipient.displayName} again` : `Remind ${recipient.displayName}`}
              track={reminder ? 'Remind them again' : 'Remind them'}
              variant={first === 'remind' ? 'primary' : 'secondary'}
              onPress={sendReminder}
            />
            {reminder && <Text style={s.inviteNote}>{reminder}</Text>}
          </>
        )}

        {remedies.includes('invite') && (
          <>
            <Button
              label={invite.kind === 'sent' ? `Invite ${recipient.displayName} again` : `Invite ${recipient.displayName}`}
              track={invite.kind === 'sent' ? 'Invite them again' : 'Invite them'}
              variant={first === 'invite' ? 'primary' : 'secondary'}
              busy={invite.kind === 'busy'}
              onPress={sendInvite}
            />
            {invite.kind === 'sent' && (
              <View style={s.inviteResult}>
                <Text style={s.inviteNote}>{invite.note}</Text>
                <Text style={s.inviteUrl} selectable numberOfLines={1}>
                  {invite.url}
                </Text>
              </View>
            )}
            {invite.kind === 'failed' && <Text style={s.error}>{invite.message}</Text>}
          </>
        )}

        {remedies.includes('mark_settled') && <Button label="Mark as settled" onPress={() => setMarking(true)} />}

        <Button label="Close" variant="quiet" onPress={onClose} />
      </View>
    );
  }

  // -- normal: pick a rail -------------------------------------------------

  const { rails } = flow.options;
  // Nothing here moves another currency, so what's paid in one can only be marked.
  const elsewhere = byMarking && paidIn.currency !== currency;
  return (
    <View style={s.sheet}>
      {above}
      <Text style={s.title}>Pay {recipient.displayName}</Text>
      {byMarking && rails.length === 1 && !together && (
        <Text style={s.body}>
          Pay {recipient.displayName} however you like: cash, a bank transfer, any app. Sattle doesn’t move{' '}
          {currencyWord(currency)}, so once you’ve paid, mark it settled.
        </Text>
      )}
      {together ? together.lines : <SettleAmount choice={choice} />}

      {rails.filter((option) => !elsewhere || option.rail === 'manual').map((option) => (
        <Button
          key={option.rail}
          label={option.label}
          // That one's label is the address itself.
          track={option.rail === 'lightning_address' ? 'Pay their Lightning address' : undefined}
          // A greyed-out button says why, not what it would have done.
          hint={option.availability.available ? option.detail : (option.availability.reason ?? option.detail)}
          variant={option.rank === 1 || elsewhere ? 'primary' : 'secondary'}
          busy={flow.busy}
          // Nothing to pay until the part typed in is one that can be.
          disabled={!option.availability.available || choice.amount === null}
          onPress={() => choice.amount !== null && flow.choose(option.rail, choice.amount, choice.original)}
        />
      ))}

      {flow.error && <ErrorState message={flow.error.message} error={flow.error} />}
    </View>
  );
}

/** What the reminder asks the person owed to do, in terms of the ways this payer could then pay them. */
function howToGetPaid(ways: PayWays): string {
  if (!ways.lightning) return 'Add your UPI ID in Sattle, under Account, so I can pay you.';
  return ways.upi
    ? 'Set up getting paid in Sattle, under Account, so I can pay you.'
    : 'Set up getting paid in Sattle, under Account, so I can pay you.';
}

const useStyles = makeStyles((color) => ({
  sheet: { padding: space.xl, gap: space.sm },
  title: { ...type.title, color: color.ink, marginBottom: space.xs },
  body: { ...type.body, color: color.inkMuted, marginBottom: space.md },
  input: {
    height: 46,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    ...type.body,
    color: color.ink,
    backgroundColor: color.paper,
    marginBottom: space.sm,
  },
  inputError: { borderColor: color.danger },
  error: { ...type.caption, color: color.danger, marginBottom: space.sm },
  fieldNote: { ...type.caption, color: color.inkFaint, marginBottom: space.sm },
  inviteResult: { gap: space.xs, marginLeft: space.xs, marginBottom: space.sm },
  inviteNote: { ...type.caption, color: color.inkMuted },
  inviteUrl: { ...type.amountSm, color: color.inkFaint },

  waiting: { alignItems: 'center', gap: space.sm, paddingVertical: space.xl },
  waitingInline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, marginTop: space.md },
  amountBlock: { alignItems: 'center', gap: space.xs, marginBottom: space.md },
  amount: { ...type.amountLg, color: color.ink },
  copiedId: { ...type.amountMd, color: color.ink, marginBottom: space.sm },
  waitingStep: { ...type.body, color: color.ink },
  waitingNote: { ...type.caption, color: color.inkFaint, textAlign: 'center' },

  receipt: {
    backgroundColor: color.surfaceSunken,
    borderRadius: radius.md,
    padding: space.md,
    gap: 2,
    marginBottom: space.md,
  },
  receiptRows: {
    backgroundColor: color.surfaceSunken,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    marginBottom: space.md,
  },
  receiptLabel: { ...type.caption, color: color.inkFaint },
  receiptValue: { ...type.amountSm, color: color.inkMuted },
}));

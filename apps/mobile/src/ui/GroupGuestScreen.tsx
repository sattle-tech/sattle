/**
 * The group page: what someone sees when they open /g/<token>.
 *
 * The pay page shows one debt. This shows the group: every spend with each
 * person's share, and who owes whom, so anyone in the chat the link went to
 * can check the numbers and pay what they owe. No app, no account.
 *
 * It only reads. Paying with Lightning hands one debt to the pay page
 * (GuestPayScreen), which is where the invoice is made and the wallet opens.
 * Paying by UPI, offered when the person owed allows it from shared links,
 * opens the UPI app or shows a QR here; then the page says it was paid,
 * which settles it at once. The person owed can undo it in the app if it
 * never arrived. A browser hears nothing back from a UPI app, so when
 * someone comes back from one the page asks whether the payment went
 * through, and it still asks if the tab was reloaded while they were away
 * (useBackFromUpi). Mark as paid is for money that went another way, cash or
 * UPI to a phone number: it needs nothing set up by the person owed, only
 * that they've joined, so there is someone to undo it, and it settles the
 * debt at once too. The page can't change the group's spends, and it can't
 * tell who is looking, so every debt gets the same buttons: paying someone
 * else's is allowed. In a group kept in dollars nothing can be paid from
 * here (settledByMarking), so Mark as paid is all there is.
 *
 * It is also the way in. Join group, at the top beside the group's name,
 * opens /join/<token>, with the same token, where someone says which of the
 * people in the group they are and is in, or asks to be, if the group
 * approves joins (JoinScreen). For someone who has joined, that opens the
 * group.
 *
 * Mostly this is a page in a browser. On an Android phone with the app, the
 * link opens the app instead, and someone who isn't in the group gets this
 * same page inside it (`onBack`, `onJoin`): having the app installed doesn't
 * take away what holding the link shows.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import {
  SattleError,
  formatAmount,
  joinPath,
  settledByMarking,
  upiPayUri,
  type GroupGuestDebt,
  type GroupGuestExpense,
  type UpiPayee,
} from '@sattle/core';
import { useScreenView } from '../analytics/useScreenView';
import { carryRead } from '../data/carriedRead';
import { GROUP_PAGE_HEAD_MS, reads } from '../data/reads';
import { useAppData, useReadAhead } from '../data/useAppData';
import { useActionKeys, useClient, useRead } from '../react/SattleProvider';
import { useBackFromUpi } from '../react/useBackFromUpi';
import { useBack } from './backNavigation';
import { GuestPayScreen } from './GuestPayScreen';
import { copyToPayLine, UpiPanel } from './UpiPanel';
import { Amount, Avatar, Button, Card, Divider, ErrorState, Loading, Screen, SectionLabel } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';

export interface GroupGuestScreenProps {
  /** From /g/<token>. The only thing the page knows on arrival. */
  token: string;
  /** In the app: back to the app's own screens. A browser has nowhere of ours to go back to. */
  onBack?: () => void;
  /** In the app: on to its join screen. Without it Join is a link to /join/<token>, which is what a browser needs. */
  onJoin?: () => void;
}

const REFRESH_MS = 4000;
/** Who the link offers to join as is asked for again, on coming back to this page, only once it's this old. */
const JOIN_AHEAD_FRESH_MS = 30_000;

export function GroupGuestScreen({ token, onBack, onJoin }: GroupGuestScreenProps) {
  useScreenView('Group page', { inApp: onBack !== undefined });
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  // In the app, the screen before this read it ahead (DemoApp's SharedGroup), and it opens on
  // that. It asks again all the same, and a link turned off since shows as that.
  const { data, loading, error, reload, refresh } = useRead(reads.groupPage(token), { maxAge: GROUP_PAGE_HEAD_MS });
  // Join group is the way on from here: who the link offers to join as is read ahead, so the
  // join screen opens on the list. In a browser Join is a real link and the app loads afresh,
  // so there the answer is carried over the page load as well (carriedRead.ts).
  useReadAhead(
    (warm) => {
      const read = reads.joinView(token);
      void warm(read, JOIN_AHEAD_FRESH_MS).then(() => {
        const kept = appData.recall(read.key);
        if (kept && !onJoin) carryRead(read.key, kept.value, kept.at);
      });
    },
    [token, onJoin === undefined]
  );
  /** The pay link for the debt being paid. While set, the pay page is up. */
  const [paying, setPaying] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  // A ref as well as the state: two taps can land before the state has updated.
  const settling = useRef(false);
  const [failed, setFailed] = useState<{ ref: string; message: string } | null>(null);
  /** The debt being paid by UPI, and who to pay, once the page has asked. */
  const [upi, setUpi] = useState<{ ref: string; payee: UpiPayee | null } | null>(null);
  const keys = useActionKeys();
  const [saying, setSaying] = useState(false);
  /** The debt whose Mark as paid is asking "paid another way?". */
  const [marking, setMarking] = useState<string | null>(null);
  /** The debt just said to be paid here, which settled it: it has gone from the list, so the page says what happened. */
  const [said, setSaid] = useState<Pick<GroupGuestDebt, 'from' | 'to' | 'amount'> | null>(null);
  /** The debt someone left this page to pay in a UPI app, once they're back: the one to ask about. */
  const back = useBackFromUpi(`g/${token}`);

  /** Back from the pay page to the group, by its button or the back button. */
  const closePay = () => {
    setPaying(null);
    refresh();
  };
  // An overlay: it takes the back button before this page's own, and in a browser it has a history
  // entry of its own, so going back from paying comes back here rather than leaving the page.
  useBack(paying ? closePay : undefined, true);

  // Someone else in the chat may pay while this is open. Keep the list current.
  useEffect(() => {
    if (paying) return;
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refresh();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [refresh, paying]);

  // One debt at a time: a second Settle while the first is starting would swap the pay page under the reader.
  const settle = async (ref: string) => {
    if (settling.current) return;
    settling.current = true;
    setStarting(ref);
    setFailed(null);
    try {
      setPaying((await client.payFromGroupLink(token, ref)).token);
    } catch (e) {
      setFailed({ ref, message: e instanceof Error ? e.message : 'Couldn’t start that. Try again.' });
      // Most likely it was just paid by someone else: show what's owed now.
      refresh();
    } finally {
      settling.current = false;
      setStarting(null);
    }
  };

  const openUpi = async (ref: string) => {
    if (upi?.ref === ref) {
      back.answered();
      return setUpi(null);
    }
    // Paying another debt is moving on from the one they came back from. Still asking about that
    // one, the next refresh would open its panel again, over this one.
    if (back.back !== null && back.back !== ref) back.answered();
    setFailed(null);
    setMarking(null);
    setUpi({ ref, payee: null });
    try {
      const payee = await client.getGroupLinkUpi(token, ref);
      setUpi((now) => (now?.ref === ref ? { ref, payee } : now));
    } catch (e) {
      setUpi(null);
      back.answered();
      setFailed({ ref, message: e instanceof Error ? e.message : 'Couldn’t get the UPI details. Try again.' });
      refresh();
    }
  };

  // A tab that was reloaded while they were in the UPI app comes back with every panel shut. Open
  // the one for the debt they left to pay, so the question has its debt. If that debt was settled
  // meanwhile, there is nothing left to ask.
  const cameBackFor = back.back;
  useEffect(() => {
    if (cameBackFor === null || !data) return;
    const debt = data.debts.find((d) => d.ref === cameBackFor);
    if (!debt?.upi) return back.answered();
    if (upi?.ref !== cameBackFor) void openUpi(cameBackFor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameBackFor, data]);

  /** The debt as the page shows it, for saying what was settled once it has gone from the list. */
  const debtOf = (ref: string) => data?.debts.find((d) => d.ref === ref);

  // Settles it at once. The person owed can undo it if it never arrived.
  const sayPaid = async (ref: string) => {
    setSaying(true);
    setFailed(null);
    const debt = debtOf(ref);
    try {
      await keys.run('upi-paid', { token, ref }, (k) => client.groupLinkPaidByUpi(token, ref, k));
      setUpi(null);
      back.answered();
      if (debt) setSaid(debt);
    } catch (e) {
      setFailed({ ref, message: e instanceof Error ? e.message : 'Couldn’t send that. Try again.' });
    } finally {
      setSaying(false);
      refresh();
    }
  };

  // One question open at a time: paying by UPI and having paid another way are two answers for the same debt.
  const openMarking = (ref: string) => {
    if (marking === ref) return setMarking(null);
    if (upi) {
      setUpi(null);
      back.answered();
    }
    setFailed(null);
    setMarking(ref);
  };

  // Settles it at once too.
  const markPaid = async (ref: string) => {
    setSaying(true);
    setFailed(null);
    const debt = debtOf(ref);
    try {
      await keys.run('mark-paid', { token, ref }, (k) => client.markPaidFromGroupLink(token, ref, k));
      setMarking(null);
      if (debt) setSaid(debt);
    } catch (e) {
      setFailed({ ref, message: e instanceof Error ? e.message : 'Couldn’t send that. Try again.' });
    } finally {
      setSaying(false);
      refresh();
    }
  };

  if (paying) {
    return (
      <View style={s.payPage}>
        <GuestPayScreen token={paying} fromGroup />
        <View style={s.backBar}>
          <Button
            label={`Back to ${data?.groupName ?? 'the group'}`}
            track="Back to the group"
            onPress={closePay}
          />
        </View>
      </View>
    );
  }

  if (loading) {
    return (
      <Screen title="Sattle" onBack={onBack}>
        <Loading lines={3} />
      </Screen>
    );
  }

  if (error || !data) {
    // A link that was replaced or turned off stays dead; only a network failure is worth retrying.
    const retry = error instanceof SattleError && error.code === 'network' ? reload : undefined;
    return (
      <Screen title="Sattle" onBack={onBack}>
        <ErrorState message={error?.message ?? 'Couldn’t load this group.'} error={error} onRetry={retry} />
      </Screen>
    );
  }

  const spends = [...data.expenses].reverse();

  return (
    <Screen
      title={data.groupName}
      subtitle={`${spends.length} ${spends.length === 1 ? 'spend' : 'spends'} · shared by link`}
      onBack={onBack}
      right={
        // The way in, for the people who belong here. Inside the app, its own join screen; in a
        // browser, a real link and not a change of screen: Back returns here, and a phone with the
        // app installed can hand /join/ links to it.
        onJoin ? (
          <Button label="Join group" track="Join the group" variant="primary" onPress={onJoin} />
        ) : (
          <Button label="Join group" track="Join the group" variant="primary" href={joinPath(token)} />
        )
      }
    >
      <View>
        <SectionLabel>Who owes what</SectionLabel>
        {said && (
          <View style={[s.asked, { marginBottom: space.sm }]}>
            <Text style={s.askedTitle}>Marked as paid</Text>
            <Text style={s.caption}>
              {said.from} paid {said.to} {formatAmount(said.amount, data.currency)}. {said.to} can undo it if it didn’t
              arrive.
            </Text>
          </View>
        )}
        {data.debts.length === 0 ? (
          <Card>
            <Text style={s.body}>All settled. Nobody owes anything.</Text>
          </Card>
        ) : (
          <View style={{ gap: space.sm }}>
            {data.debts.map((debt) => (
              <DebtCard
                key={debt.ref}
                debt={debt}
                currency={data.currency}
                groupName={data.groupName}
                busy={starting === debt.ref}
                disabled={starting !== null && starting !== debt.ref}
                error={failed?.ref === debt.ref ? failed.message : null}
                onSettle={() => settle(debt.ref)}
                upi={upi?.ref === debt.ref ? { payee: upi.payee, saying, asked: back.back === debt.ref } : null}
                onUpi={() => openUpi(debt.ref)}
                onLeftForUpi={() => back.leaving(debt.ref)}
                onPaidByUpi={() => sayPaid(debt.ref)}
                onNotPaid={back.answered}
                marking={marking === debt.ref ? { saying } : null}
                onMark={() => openMarking(debt.ref)}
                onMarkedPaid={() => markPaid(debt.ref)}
              />
            ))}
          </View>
        )}
      </View>

      <View>
        <SectionLabel>Spends</SectionLabel>
        {spends.length === 0 ? (
          <Text style={s.note}>Nothing has been added yet.</Text>
        ) : (
          <Card style={{ padding: 0 }}>
            {spends.map((expense, i) => (
              <View key={`${expense.createdAt}-${i}`}>
                {i > 0 && <Divider />}
                <Spend expense={expense} currency={data.currency} />
              </View>
            ))}
          </Card>
        )}
      </View>

      <Text style={s.note}>
        {settledByMarking(data.currency)
          ? 'You’re seeing this group through its shared link. Once you’ve paid what you owe, mark it as paid here. Only the people in the group can change it.'
          : 'You’re seeing this group through its shared link. You can pay what you owe from here, but only the people in the group can change it.'}
      </Text>
    </Screen>
  );
}

function DebtCard({
  debt,
  currency,
  groupName,
  busy,
  disabled,
  error,
  onSettle,
  upi,
  onUpi,
  onLeftForUpi,
  onPaidByUpi,
  onNotPaid,
  marking,
  onMark,
  onMarkedPaid,
}: {
  debt: GroupGuestDebt;
  currency: string;
  groupName: string;
  busy: boolean;
  /** Another debt's payment is starting. */
  disabled: boolean;
  error: string | null;
  onSettle: () => void;
  /**
   * Open when this debt is being paid by UPI; `payee` is null while the page asks who to pay.
   * `asked` once they are back from a UPI app the page handed them to: it asks what happened.
   */
  upi: { payee: UpiPayee | null; saying: boolean; asked: boolean } | null;
  onUpi: () => void;
  /** The link is being handed to a UPI app. */
  onLeftForUpi: () => void;
  onPaidByUpi: () => void;
  /** They came back and the payment hadn't gone through. Back to paying. */
  onNotPaid: () => void;
  /** Open when Mark as paid is asking whether it was paid another way. */
  marking: { saying: boolean } | null;
  /** Opens that question, or closes it. */
  onMark: () => void;
  onMarkedPaid: () => void;
}) {
  const color = useColors();
  const s = useStyles();
  const canPay = debt.payable || debt.upi;
  const canMark = debt.markable;
  // Dollars are paid outside Sattle, every time: marking it paid isn't the other way, it's the way.
  const byMarking = settledByMarking(currency);
  return (
    <Card style={{ padding: space.md, gap: space.sm }}>
      <View style={s.debtRow}>
        <Avatar name={debt.from} />
        <View style={{ flex: 1 }}>
          <Text style={s.debtText}>
            {debt.from} owes {debt.to}
          </Text>
          <Amount minor={debt.amount} currency={currency} size="sm" />
        </View>
      </View>
      {!debt.payable && !debt.upi && (
        <Text style={s.indented}>
          {byMarking
            ? debt.markable
              ? `Pay ${debt.to} however you like, then mark it as paid.`
              : `Pay ${debt.to} however you like. Someone in the group marks it settled in the app.`
            : debt.markable
              ? `${debt.to} can’t be paid here yet. If you’ve paid them another way, mark it as paid.`
              : `${debt.to} can’t be paid here yet. Settle with them directly.`}
        </Text>
      )}
      {(canPay || canMark) && (
        <View style={[s.payButtons, s.indentedBlock]}>
          {canPay && debt.upi && (
            <Button label="Pay by UPI" variant={upi ? 'secondary' : 'primary'} disabled={disabled} onPress={onUpi} />
          )}
          {canPay && debt.payable && (
            <Button
              label="Pay with Lightning"
              variant={debt.upi ? 'secondary' : 'primary'}
              busy={busy}
              disabled={disabled}
              onPress={onSettle}
            />
          )}
          {/* Beside a way to pay, it stays out of the way; with none, it is what there is to do. */}
          {canMark && (
            <Button
              label="Mark as paid"
              variant={canPay ? 'quiet' : 'secondary'}
              disabled={disabled}
              onPress={onMark}
            />
          )}
        </View>
      )}
      {upi && (
        <View style={[s.indentedBlock, { gap: space.sm }]}>
          {upi.asked ? (
            // Asked the moment they're back, so paying and then seeing nothing change isn't how it ends.
            // Their yes is only their word here, as the page has no login: the person owed can undo it.
            <View style={s.asked}>
              <Text style={s.askedTitle}>Did the payment go through?</Text>
              <Text style={s.caption}>
                Your UPI app doesn’t tell this page what happened. If you paid {debt.to} the{' '}
                {formatAmount(debt.amount, currency)}, say so here. That settles it, and {debt.to} can undo it if it
                didn’t arrive.
              </Text>
              <Button label="Yes, I’ve paid" variant="primary" busy={upi.saying} onPress={onPaidByUpi} />
              <Button label="No, it didn’t go through" variant="quiet" disabled={upi.saying} onPress={onNotPaid} />
            </View>
          ) : upi.payee ? (
            <>
              <UpiPanel
                payee={upi.payee}
                uri={upiPayUri({ upiId: upi.payee.upiId, name: upi.payee.name, amount: debt.amount, note: groupName })}
                onOpened={onLeftForUpi}
              />
              <Text style={s.caption}>
                {Platform.OS === 'web'
                  ? copyToPayLine(formatAmount(debt.amount, currency))
                  : `Pay ${formatAmount(debt.amount, currency)}, then tap below.`}{' '}
                That settles it, and {debt.to} can undo it if it didn’t arrive.
              </Text>
              <Button label="I’ve paid" variant="primary" busy={upi.saying} onPress={onPaidByUpi} />
            </>
          ) : (
            <Loading lines={2} />
          )}
        </View>
      )}
      {marking && canMark && (
        // Their yes is only their word, as with UPI: the page has no login, and the person owed can undo it.
        <View style={[s.indentedBlock, s.asked]}>
          <Text style={s.askedTitle}>
            Paid {debt.to}
            {byMarking ? '' : ' another way'}?
          </Text>
          <Text style={s.caption}>
            {byMarking ? 'Cash, a bank transfer, any app.' : 'Cash, UPI to their number, anything outside Sattle.'} If
            you paid {debt.to} the{' '}
            {formatAmount(debt.amount, currency)}, say so here. That settles it, and {debt.to} can undo it if it
            didn’t arrive.
          </Text>
          <Button label="Yes, I’ve paid" variant="primary" busy={marking.saying} onPress={onMarkedPaid} />
          <Button label="Cancel" variant="quiet" disabled={marking.saying} onPress={onMark} />
        </View>
      )}
      {error && <Text style={[s.indented, { color: color.danger }]}>{error}</Text>}
    </Card>
  );
}

function Spend({ expense, currency }: { expense: GroupGuestExpense; currency: string }) {
  const s = useStyles();
  return (
    <View style={s.spend}>
      <View style={s.spendTop}>
        <View style={{ flex: 1 }}>
          <Text style={s.spendName}>{expense.description}</Text>
          <Text style={s.spendMeta}>{expense.paidBy} paid</Text>
        </View>
        <Amount minor={expense.amount} currency={currency} size="md" />
      </View>
      <Text style={s.shares}>
        {expense.shares.map((share) => `${share.name} ${formatAmount(share.amount, currency)}`).join('  ·  ')}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  payPage: { flex: 1, backgroundColor: color.paper },
  backBar: { padding: space.lg, paddingBottom: space.xl },
  body: { ...type.body, color: color.inkMuted },
  note: { ...type.caption, color: color.inkFaint, lineHeight: 18 },
  debtRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  debtText: { ...type.body, color: color.ink },
  // Lines up under the names: avatar, gap.
  indented: { ...type.caption, color: color.inkMuted, marginLeft: 36 + space.md },
  indentedBlock: { marginLeft: 36 + space.md },
  payButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  caption: { ...type.caption, color: color.inkMuted },
  asked: { gap: space.sm, padding: space.md, borderRadius: radius.md, backgroundColor: color.accentWash },
  askedTitle: { ...type.body, fontWeight: '600', color: color.ink },
  spend: { padding: space.lg, gap: space.sm },
  spendTop: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  spendName: { ...type.body, fontWeight: '500', color: color.ink },
  spendMeta: { ...type.caption, color: color.inkFaint, marginTop: 1 },
  shares: { ...type.amountSm, color: color.inkMuted, lineHeight: 20 },
}));

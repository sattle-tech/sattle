/**
 * Scanning a bill: from the tap on the camera to the bill, and what can come up
 * in between. The camera has a screen of its own (ScanCamera.tsx), with a photo
 * or a file to choose instead, and everything else is a popup over that or over
 * the page it was started on. That's the group, which goes on to a new expense
 * with it, or Split by item, to scan again or to put a second bill after the
 * first. A bill that another app shared with this one goes the same way, and
 * only the camera is left out.
 *
 * The camera takes a group's invite as well, where the page has somewhere to go
 * with one: its QR code, as soon as it's in view. Join a group has the camera
 * for that alone (useInviteScan).
 *
 *   notice    once on a device, before the first bill: this is new, it gets
 *             things wrong, and the picture stays on the phone. One button, and
 *             no way past it but back: on an iPhone the next thing up is iOS
 *             asking for the camera, and Apple wants what comes before that to
 *             lead only there.
 *   opening   the phone's photos or files are up.
 *   getting   there's a picture, and Android's reader is still being fetched,
 *             which happens once. That begins as the camera opens.
 *   reading   the words are being read off it.
 *   asking    it was read, and there are lines here already: in place of them,
 *             or after them, as when the bar's bill comes on its own.
 *   total     only what it comes to could be read, as on a card slip.
 *   stopped   why there's no bill, and what to do about it.
 *
 * None of it touches what's on the page until there's a bill: a scan that's
 * closed, or fails, leaves everything as it was.
 *
 * What's kept of a scan in the usage record is how it went, how many lines, and
 * whether they added up. Never a name or an amount.
 */

import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Keyboard, Platform, StyleSheet, Text, View } from 'react-native';

import { formatAmount } from '@sattle/core';

import { analytics } from '../analytics/analytics';
import { APP_URL } from '../react/useSettleFlow';
import { Button, Popup } from '../ui/primitives';
import { makeStyles, radius, space, type, useColors } from '../ui/theme';
import { markTipSeen, useTipSeen } from '../ui/tips';
import { inviteOn, type Invite } from './invite';
import { fromBills } from './itemised';
import { readBills, type Bill } from './readBill';
import { ScanCamera } from './ScanCamera';
import { billScanner } from './scanner';
import { stopOf, stopWords, type Scanning, type Stop } from './scanning';

/** The camera, a photo or a file that's on the phone already, or what another app shared with this one. */
type From = 'camera' | 'photo' | 'file' | 'shared';

/** A scan asked for from outside the page: by the widget, or by sharing a bill with the app. */
export interface ScanAsk {
  from: 'camera' | 'shared';
}
/** The last one that was started. Each is an object of its own, and starts once, whichever page it's handed to by then. */
let begun: ScanAsk | undefined;

/** The scans that are up, of whichever page's, but for one that only looks for an invite. */
const up = new Set<object>();
/** Whether there's a bill being scanned. */
export const isScanning = () => up.size > 0;

type Stage =
  | { at: 'idle' | 'opening' | 'reading' }
  | { at: 'notice'; from: From }
  | { at: 'getting'; done: number }
  | { at: 'asking'; bills: Bill[] }
  | { at: 'total'; total: number; bill: Bill; from: From }
  | { at: 'stopped'; why: Stop; from: From };

export interface BillScan {
  /** Null where a bill can't be scanned: there's no camera to show. */
  camera: { onPress: () => void } | null;
  /** Straight to the phone's photos. */
  photo: (() => void) | null;
  /** What's up over the page, to put last on it. */
  popup: React.ReactNode;
}

/** What a scan comes to, for the page to take from there. */
export type ScanEnd =
  /** It was read, or each of them was. `add` is its lines after the ones there are, and not in place of them. */
  | { kind: 'bill'; bills: Bill[]; how: 'replace' | 'add' }
  /** Only the total could be, and they'll have that. */
  | { kind: 'total'; bill: Bill; total: number }
  /** They'll type the items in. */
  | { kind: 'type' };

/** Where it was, as the bill has it. With two of them, the first that says. */
export const placeOf = (end: ScanEnd) => (end.kind === 'type' ? '' : ((end.kind === 'bill' ? end.bills.find((b) => b.place) : end.bill)?.place ?? ''));

/** Whether bills can be scanned in a group kept in `currency`: in rupees, on a phone that can. */
export const scansBills = (currency: string | undefined) => currency === 'INR' && billScanner !== null;

const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;
const listed = (bills: readonly Bill[]) => bills.reduce((n, b) => n + b.items.length, 0);

/** The camera on Join a group, for an invite and nothing else. In any currency: there's no group yet. */
export const useInviteScan = (onInvite: (invite: Invite) => void): Pick<BillScan, 'camera' | 'popup'> =>
  useScan({ can: billScanner !== null, onInvite });

export const useBillScan = ({ currency, ...rest }: Omit<ScanOptions, 'can' | 'onEnd'> & {
  /** The group's. Without one, as while it's still being read, there's no camera. */
  currency: string | undefined;
  onEnd: (end: ScanEnd) => void;
}): BillScan => useScan({ can: scansBills(currency), ...rest });

interface ScanOptions {
  /** Whether there's a camera here at all. */
  can: boolean;
  /** How many lines are on the bill already. */
  here?: number;
  /** Whether there's anything typed that starting the app again would lose. */
  typed?: boolean;
  asked?: ScanAsk;
  /** Absent where a bill has nowhere to go: only an invite is looked for. */
  onEnd?: (end: ScanEnd) => void;
  /** Absent where an invite has nowhere to go: only a bill is looked for. */
  onInvite?: (invite: Invite) => void;
}

function useScan({ can, here = 0, typed = false, asked, onEnd, onInvite }: ScanOptions): BillScan {
  const color = useColors();
  const s = useStyles();
  const seen = useTipSeen('scanBill');
  const [stage, setStage] = useState<Stage>({ at: 'idle' });
  /** Which time round the camera's screen is up for, or 0 when it isn't. Each time has a camera of its own. */
  const [looking, setLooking] = useState(0);
  // As they are when the bill's been read, not as they were when the camera was tapped.
  const latest = useRef({ here, onEnd, onInvite });
  latest.current = { here, onEnd, onInvite };
  /** Each picture's number. What comes back for one that's been left is for nobody. */
  const turn = useRef(0);
  useEffect(
    () => () => {
      turn.current++;
    },
    []
  );

  const on = looking > 0 || stage.at !== 'idle';
  const forBill = on && onEnd !== undefined;
  useEffect(() => {
    if (!forBill) return;
    const mine = {};
    up.add(mine);
    return () => void up.delete(mine);
  }, [forBill]);

  const record = (outcome: string, more?: Record<string, unknown>) => analytics.action('scan bill', { outcome, ...more });

  const leave = () => {
    turn.current++;
    setStage({ at: 'idle' });
    setLooking(0);
  };
  const end = (how: ScanEnd) => () => {
    leave();
    latest.current.onEnd?.(how);
  };
  const joins = (invite: Invite, from: From) => {
    record('invite', { from });
    leave();
    latest.current.onInvite?.(invite);
  };
  /** Back to the camera, with a new picture to take. Or, started without it, back to the page. */
  const back = () => {
    if (!looking) return leave();
    turn.current++;
    setStage({ at: 'idle' });
    setLooking(looking + 1);
  };

  /** Has a picture taken, or chosen, and reads it. Without `take`, reads the last one: that couldn't be done yet. */
  const run = async (from: From, take?: () => Promise<boolean>) => {
    const scanner = billScanner;
    if (!scanner) return;
    const mine = ++turn.current;
    const left = () => mine !== turn.current;
    const stop = (why: Stop) => {
      record(why, { from });
      setStage({ at: 'stopped', why, from });
    };
    // The phone's own photos and files say for themselves that they're up.
    setStage({ at: from === 'photo' || from === 'file' ? 'opening' : 'reading' });
    try {
      const taken = !take || (await take());
      if (left()) return;
      if (!taken) {
        if (from === 'shared') return stop('nothing');
        record('closed', { from });
        setStage({ at: 'idle' });
        return;
      }
      setStage({ at: 'reading' });
      await scanner.prepare((done) => {
        if (!left()) setStage({ at: 'getting', done });
      });
      if (left()) return;
      setStage({ at: 'reading' });
      const began = Date.now();
      const pages = await scanner.read();
      if (left()) return;
      const invite = latest.current.onInvite && inviteOn(pages, APP_URL);
      if (invite) return joins(invite, from);
      if (!latest.current.onEnd) return stop('nothing');
      const bills = readBills(pages);
      const bill = bills[0]!;
      const ms = Date.now() - began;
      if (bill.items.length > 0) {
        const charges = bills.reduce((n, b) => n + b.charges.length, 0);
        record('read', { from, bills: bills.length, items: listed(bills), charges, addsUp: fromBills(bills).slips.every((s) => s.scanned!.fits), ms });
        if (latest.current.here === 0) return end({ kind: 'bill', bills, how: 'replace' })();
        // It's about what's on the page, so it's asked over that.
        setLooking(0);
        setStage({ at: 'asking', bills });
      } else if (bill.total !== null) {
        record('total only', { from, ms });
        if (latest.current.here > 0) setLooking(0);
        setStage({ at: 'total', total: bill.total, bill, from });
      } else stop('nothing');
    } catch (e) {
      if (left()) return;
      const why = stopOf(e);
      // What was shared is gone once it's been opened, so there's no trying that again.
      stop(from === 'shared' && why === 'failed' ? 'nothing' : why);
    }
  };

  const begin = (from: From) => {
    switch (from) {
      case 'camera':
        turn.current++;
        setStage({ at: 'idle' });
        setLooking(looking + 1);
        // Android's reader can be on its way while they're lining the bill up. If it can't come, the scan says so.
        void billScanner?.prepare().catch(() => {});
        return;
      case 'photo':
        return void run('photo', billScanner?.choose);
      case 'file':
        return void run('file', billScanner?.browse);
      case 'shared':
        setLooking(0);
        return void run('shared', billScanner?.receive ?? (async () => false));
    }
  };
  /** Another picture, the way the last one came. */
  const again = (from: From) => (looking ? back() : begin(from));

  const start = (from: From) => {
    Keyboard.dismiss();
    // They've found the camera, so there's no need to be told of it. A bill that's shared came another way.
    if (onEnd && from !== 'shared') markTipSeen('scanCamera');
    if (seen || !onEnd) begin(from);
    else setStage({ at: 'notice', from });
  };

  useEffect(() => {
    // The notice waits to hear whether it's been seen, so it isn't shown twice.
    if (!asked || asked === begun || !can || seen === undefined) return;
    begun = asked;
    // One that's under way already is what the widget was tapped for. A bill that's shared is another one.
    if (asked.from === 'shared' || (stage.at === 'idle' ? !looking : stage.at === 'stopped')) start(asked.from);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, can, seen]);

  // An iPhone has no live regions, so what comes up is said aloud there.
  const words = wordsFor(stage, here, onEnd !== undefined);
  const said = words && [words.title, ...words.body].filter(Boolean).join('. ');
  useEffect(() => {
    if (Platform.OS === 'ios' && said) AccessibilityInfo.announceForAccessibility(said);
  }, [said]);

  const popup = (): React.ReactNode => {
    if (!words) return null;
    const body = words.body.map((line) => (
      <Text key={line} style={s.body}>
        {line}
      </Text>
    ));
    // An invite is pasted instead, on the page this is over.
    const instead = onEnd && <Button label="Type the items in" variant="quiet" onPress={end({ kind: 'type' })} />;
    switch (stage.at) {
      case 'notice':
        return (
          <Popup
            title={words.title}
            onBack={leave}
            buttons={
              <Button
                label="Continue"
                variant="primary"
                onPress={() => {
                  markTipSeen('scanBill');
                  begin(stage.from);
                }}
              />
            }
          >
            {body}
          </Popup>
        );
      case 'getting':
        return (
          <Popup title={words.title} onBack={back} buttons={<Button label="Cancel" variant="quiet" onPress={back} />}>
            {body}
            <View
              style={s.track}
              accessibilityRole="progressbar"
              accessibilityLabel={words.title}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(stage.done * 100)}
            >
              <View style={[s.done, { width: `${Math.round(stage.done * 100)}%` }]} />
            </View>
          </Popup>
        );
      case 'reading':
        return (
          <Popup onBack={back} buttons={<Button label="Cancel" variant="quiet" onPress={back} />}>
            <View style={s.reading}>
              <ActivityIndicator color={color.accent} />
              <Text style={s.readingText}>{words.title}</Text>
            </View>
          </Popup>
        );
      case 'asking':
        return (
          <Popup
            title={words.title}
            onClose={leave}
            buttons={
              <>
                <Button label="Replace them" variant="primary" onPress={end({ kind: 'bill', bills: stage.bills, how: 'replace' })} />
                <Button label="Add to them" onPress={end({ kind: 'bill', bills: stage.bills, how: 'add' })} />
                <Button label="Keep what’s here" variant="quiet" onPress={leave} />
              </>
            }
          >
            {body}
          </Popup>
        );
      case 'total': {
        const scan = <Button label={stage.from === 'shared' ? 'Scan the bill' : 'Scan again'} onPress={() => (stage.from === 'shared' ? begin('camera') : again(stage.from))} />;
        // In place of a bill that's here already, it would take that away. After it, it's one line more.
        const line = { name: stage.bill.place ?? 'Second bill', quantity: 1, price: stage.total };
        return (
          <Popup
            title={words.title}
            onClose={back}
            buttons={
              here > 0 ? (
                <>
                  <Button label="Add it as an item" variant="primary" onPress={end({ kind: 'bill', bills: [{ ...stage.bill, items: [line], charges: [] }], how: 'add' })} />
                  {scan}
                  <Button label="Keep what’s here" variant="quiet" onPress={leave} />
                </>
              ) : (
                <>
                  <Button label="Use the total" variant="primary" onPress={end({ kind: 'total', bill: stage.bill, total: stage.total })} />
                  {scan}
                  {instead}
                </>
              )
            }
          >
            {body}
          </Popup>
        );
      }
      case 'stopped': {
        const { action } = words;
        return (
          <Popup
            title={words.title}
            onClose={back}
            buttons={
              <>
                {action && (
                  <Button
                    label={action}
                    variant="primary"
                    // Only the reader was missing: the picture's still there to be read.
                    onPress={() => (stage.why === 'offline' ? void run(stage.from) : action === 'Scan the bill' ? begin('camera') : again(stage.from))}
                  />
                )}
                {instead}
                {!action && !instead && <Button label="OK" onPress={back} />}
              </>
            }
          >
            {body}
          </Popup>
        );
      }
      default:
        return null;
    }
  };

  return {
    camera: can ? { onPress: () => start('camera') } : null,
    photo: can ? () => start('photo') : null,
    popup:
      can && on ? (
        <>
          {looking > 0 && (
            <ScanCamera
              key={looking}
              bills={onEnd !== undefined}
              invites={onInvite !== undefined}
              live={stage.at === 'idle'}
              typed={typed}
              onTake={(take) => void run('camera', () => take().then(() => true))}
              onPhotos={() => begin('photo')}
              onFiles={() => begin('file')}
              onCode={(text) => {
                const invite = stage.at === 'idle' && onInvite && inviteOn([{ lines: [], codes: [text] }], APP_URL);
                if (invite) joins(invite, 'camera');
              }}
              onClose={leave}
            />
          )}
          {popup()}
        </>
      ) : null,
  };
}

interface Words {
  title: string;
  body: string[];
  action?: ReturnType<typeof stopWords>['action'];
}

/** What's said at each stage, or null for one with nothing up. `bills` is off where only an invite is looked for. */
function wordsFor(stage: Stage, here: number, bills: boolean): Words | null {
  switch (stage.at) {
    case 'notice':
      return {
        title: stage.from === 'shared' ? 'Read a bill' : 'Scan a bill',
        body: [
          'This is new and still unstable: it can miss an item or misread a price. Check everything before you save.',
          `The bill is read on your phone. The ${stage.from === 'shared' ? 'file' : 'photo'} isn’t sent or kept.`,
        ],
      };
    case 'getting':
      return { title: 'Getting the text reader', body: ['This happens once.'] };
    case 'reading':
      return { title: bills ? 'Reading the bill…' : 'Reading the code…', body: [] };
    case 'asking':
      return { title: `${items(listed(stage.bills))} read`, body: [`You already have ${items(here)} here.`] };
    case 'total':
      return { title: 'Only the total could be read', body: [`It says ${formatAmount(stage.total, 'INR')}. The items on it couldn’t be made out.`] };
    case 'stopped': {
      const what: Scanning = !bills ? 'invite' : stage.from === 'shared' ? 'shared' : 'bill';
      const { title, body, action } = stopWords(stage.why, what);
      return { title, body: [body], action };
    }
    default:
      return null;
  }
}

const useStyles = makeStyles((color) => ({
  body: { ...type.body, color: color.inkMuted },
  reading: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  readingText: { ...type.heading, color: color.ink },
  track: { height: 6, marginTop: space.sm, borderRadius: radius.pill, backgroundColor: color.surfaceSunken, overflow: 'hidden' },
  done: { ...StyleSheet.absoluteFill, right: undefined, borderRadius: radius.pill, backgroundColor: color.accent },
}));

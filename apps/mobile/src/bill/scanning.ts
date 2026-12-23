/**
 * What scanning a bill asks of a phone, and what the app says when it can't.
 *
 * A phone has two things for it: a camera, and its own text reader. The camera
 * is on a screen of the app's (ScanCamera.tsx), and so are the ways round it: a
 * photo from the phone, or a file. The reader is the system's and runs on the
 * phone, so a bill is read there and its picture goes nowhere. On an iPhone it's
 * part of iOS; on Android it's Google Play services', which fetches it the first
 * time. scanner.native.ts has them, through modules/bill-scanner, and scanner.ts
 * is the browser's, which has neither.
 *
 * A photo or a PDF that another app shares with this one is read the same way.
 * And a picture can have a QR code on it, so the camera takes a group's invite
 * as well (invite.ts).
 *
 * Nothing here imports React Native, so it runs under vitest.
 */

import type { BillPage } from './rows';

export interface BillScanner {
  /**
   * Has the reader on the phone and ready. At once, unless it has to be
   * fetched, and then `onProgress` says how much of it is here, from 0 to 1.
   */
  prepare: (onProgress?: (done: number) => void) => Promise<void>;
  /** Asks for the camera, the first time. Throws why not, if it can't be used. */
  allow: () => Promise<void>;
  /** Opens the phone's photos. False when they were closed with nothing chosen. */
  choose: () => Promise<boolean>;
  /** Opens the phone's files, for a PDF or a picture. False likewise. */
  browse: () => Promise<boolean>;
  /**
   * Takes what another app has shared with this one, a photo or a PDF, as what was scanned. False when there's
   * nothing waiting. What says that something is, is a link (widgets/links.ts).
   */
  receive?: () => Promise<boolean>;
  /**
   * Whether the app is on the list that comes up when a photo or a PDF is shared from another app. Android's
   * alone: on an iPhone that's settled when the app is built.
   */
  offerShare?: (offered: boolean) => void;
  /** What's on what was just taken: the words, and what any QR code says. The pictures are gone once they've been read. */
  read: () => Promise<BillPage[]>;
}

/** Why there's no bill. */
export type Stop =
  /** The reader isn't on the phone yet, and couldn't be fetched. */
  | 'offline'
  | 'unsupported'
  /** What was chosen or shared can't be opened: a PDF with a password, or half a download. */
  | 'file'
  /** There was a picture, and what was looked for isn't there to make out. */
  | 'nothing'
  /** It didn't work, and there's no saying why. */
  | 'failed';

/** Why there's nothing to see on the camera's screen. */
export type NoCamera =
  /** It's off for this app, in the phone's settings. */
  | 'off'
  /** Someone else decides what this phone's camera is for: a parent, or work. */
  | 'restricted'
  | 'none'
  | 'failed';

const STOPS: Record<string, Stop> = {
  ERR_SCANNER_NOT_READY: 'offline',
  ERR_SCANNER_UNSUPPORTED: 'unsupported',
  ERR_BILL_FILE: 'file',
};
const NO_CAMERA: Record<string, NoCamera> = {
  ERR_CAMERA_OFF: 'off',
  ERR_CAMERA_RESTRICTED: 'restricted',
  ERR_NO_CAMERA: 'none',
};

const codeOf = (error: unknown) => String((error as { code?: unknown } | null)?.code);
/** Why, from what the phone's side threw. */
export const stopOf = (error: unknown): Stop => STOPS[codeOf(error)] ?? 'failed';
export const noCameraOf = (error: unknown): NoCamera => NO_CAMERA[codeOf(error)] ?? 'failed';

/** What's being scanned: a bill, one that another app shared with this one, or a group's invite. */
export type Scanning = 'bill' | 'shared' | 'invite';

export interface StopWords {
  title: string;
  body: string;
  /** What to try, before doing without. Nothing, when there's nothing to try. */
  action: 'Scan again' | 'Scan the bill' | 'Try again' | 'Open Settings' | null;
}

/** What's looked for wasn't on what was scanned. */
const NOTHING: Record<Scanning, StopWords> = {
  bill: { title: 'Couldn’t read that bill', body: 'Fit the whole bill in, flat and in good light.', action: 'Scan again' },
  shared: {
    title: 'Couldn’t find a bill in that',
    body: 'If there is one, it may be too small or too faint. You can scan the bill itself instead.',
    action: 'Scan the bill',
  },
  invite: {
    title: 'No invite there',
    body: 'Scan the group’s QR code. Someone in the group can show you theirs: Add people, then Show QR code.',
    action: 'Scan again',
  },
};

/** The way to do without a scan. */
const instead = (what: Scanning) => (what === 'invite' ? 'paste the link' : 'type the items in');

export function stopWords(why: Stop, what: Scanning = 'bill'): StopWords {
  switch (why) {
    case 'offline':
      return {
        title: 'The text reader isn’t on this phone yet',
        body: 'It has to download once, and that didn’t work. Check your connection and try again. After that it works offline.',
        action: 'Try again',
      };
    case 'unsupported':
      return { title: `This phone can’t scan ${what === 'invite' ? 'invites' : 'bills'}`, body: `You can still ${instead(what)}.`, action: null };
    case 'file':
      return what === 'shared'
        ? { title: 'Couldn’t open that file', body: 'It may be damaged, or have a password. You can scan the bill itself instead.', action: 'Scan the bill' }
        : what === 'invite'
          ? { title: 'Couldn’t open that photo', body: 'Try another, or paste the link.', action: 'Try again' }
          : { title: 'Couldn’t open that file', body: 'It may be damaged, or have a password. Try another, or type the items in.', action: 'Try again' };
    case 'nothing':
      return NOTHING[what];
    case 'failed':
      return { title: 'That didn’t work', body: `Try again, or ${instead(what)}.`, action: 'Try again' };
  }
}

/**
 * What's on the camera's screen in place of the camera. The ways round it are on
 * the same screen. `restarts` is whether turning it on starts the app again, with
 * something typed on it to lose: an iPhone does that.
 */
export function noCameraWords(why: NoCamera, what: Scanning, restarts: boolean): StopWords {
  const other = what === 'invite' ? 'choose a photo of the code' : 'choose a photo or a file';
  switch (why) {
    case 'off':
      return {
        title: 'The camera is off for Sattle',
        body: `Turn it on in Settings, or ${other}.${restarts ? ' Turning it on starts the app again, so save what you have first.' : ''}`,
        action: 'Open Settings',
      };
    case 'restricted':
      return { title: 'This phone doesn’t let Sattle use the camera', body: `You can still ${other}.`, action: null };
    case 'none':
      return { title: 'There’s no camera here', body: `You can still ${other}.`, action: null };
    case 'failed':
      return { title: 'The camera didn’t start', body: `Try again, or ${other}.`, action: 'Try again' };
  }
}

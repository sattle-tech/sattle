/**
 * A phone's bill scanner, stood in for. A browser has none, so the app built
 * for these tests takes one from the page (apps/mobile/src/bill/scanner.ts),
 * and what its camera sees (CameraView.tsx).
 *
 * It hands back what a phone's text reader does: the words on a bill, and
 * where each is on the picture. Everything from there on is the app's own,
 * the reading of the bill as much as what's on the screen.
 */

import type { BrowserContext, Page } from '@playwright/test';

/** What a picture comes to, or a photo or a file that's chosen. */
export type Scan =
  /** A bill, laid out as it's printed: the columns are where they are in the text. `qr` is what a code on it says. */
  | { bill: string; qr?: string }
  /** A few photos that were chosen together, each laid out like that. */
  | { bills: string[] }
  /** A QR code and nothing else, and what it says. */
  | { qr: string }
  /** The photos or the files are closed with nothing chosen. */
  | { closed: true }
  /** It throws this, as the phone's side does: ERR_SCAN_FAILED, say. */
  | { code: string };

export interface ScannerOptions {
  /** What each comes to, in turn, whichever way it's taken. The last one is what any more come to. */
  scans: Scan[];
  /** Why there's no camera, as the phone's side says it: ERR_CAMERA_OFF, ERR_CAMERA_RESTRICTED, or ERR_NO_CAMERA once it's been asked for. */
  camera?: string;
  /** The reader isn't on the phone yet: the first picture waits for `fetched`. */
  fetches?: boolean;
  /** Reading a picture waits for `pictureRead`. */
  slow?: boolean;
}

interface Word {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The words on a bill, in runs broken where there's a gap of two spaces or more, as a reader finds them. */
export function pageOf(bill: string): { lines: Array<{ words: Word[] }> } {
  const [across, down, tall] = [14, 34, 22];
  const lines: Array<{ words: Word[] }> = [];
  bill.split('\n').forEach((row, r) => {
    let end = -Infinity;
    for (const m of row.matchAll(/\S+/g)) {
      if (m.index - end >= 2) lines.push({ words: [] });
      lines[lines.length - 1]!.words.push({ text: m[0], x: m.index * across, y: r * down, width: m[0].length * across, height: tall });
      end = m.index + m[0].length;
    }
  });
  return { lines };
}

type Read = ReturnType<typeof pageOf> & { codes?: string[] };
/** What a scan comes to, as the phone's side has it. */
type Outcome = { pages?: Read[]; closed?: true; code?: string };

const outcomeOf = (scan: Scan): Outcome =>
  'bills' in scan
    ? { pages: scan.bills.map(pageOf) }
    : 'bill' in scan || 'qr' in scan ? { pages: [{ ...pageOf('bill' in scan ? scan.bill : ''), codes: scan.qr ? [scan.qr] : [] }] } : scan;

type Holds = {
  /** How many times the camera has opened its eye. */
  sattleLooks?: number;
  /** How many pictures there have been, and which way each came. */
  sattleTaken?: string[];
  /** Has the camera see a QR code. */
  sattleSees?: (code: string) => void;
  sattleFetched?: () => void;
  sattleRead?: () => void;
  /** What another app has shared with this one, until it's taken. */
  sattleShared?: Outcome;
  /** Whether the phone has been told to list the app for sharing with. */
  sattleOffered?: boolean;
};

/** Every page of this browser has a scanner, from its next load. */
export async function giveScanner(context: BrowserContext, { scans, camera, fetches = false, slow = false }: ScannerOptions) {
  const outcomes = scans.map(outcomeOf);
  await context.addInitScript(
    ({ outcomes, camera, fetches, slow }) => {
      const page = window as unknown as Holds & Record<string, unknown>;
      let here = !fetches;
      const fetched = new Promise<void>((resolve) => (page.sattleFetched = resolve));
      const read = new Promise<void>((resolve) => (page.sattleRead = resolve));
      let last: Outcome = {};
      const thrown = (code: string) => Object.assign(new Error(code), { code });
      const stop = ({ code }: Outcome) => {
        if (code) throw thrown(code);
      };
      const taken: string[] = (page.sattleTaken = []);
      const take = (way: string) => async () => {
        taken.push(way);
        last = outcomes[Math.min(taken.length, outcomes.length) - 1]!;
        stop(last);
        return !last.closed;
      };
      page.sattleCamera = {
        look({ onReady, onCode, onStop }: { onReady: (torch: boolean) => void; onCode: (text: string) => void; onStop: (why: { code: string }) => void }) {
          page.sattleLooks = (page.sattleLooks ?? 0) + 1;
          page.sattleSees = onCode;
          setTimeout(() => (camera ? onStop({ code: camera }) : onReady(true)));
        },
        take: take('camera'),
      };
      page.sattleBillScanner = {
        async prepare(onProgress?: (done: number) => void) {
          if (here) return;
          onProgress?.(0.4);
          await fetched;
          here = true;
        },
        async allow() {
          if (camera && camera !== 'ERR_NO_CAMERA') throw thrown(camera);
        },
        choose: take('photo'),
        browse: take('file'),
        async receive() {
          if (!page.sattleShared) return false;
          last = page.sattleShared;
          delete page.sattleShared;
          stop(last);
          return true;
        },
        offerShare: (offered: boolean) => void (page.sattleOffered = offered),
        async read() {
          if (slow) await read;
          return last.pages;
        },
      };
    },
    { outcomes, camera, fetches, slow }
  );
}

/** The links a phone opens the app on when something's shared with it: Android's own, and an iPhone's to the file. */
const SHARED = { android: 'sattle://shared-bill', iphone: 'file:///private/var/mobile/Documents/Inbox/Bill.pdf' } as const;

/** Something shared with the app from another one while it's running. */
export const share = (page: Page, what: Scan, phone: keyof typeof SHARED = 'android') =>
  page.evaluate(
    ([shared, link]) => {
      (window as unknown as Holds).sattleShared = shared;
      window.dispatchEvent(new CustomEvent('sattle-opened', { detail: link }));
    },
    [outcomeOf(what), SHARED[phone]] as const
  );

/** Once the app has taken what was shared, for when the words on screen are the same before and after. */
export const sharedIsTaken = (page: Page) => page.waitForFunction(() => !(window as unknown as Holds).sattleShared);

/** Something shared with the app while it's closed: it starts on it. */
export async function startFromShare(page: Page, what: Scan) {
  await page.addInitScript(
    ([shared, link]) => void Object.assign(window, { sattleShared: shared, sattleOpenedWith: link }),
    [outcomeOf(what), SHARED.android] as const
  );
  await page.goto('/');
}

/** Whether the phone lists the app when a photo or a PDF is shared. Undefined until it's been told either way. */
export const offered = (page: Page) => page.evaluate(() => (window as unknown as Holds).sattleOffered);

/** Takes the picture, once the camera's up and there's something to see. */
export const takePhoto = (page: Page) => page.getByRole('button', { name: 'Take photo', exact: true }).click();
/** The camera sees a QR code. */
export const showCode = (page: Page, code: string) => page.evaluate((text) => (window as unknown as Holds).sattleSees!(text), code);
/** How many times there's been a camera to look through. */
export const looks = (page: Page) => page.evaluate(() => (window as unknown as Holds).sattleLooks ?? 0);
/** Which way each picture came: 'camera', 'photo' or 'file'. */
export const taken = (page: Page) => page.evaluate(() => (window as unknown as Holds).sattleTaken ?? []);
export const fetched = (page: Page) => page.evaluate(() => (window as unknown as Holds).sattleFetched!());
export const pictureRead = (page: Page) => page.evaluate(() => (window as unknown as Holds).sattleRead!());

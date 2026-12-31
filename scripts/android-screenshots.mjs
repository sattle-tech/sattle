#!/usr/bin/env node
/**
 * Pictures of the app on an Android emulator: what android-screenshots.yml runs once one is up.
 *
 *   node scripts/android-screenshots.mjs <apk> <folder>
 *
 * The APK has to be a demo build (EXPO_PUBLIC_USE_MOCK=true): it needs no server, and everything
 * the pictures show comes with it. Each is a PNG in <folder>, numbered in the order they're looked
 * at. adb and uiautomator, which every emulator has, do all of it.
 *
 * Nothing here waits for a fixed time and hopes. A screen has been reached when the words that are
 * only on that screen are, a tap is made again if it led nowhere, and a picture is kept only if the
 * screen had stopped moving and still said the same after it. A screen that isn't reached stops the
 * run with an error, and leaves what was there instead, as failed.png and failed.xml, and the
 * phone's log, as logcat.txt, beside the pictures there are.
 *
 * So that two runs can be compared, the emulator's clock is set to one moment (the demo's expenses
 * are dated back from today), and its status bar shows a fixed time, a full battery and nothing else.
 *
 * Only ever on an emulator: it puts the app back to its first launch, which on somebody's own phone
 * would be their account gone.
 */

import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const APP = 'com.chanakya.sattle';
/** When the pictures are taken, as far as the emulator knows. */
const CLOCK = new Date('2026-09-06T09:41:00+05:30');
const ZONE = 'Asia/Kolkata';

/** How long a screen has to turn up. */
const PATIENCE = 60_000;
/** How long a tap has to lead somewhere before it's made again: a tip that came up under the finger takes it. */
const TAP_AGAIN = 12_000;
/** Between two looks, or two frames. */
const BEAT = 400;
/** Frames to wait for two alike. A text cursor never stops blinking, so this ends in a picture all the same. */
const FRAMES = 12;

/**
 * What comes up over a screen by itself, and what to tap to be rid of it: the tips the app shows
 * once (Coachmarks.tsx), and the question at first launch about being paid (GetPaidSheet.tsx).
 */
const IN_THE_WAY = [
  { shows: 'How should people pay you?', tap: 'Skip' },
  { shows: 'Skip the guide', tap: 'Skip the guide' },
  { shows: 'Got it', tap: 'Got it' },
];

// ---------------------------------------------------------------------------
// What's on the screen
// ---------------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    name ? (ENTITIES[name] ?? all) : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec))
  );

/** uiautomator's dump as a list: each thing on the screen, with its words, what a screen reader says for it, and where it is. */
export function parseScreen(xml) {
  return [...xml.matchAll(/<node((?:\s+[\w-]+="[^"]*")*)\s*\/?>/g)].flatMap(([, tag]) => {
    const attrs = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, unescape(value)]));
    const [left, top, right, bottom] = (attrs.bounds?.match(/-?\d+/g) ?? []).map(Number);
    // Nothing of it is on the screen.
    if (!(right > left && bottom > top)) return [];
    return [{ text: attrs.text ?? '', label: attrs['content-desc'] ?? '', left, top, right, bottom }];
  });
}

const matches = (want, said) => (want instanceof RegExp ? want.test(said) : want === said);
/** The first thing that says `want`, in its words or to a screen reader: exactly that, or whatever fits a pattern. */
export const find = (screen, want) => screen.find((node) => matches(want, node.text) || matches(want, node.label));

const inTheWay = (screen) => {
  const over = IN_THE_WAY.find(({ shows }) => find(screen, shows));
  return over && find(screen, over.tap);
};

/**
 * Whether what `screencap` gives without -p is mostly dark. It's four numbers (width, height, format,
 * colour space) and then the pixels, four bytes each. Read down the left edge, where a screen has
 * nothing but its background.
 */
export function isDark(raw) {
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const start = raw.length - width * height * 4;
  let sum = 0;
  let n = 0;
  for (let y = Math.round(height * 0.3); y < height * 0.8; y += 16, n += 3) {
    const at = start + (y * width + 4) * 4;
    sum += raw[at] + raw[at + 1] + raw[at + 2];
  }
  return sum / n < 96;
}

// ---------------------------------------------------------------------------
// The phone
// ---------------------------------------------------------------------------

/** `adb` runs one command and gives its output as bytes. The rest are for the tests to stand in for. */
export function createPhone({ adb, save, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now, log = console.log }) {
  const shell = async (command) => (await adb(['shell', command])).toString('utf8').trim();
  /** For what's nice to have, and no reason to stop. */
  const attempt = (command) => shell(command).catch((e) => log(`  (${command}: ${e.message.split('\n')[0]})`));

  const DUMP = '/sdcard/sattle-screen.xml';
  /** The last screen that could be read, to say where it stopped. */
  let lastXml = '';
  async function look() {
    // Deleted first: while something on the screen is moving uiautomator gives up and writes
    // nothing, and the last screen's would be read again as this one's.
    const xml = await shell(`rm -f ${DUMP}; uiautomator dump ${DUMP} >/dev/null 2>&1; cat ${DUMP}`).catch(() => '');
    if (xml) lastXml = xml;
    return parseScreen(xml);
  }

  const tapOn = ({ left, top, right, bottom }) => shell(`input tap ${Math.round((left + right) / 2)} ${Math.round((top + bottom) / 2)}`);

  /** Looks until everything wanted is on the screen with nothing over it. Null if it isn't in time. */
  async function wait(wants, patience) {
    const until = now() + patience;
    do {
      const screen = await look();
      const over = inTheWay(screen);
      if (over) {
        log(`  tapped "${over.text || over.label}", out of the way`);
        await tapOn(over);
      } else {
        const found = wants.map((want) => find(screen, want));
        if (found.every(Boolean)) return found;
      }
      await sleep(BEAT);
    } while (now() < until);
    return null;
  }

  async function missing(wants) {
    await look();
    const screen = parseScreen(lastXml);
    const names = wants.filter((want) => !find(screen, want)).map(String);
    const said = [...new Set(screen.map((node) => node.text || node.label).filter(Boolean))].slice(0, 20);
    return new Error(`Not on the screen: ${names.join(', ') || wants.map(String).join(', ')}. What was: ${said.join(' | ') || 'nothing that could be read'}`);
  }

  async function see(...wants) {
    const found = await wait(wants, PATIENCE);
    if (!found) throw await missing(wants);
    return found;
  }

  /** Taps `want` until the screen shows what that leads to. Once it has gone the tap has worked, and what's next is only slow. */
  async function tap(want, ...leadsTo) {
    const until = now() + PATIENCE;
    let [target] = await see(want);
    do {
      if (target) await tapOn(target);
      if (await wait(leadsTo, TAP_AGAIN)) return;
      target = (await look()).find((node) => find([node], want));
    } while (now() < until);
    throw await missing(leadsTo);
  }

  /** The back button, once: pressed again it would go back twice. */
  async function back(...leadsTo) {
    await shell('input keyevent KEYCODE_BACK');
    await see(...leadsTo);
  }

  /** Types one word into a field, and leaves the field. */
  async function type(field, word) {
    const until = now() + PATIENCE;
    // For a second try: half of the first may be in there.
    const empty = ['MOVE_END', ...Array(word.length * 2).fill('DEL')].map((key) => `KEYCODE_${key}`).join(' ');
    do {
      const [target] = await see(field);
      await tapOn(target);
      await shell(`input keyevent ${empty}`);
      await shell(`input text ${word}`);
      if (await wait([word], TAP_AGAIN)) return shell('input keyevent KEYCODE_ENTER');
    } while (now() < until);
    throw await missing([word]);
  }

  /**
   * Puts the keyboard away, if there is one over what's to be seen. The back button does that, but
   * with no keyboard up it leaves the screen, so both of what says there is one have to.
   */
  async function hideKeyboard() {
    const state = await shell('dumpsys input_method').catch(() => '');
    if (/mInputShown=true/.test(state) && /mIsInputViewShown=true/.test(state)) await shell('input keyevent KEYCODE_BACK');
  }

  /** The screen once it has stopped moving: a frame the same as the one before it. */
  async function still() {
    let last = await adb(['exec-out', 'screencap -p']);
    for (let i = 1; i < FRAMES; i++) {
      await sleep(BEAT);
      const next = await adb(['exec-out', 'screencap -p']);
      if (next.equals(last)) return next;
      last = next;
    }
    return last;
  }

  const taken = [];
  async function picture(name, ...shows) {
    // A tip comes up a moment after the screen it's about, so the screen is looked at again after
    // the picture. If one is over it by then, it's taken away and the picture with it.
    for (let tries = 0; tries < 5; tries++) {
      await see(...shows);
      const png = await still();
      const after = await look();
      if (inTheWay(after) || !shows.every((want) => find(after, want))) continue;
      const file = `${String(taken.length + 1).padStart(2, '0')}-${name}.png`;
      await save(file, png);
      taken.push(file);
      log(file);
      return;
    }
    throw await missing(shows);
  }

  /** No notifications, no signal strength, one time of day. Android's own demo mode, which it has for this. */
  async function quietStatusBar() {
    const demo = (command) => attempt(`am broadcast -a com.android.systemui.demo -e command ${command}`);
    await attempt('settings put global sysui_demo_allowed 1');
    await demo('enter');
    await demo('clock -e hhmm 0941');
    await demo('battery -e level 100 -e plugged false');
    await demo('network -e wifi show -e level 4 -e fully true');
    await demo('network -e mobile show -e datatype none -e level 4 -e fully true');
    await demo('notifications -e visible false');
  }

  /** The emulator made ready for the app, before it's installed. */
  async function prepare() {
    const serial = (await adb(['get-serialno'])).toString('utf8').trim();
    if (!serial.startsWith('emulator-')) throw new Error(`${serial || 'What adb has'} isn't an emulator, and this deletes what the app has kept on it.`);

    // Setting the clock takes root, which an emulator without Google Play on it gives.
    await adb(['root']).catch(() => {});
    await adb(['wait-for-device']);
    await attempt('settings put global auto_time 0');
    await attempt('settings put global auto_time_zone 0');
    await attempt(`cmd alarm set-timezone ${ZONE}`);
    await attempt(`cmd alarm set-time ${CLOCK.getTime()}`);
    const isSet = async () => Math.abs(Number(await shell('date +%s')) - CLOCK.getTime() / 1000) < 600;
    if (!(await isSet())) await attempt(`date @${CLOCK.getTime() / 1000}`);
    if (!(await isSet())) log('  The clock couldn’t be set: the dates in the pictures are counted from today.');

    // "System UI isn't responding" is a busy machine, not the app.
    await attempt('settings put global hide_error_dialogs 1');
    for (const scale of ['window_animation', 'transition_animation', 'animator_duration']) await attempt(`settings put global ${scale}_scale 0`);
    // The emulator has a keyboard of its own (enable-hw-keyboard), so the one on the screen can stay away.
    await attempt('settings put secure show_ime_with_hard_keyboard 0');
    await attempt('settings put secure stylus_handwriting_enabled 0');
  }

  /** The app as it is the first time anybody opens it. */
  async function start(apk) {
    await adb(['install', '-r', apk], { patience: 300_000 });
    await shell(`pm clear ${APP}`);
    await shell('cmd uimode night no');
    await quietStatusBar();
    await shell(`am start -W -n ${APP}/.MainActivity`);
  }

  async function turnDark() {
    await shell('cmd uimode night yes');
    // The status bar is drawn afresh for it, and forgets.
    await quietStatusBar();
    const until = now() + PATIENCE;
    // The words are the same in both, so it's told by the colour.
    while (!isDark(await adb(['exec-out', 'screencap']))) {
      if (now() > until) throw new Error('The app didn’t follow the phone into dark mode.');
      await sleep(BEAT);
    }
  }

  /** What there is to say about where it stopped. */
  async function saveFailure() {
    await adb(['exec-out', 'screencap -p']).then((png) => save('failed.png', png)).catch(() => {});
    await look();
    await save('failed.xml', Buffer.from(lastXml)).catch(() => {});
  }

  return { prepare, start, see, tap, back, type, hideKeyboard, picture, turnDark, saveFailure, taken };
}

// ---------------------------------------------------------------------------
// Round the app
// ---------------------------------------------------------------------------

/** Goa trip, in the demo's data: Om paid for dinner there, and the user owes Om. */
const GROUP = 'Goa trip';
const EXPENSE = 'Dinner at Thalassa';

/** Words that are on one screen and no other, so seeing them is being there. */
const ON = {
  tour: ['Split bills without the maths'],
  groups: ['Across all groups', GROUP],
  group: [/^Spent together/, 'Add expense'],
  addExpense: ['What was it for?', 'Paid by'],
  settleSheet: ['All of it', 'Mark as settled'],
  activity: ['Activity', /^Goa trip · /],
  account: ['Signed in on this device'],
  stats: ['Who spent what'],
};

export async function takeTour(phone) {
  await phone.see(...ON.tour);
  await phone.tap('Skip', ...ON.groups);
  await phone.picture('groups', ...ON.groups);

  await phone.tap(GROUP, ...ON.group);
  await phone.picture('group-activity', ...ON.group, EXPENSE);
  await phone.tap('Settle up', 'Why these payments?');
  await phone.picture('group-settle-up', ...ON.group, 'Why these payments?');

  await phone.tap('Add expense', ...ON.addExpense);
  await phone.type(/^Amount in /, '2400');
  await phone.type('What was it for?', 'Dinner');
  await phone.hideKeyboard();
  await phone.picture('add-expense', '2400', 'Dinner', 'Paid by');
  await phone.tap('Close without saving', 'Why these payments?');

  // It says Options when there's more than one way to pay him, as there is in the demo.
  await phone.tap(/^(Options for paying|Pay|Settle with) Om$/, ...ON.settleSheet);
  await phone.picture('settle-up', ...ON.settleSheet);
  await phone.back('Why these payments?');

  await phone.tap(/^Back( to groups)?$/, ...ON.groups);
  await phone.tap('Activity', ...ON.activity);
  await phone.picture('activity', ...ON.activity);
  await phone.tap('Account', ...ON.account);
  await phone.picture('account', ...ON.account);

  await phone.tap('Groups', ...ON.groups);
  await phone.tap(GROUP, ...ON.group);
  await phone.tap('Stats', ...ON.stats);
  await phone.picture('stats', ...ON.stats);
  await phone.tap('Back', ...ON.group);
  await phone.tap(/^Back( to groups)?$/, ...ON.groups);

  await phone.turnDark();
  await phone.picture('groups-dark', ...ON.groups);
  await phone.tap(GROUP, ...ON.group);
  await phone.picture('group-dark', ...ON.group, EXPENSE);
}

// ---------------------------------------------------------------------------

/** One adb command. ANDROID_SERIAL says which emulator, if there's more than one. */
const adb = (args, { patience = 60_000 } = {}) =>
  new Promise((resolve, reject) => {
    execFile('adb', args, { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: patience }, (error, stdout, stderr) => {
      if (error) reject(new Error(`adb ${args.join(' ')}: ${stderr.toString('utf8').trim() || stdout.toString('utf8').trim() || error.message}`));
      else resolve(stdout);
    });
  });

async function main([apk, folder]) {
  if (!apk || !folder) throw new Error('usage: node scripts/android-screenshots.mjs <apk> <folder>');
  await mkdir(folder, { recursive: true });
  const phone = createPhone({ adb, save: (name, bytes) => writeFile(path.join(folder, name), bytes) });
  await phone.prepare();

  // Written as it goes, not asked for at the end: an emulator that has died has nothing more to say.
  const logFile = path.join(folder, 'logcat.txt');
  const logcat = spawn('adb', ['logcat', '-v', 'time'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const written = pipeline(logcat.stdout, createWriteStream(logFile)).catch(() => {});
  logcat.on('error', () => {});
  try {
    await phone.start(apk);
    await takeTour(phone);
  } catch (e) {
    await phone.saveFailure();
    logcat.kill();
    await written;
    throw e;
  }
  logcat.kill();
  await written;
  await rm(logFile, { force: true });
  console.log(`${phone.taken.length} pictures in ${folder}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    () => process.exit(0),
    (e) => {
      console.error(process.env.GITHUB_ACTIONS ? `::error::${e.message.replaceAll('\n', ' ')}` : e.message);
      process.exit(1);
    }
  );
}

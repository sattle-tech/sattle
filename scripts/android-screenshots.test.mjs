// node --test scripts/*.test.mjs
// android-screenshots.mjs against a fake emulator: a few screens with the app's own words on them,
// and the ways a real one gets in the way. uiautomator has nothing to say while something moves,
// tips come up a moment after their screen and take the tap meant for what's under them, and the
// colours follow the phone into dark mode some time after it's told to.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhone, find, isDark, parseScreen, takeTour } from './android-screenshots.mjs';

const say = (...lines) => lines.map((line) => (typeof line === 'string' ? { text: line } : line));

/** What's on each screen, and where a tap on it goes. `tip`: what comes up over it once, after two looks at it. */
const SCREENS = {
  tour: { shows: say('Split bills without the maths', 'Skip'), taps: { Skip: 'groups' } },
  groups: {
    shows: say('Across all groups', 'Goa trip', 'Flat 4B', { label: 'Groups' }, { label: 'Activity' }, { label: 'Account' }),
    taps: { 'Goa trip': 'group', Activity: 'activity', Account: 'account' },
    tip: say('How should people pay you?', 'Skip'),
  },
  group: {
    shows: say({ label: 'Back to groups' }, { label: 'Stats' }, 'Spent together ₹25,200 · your share ₹6,300', 'Settle up', 'Dinner at Thalassa', 'Add expense'),
    taps: { 'Back to groups': 'groups', 'Settle up': 'owed', Stats: 'stats', 'Add expense': 'form' },
    tip: say('See where the money went', 'Got it'),
  },
  owed: {
    shows: say({ label: 'Back to groups' }, 'Spent together ₹25,200 · your share ₹6,300', 'Why these payments?', { text: 'Options', label: 'Options for paying Om' }, 'Add expense'),
    taps: { 'Back to groups': 'groups', 'Options for paying Om': 'sheet', 'Add expense': 'form' },
  },
  form: {
    shows: say({ label: 'Close without saving' }, { label: 'Amount in rupees' }, { label: 'What was it for?' }, 'Paid by'),
    taps: { 'Close without saving': 'owed' },
    tip: say('Who paid?', { text: 'Skip', label: 'Skip the guide' }),
  },
  sheet: { shows: say('Pay Om', 'All of it', 'Mark as settled'), taps: {}, back: 'owed' },
  activity: { shows: say('Activity', 'Goa trip · Om paid', { label: 'Account' }), taps: { Account: 'account' } },
  account: { shows: say('Signed in on this device', { label: 'Groups' }), taps: { Groups: 'groups' } },
  stats: { shows: say({ label: 'Back' }, 'Who spent what'), taps: { Back: 'group' }, tip: say('Who paid, or whose share', { text: 'Skip', label: 'Skip the guide' }) },
};

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.codePointAt(0)};`);
/** One to a row, 100 tall, as wide as the screen. */
const dump = (nodes) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes
    .map((n, i) => `<node index="${i}" text="${escape(n.text ?? '')}" content-desc="${escape(n.label ?? '')}" clickable="true" bounds="[0,${i * 100}][1080,${i * 100 + 100}]" />`)
    .join('')}</hierarchy>`;

const raw = (shade) => {
  const [width, height] = [8, 100];
  const bytes = Buffer.alloc(16 + width * height * 4, shade);
  bytes.writeUInt32LE(width, 0);
  bytes.writeUInt32LE(height, 4);
  return bytes;
};

function fakeEmulator({ serial = 'emulator-5554', broken = [], slow = {} } = {}) {
  const s = { on: null, looks: 0, seenTips: new Set(), typed: [], night: false, darkIn: 3, frame: 0, time: 0, commands: [] };
  const pictures = new Map();
  const over = () => {
    const { tip } = SCREENS[s.on];
    return tip && !s.seenTips.has(s.on) && s.looks >= 2 ? tip : null;
  };
  /** One that's slow has only its first line until then. */
  const shown = () => (s.time - s.since < (slow[s.on] ?? 0) ? SCREENS[s.on].shows.slice(0, 1) : SCREENS[s.on].shows);
  const showing = () => over() ?? [...shown(), ...s.typed.map((text) => ({ text }))];
  const go = (to) => {
    if (broken.includes(to)) return;
    Object.assign(s, { on: to, since: s.time, looks: 0, typed: [] });
  };
  const adb = async (args) => {
    const command = args.join(' ');
    s.commands.push(command);
    s.time += 50;
    const [, x, y] = /input tap (\d+) (\d+)/.exec(command) ?? [];
    if (command === 'get-serialno') return Buffer.from(`${serial}\n`);
    if (command.includes('uiautomator dump')) {
      s.looks++;
      // Every third look finds something moving, and says nothing.
      if (s.looks % 3 === 0) throw new Error('cat: /sdcard/sattle-screen.xml: No such file or directory');
      return Buffer.from(dump(showing()));
    }
    if (command.includes('am start')) go('tour');
    if (x) {
      const node = showing()[Math.floor(y / 100)];
      if (over()) {
        // Only the tip's own buttons do anything while it's up.
        if (/^(Skip|Got it)$/.test(node?.text)) s.seenTips.add(s.on);
      } else if (node) {
        const to = SCREENS[s.on].taps[node.label] ?? SCREENS[s.on].taps[node.text];
        if (to) go(to);
      }
    }
    if (command.includes('input text')) s.typed.push(command.split(' ').at(-1));
    if (command.endsWith('KEYCODE_BACK')) go(SCREENS[s.on].back);
    if (command.includes('night yes')) s.night = true;
    if (command === 'exec-out screencap') return raw(s.night && s.darkIn-- <= 0 ? 16 : 245);
    // The first two frames of a screen differ: it's still coming in.
    if (command.includes('screencap -p')) return Buffer.from(JSON.stringify({ on: s.on, tip: Boolean(over()), typed: s.typed, night: s.night, frame: Math.min(s.frame++ % 4, 2) }));
    return Buffer.from('');
  };
  const phone = createPhone({
    adb,
    save: async (name, bytes) => pictures.set(name, bytes.toString()),
    sleep: async (ms) => void (s.time += ms),
    now: () => s.time,
    log: () => {},
  });
  return { phone, pictures, s };
}

test('the screen is read as words, what a screen reader says, and places', () => {
  const screen = parseScreen(
    `<hierarchy><node index="0" text="" content-desc="" bounds="[0,0][1080,2400]"><node text="You&apos;re owed &#8377;2,400 &amp; more &gt; all" content-desc="A &quot;name&quot;" bounds="[40,100][500,160]" /><node text="Below the fold" bounds="[0,2400][1080,2400]" /></node></hierarchy>`
  );
  assert.equal(screen.length, 2);
  assert.deepEqual(screen[1], { text: 'You\'re owed ₹2,400 & more > all', label: 'A "name"', left: 40, top: 100, right: 500, bottom: 160 });
  assert.equal(find(screen, /^You're owed/), screen[1]);
  assert.equal(find(screen, 'A "name"'), screen[1]);
  assert.equal(find(screen, 'You'), undefined);
  assert.deepEqual(parseScreen(''), []);
});

test('dark is told from light', () => {
  assert.equal(isDark(raw(245)), false);
  assert.equal(isDark(raw(16)), true);
});

test('every screen is taken, in order, with nothing over it and nothing still moving', async () => {
  const { phone, pictures } = fakeEmulator();
  await phone.prepare();
  await phone.start('app.apk');
  await takeTour(phone);
  assert.deepEqual([...pictures.keys()], [
    '01-groups.png',
    '02-group-activity.png',
    '03-group-settle-up.png',
    '04-add-expense.png',
    '05-settle-up.png',
    '06-activity.png',
    '07-account.png',
    '08-stats.png',
    '09-groups-dark.png',
    '10-group-dark.png',
  ]);
  const shot = [...pictures.values()].map((p) => JSON.parse(p));
  assert.deepEqual(shot.map((p) => p.on), ['groups', 'group', 'owed', 'form', 'sheet', 'activity', 'account', 'stats', 'groups', 'group']);
  assert.ok(shot.every((p) => !p.tip && p.frame === 2));
  assert.deepEqual(shot[3].typed, ['2400', 'Dinner']);
  assert.deepEqual(shot.map((p) => p.night), [...Array(8).fill(false), true, true]);
});

test('a screen that is never reached stops it, and says what was there instead', async () => {
  const { phone, pictures } = fakeEmulator({ broken: ['stats'] });
  await phone.prepare();
  await phone.start('app.apk');
  await assert.rejects(takeTour(phone), /Not on the screen: Who spent what\. What was: .*Spent together/);
  await phone.saveFailure();
  assert.equal(pictures.size, 9);
  assert.match(pictures.get('failed.xml'), /Dinner at Thalassa/);
});

test('a screen that is slow to fill is waited for, not tapped at', async () => {
  // What was tapped has gone, and it's half a minute before the list is there.
  const { phone, s } = fakeEmulator({ slow: { groups: 30_000 } });
  await phone.prepare();
  await phone.start('app.apk');
  await phone.tap('Skip', 'Across all groups', 'Goa trip');
  assert.ok(s.time > 30_000);
  assert.equal(s.commands.filter((c) => c.includes('input tap')).length, 2, 'Skip on the tour, and Skip on what came up over the list');
});

test("nothing is touched on a phone that isn't an emulator", async () => {
  const { phone, s } = fakeEmulator({ serial: 'R5CT10ABCDE' });
  await assert.rejects(phone.prepare(), /isn't an emulator/);
  assert.deepEqual(s.commands, ['get-serialno']);
});

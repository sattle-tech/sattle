import { describe, expect, it } from 'vitest';

import {
  compareVersions,
  isDue,
  noteShown,
  noteTapped,
  parseVersion,
  pickMessages,
  showsFor,
  toMessageView,
  versionMatches,
  type AppMessage,
  type AppMessageView,
  type MessageSeen,
} from './messages';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const HOUR = 3_600_000;

const message = (over: Partial<AppMessage> = {}): AppMessageView =>
  toMessageView({
    id: 'msg-1',
    name: 'Update',
    style: 'popup',
    title: 'A new Sattle',
    body: 'Update for the latest.',
    dismissible: true,
    platforms: ['android', 'ios', 'web'],
    frequency: 'once',
    priority: 0,
    live: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  });

describe('versions', () => {
  it('reads dotted numbers, leaving off a pre-release or build', () => {
    expect(parseVersion('1.10.2')).toEqual([1, 10, 2]);
    expect(parseVersion('v2.0')).toEqual([2, 0]);
    expect(parseVersion('1.4.0-rc.1')).toEqual([1, 4, 0]);
    expect(parseVersion('one')).toBeNull();
    expect(parseVersion('')).toBeNull();
  });

  it('compares them as numbers, not as text', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('1.0.3', '1.0.12')).toBeLessThan(0);
  });

  it('matches from one version, below another, or exactly these', () => {
    const update = { versionBelow: '1.4.0' };
    expect(versionMatches(update, '1.3.9')).toBe(true);
    expect(versionMatches(update, '1.4.0')).toBe(false);
    expect(versionMatches({ versionFrom: '1.2.0', versionBelow: '1.4.0' }, '1.1.9')).toBe(false);
    expect(versionMatches({ versions: ['1.0.3', '1.0.4'] }, '1.0.4')).toBe(true);
    expect(versionMatches({ versions: ['1.0.3'] }, '1.0.4')).toBe(false);
    // Both: in the list and in the range.
    expect(versionMatches({ versions: ['1.0.3', '2.0.0'], versionBelow: '2.0.0' }, '2.0.0')).toBe(false);
  });

  it('is every version when it names none, and none for an app that doesn’t say its own', () => {
    expect(versionMatches({}, undefined)).toBe(true);
    expect(versionMatches({ versionBelow: '1.4.0' }, undefined)).toBe(false);
    expect(versionMatches({ versionBelow: '1.4.0' }, 'nonsense')).toBe(false);
  });
});

describe('showsFor', () => {
  const audience = { platform: 'android' as const, version: '1.3.0', now: NOW };

  it('goes to a live message’s platforms, versions and times only', () => {
    expect(showsFor(message(), audience)).toBe(true);
    expect(showsFor(message({ live: false }), audience)).toBe(false);
    expect(showsFor(message({ platforms: ['ios', 'web'] }), audience)).toBe(false);
    expect(showsFor(message({ versionBelow: '1.3.0' }), audience)).toBe(false);
  });

  it('starts at its start and stops at its end', () => {
    expect(showsFor(message({ startsAt: new Date(NOW + HOUR).toISOString() }), audience)).toBe(false);
    expect(showsFor(message({ startsAt: new Date(NOW - HOUR).toISOString() }), audience)).toBe(true);
    expect(showsFor(message({ endsAt: new Date(NOW).toISOString() }), audience)).toBe(false);
    expect(showsFor(message({ endsAt: new Date(NOW + 1).toISOString() }), audience)).toBe(true);
  });

  it('goes only to an app that has the screen its button opens', () => {
    const scan = message({ action: { label: 'Try it', screen: 'scanBill' } });
    expect(showsFor(scan, { ...audience, screens: ['groups', 'scanBill'] })).toBe(true);
    expect(showsFor(scan, { ...audience, screens: ['groups'] })).toBe(false);
    // An app from before a button could open a screen doesn't say which it has.
    expect(showsFor(scan, audience)).toBe(false);
    expect(showsFor(message({ action: { label: 'Look', url: 'https://example.com' } }), audience)).toBe(true);
  });
});

describe('isDue', () => {
  const at = { version: '1.3.0', now: NOW };
  const shownOnce = noteShown(undefined, { version: '1.3.0', now: NOW - 2 * HOUR });

  it('once: until it has been shown', () => {
    expect(isDue({ frequency: 'once' }, undefined, at)).toBe(true);
    expect(isDue({ frequency: 'once' }, shownOnce, at)).toBe(false);
  });

  it('every open: always', () => {
    expect(isDue({ frequency: 'every_open' }, noteShown(shownOnce, at), at)).toBe(true);
  });

  it('until tapped: until its button is', () => {
    expect(isDue({ frequency: 'until_tapped' }, shownOnce, at)).toBe(true);
    expect(isDue({ frequency: 'until_tapped' }, noteTapped(shownOnce, NOW - HOUR), at)).toBe(false);
  });

  it('once per version: again on a new version', () => {
    expect(isDue({ frequency: 'once_per_version' }, shownOnce, at)).toBe(false);
    expect(isDue({ frequency: 'once_per_version' }, shownOnce, { ...at, version: '1.4.0' })).toBe(true);
  });

  it('interval: once the hours have passed since it was last shown', () => {
    expect(isDue({ frequency: 'interval', intervalHours: 3 }, shownOnce, at)).toBe(false);
    expect(isDue({ frequency: 'interval', intervalHours: 2 }, shownOnce, at)).toBe(true);
    expect(isDue({ frequency: 'interval', intervalHours: 1 }, undefined, at)).toBe(true);
  });
});

describe('pickMessages', () => {
  const audience = { platform: 'web' as const, version: '1.3.0', now: NOW };

  it('shows the due popup and banner with the highest priority, newest among equals', () => {
    const picked = pickMessages(
      [
        message({ id: 'low', priority: 0 }),
        message({ id: 'high-old', priority: 5, updatedAt: '2026-12-01T00:00:00.000Z' }),
        message({ id: 'high-new', priority: 5, updatedAt: '2026-12-02T00:00:00.000Z' }),
        message({ id: 'banner', style: 'banner' }),
      ],
      {},
      audience
    );
    expect(picked.popup?.id).toBe('high-new');
    expect(picked.banner?.id).toBe('banner');
  });

  it('passes over one already seen, and one not for this app', () => {
    const seen: Record<string, MessageSeen> = { first: noteShown(undefined, audience) };
    const picked = pickMessages(
      [message({ id: 'first', priority: 9 }), message({ id: 'android', priority: 8, platforms: ['android'] }), message({ id: 'next' })],
      seen,
      audience
    );
    expect(picked.popup?.id).toBe('next');
    expect(picked.banner).toBeUndefined();
  });

  it('puts an answer to them before what everyone is sent, but not before one that can’t be closed', () => {
    const reply = { ...message({ id: 'reply', frequency: 'until_tapped', updatedAt: '2026-12-02T00:00:00.000Z' }), replyTo: 'fb-1' };
    const notice = message({ id: 'notice', priority: 50, frequency: 'every_open', updatedAt: '2026-12-03T00:00:00.000Z' });
    const forced = message({ id: 'forced', dismissible: false, updatedAt: '2026-12-01T00:00:00.000Z' });
    const first = (...sent: AppMessageView[]) => pickMessages(sent, {}, audience).popup?.id;
    expect(first(notice, reply)).toBe('reply');
    expect(first(reply, forced)).toBe('forced');
    // Between messages to everyone, priority still decides.
    expect(first(notice, forced)).toBe('notice');
    expect(first(notice)).toBe('notice');
  });
});

describe('noteShown', () => {
  it('counts each showing and keeps the versions it was on, the last 20', () => {
    let seen = noteShown(undefined, { version: '1.0.0', now: 1 });
    seen = noteShown(seen, { version: '1.0.0', now: 2 });
    expect(seen).toEqual({ shows: 2, versions: ['1.0.0'], lastShownAt: 2 });
    for (let i = 1; i <= 25; i++) seen = noteShown(seen, { version: `1.0.${i}`, now: 2 + i });
    expect(seen.versions).toHaveLength(20);
    expect(seen.versions.at(-1)).toBe('1.0.25');
  });
});

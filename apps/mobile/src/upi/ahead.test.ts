import { describe, expect, it } from 'vitest';

import { UPI_APPS_HEAD_MS, UPI_HEAD_MS, upiOpening } from './ahead';
import type { UpiApp } from './upiApps';

const NOW = 1_000_000;
const priya = { upiId: 'priya@okaxis', name: 'Priya' };
const cred: UpiApp = { packageName: 'com.dreamplug.androidapp', name: 'CRED', icon: null, takesLink: true };
const readAt = (ago: number) => ({ value: priya, at: NOW - ago });
const listedAt = (ago: number, apps: UpiApp[] | null = [cred]) => ({ apps, at: NOW - ago });

describe('Pay by UPI, where the app lists the phone’s UPI apps', () => {
  const phone = { listsApps: true, now: NOW };

  it('opens at once on what was read ahead in the last minute', () => {
    expect(upiOpening({ payee: readAt(45_000), apps: listedAt(45_000), ...phone })).toEqual({ open: true, payee: priya, apps: [cred] });
  });

  it('waits for the server when who to pay was never read, or a minute ago or more', () => {
    expect(upiOpening({ payee: undefined, apps: listedAt(100), ...phone })).toEqual({ open: false });
    expect(upiOpening({ payee: readAt(UPI_HEAD_MS), apps: listedAt(100), ...phone })).toEqual({ open: false });
    expect(upiOpening({ payee: readAt(UPI_HEAD_MS - 1), apps: listedAt(100), ...phone })).toMatchObject({ open: true });
  });

  it('waits for the phone when its apps were never listed, or too long ago', () => {
    expect(upiOpening({ payee: readAt(100), apps: undefined, ...phone })).toEqual({ open: false });
    expect(upiOpening({ payee: readAt(100), apps: listedAt(UPI_APPS_HEAD_MS), ...phone })).toEqual({ open: false });
  });

  it('opens on a phone that can’t list its apps, with none to show', () => {
    expect(upiOpening({ payee: readAt(100), apps: listedAt(100, null), ...phone })).toEqual({ open: true, payee: priya, apps: null });
  });
});

describe('Pay by UPI in a browser, which lists no apps', () => {
  const browser = { listsApps: false, apps: undefined, now: NOW };

  it('opens at once on what was read ahead in the last minute, with no apps', () => {
    expect(upiOpening({ payee: readAt(45_000), ...browser })).toEqual({ open: true, payee: priya, apps: null });
  });

  it('waits for the server on anything older, or nothing read', () => {
    expect(upiOpening({ payee: readAt(UPI_HEAD_MS), ...browser })).toEqual({ open: false });
    expect(upiOpening({ payee: undefined, ...browser })).toEqual({ open: false });
  });
});

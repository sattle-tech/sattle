import { describe, expect, it } from 'vitest';

import { UPI_APPS_HEAD_MS, UPI_CURRENT_MS, UPI_HEAD_MS, upiOpening } from './ahead';
import type { UpiApp } from './upiApps';

const NOW = 1_000_000;
const priya = { upiId: 'priya@okaxis', name: 'Priya' };
const cred: UpiApp = { packageName: 'com.dreamplug.androidapp', name: 'CRED', icon: null, takesLink: true };
const readAt = (ago: number) => ({ value: priya, at: NOW - ago });
const listedAt = (ago: number, apps: UpiApp[] | null = [cred]) => ({ apps, at: NOW - ago });

describe('Pay by UPI, where the app opens the UPI app itself', () => {
  const phone = { holdsPayment: true, now: NOW };

  it('opens at once on what was read ahead, and asks again behind it', () => {
    expect(upiOpening({ payee: readAt(8000), apps: listedAt(8000), ...phone })).toEqual({
      open: true,
      payee: priya,
      apps: [cred],
      check: true,
    });
  });

  it('asks nothing again when both were only just asked', () => {
    expect(upiOpening({ payee: readAt(300), apps: listedAt(400), ...phone })).toMatchObject({ open: true, check: false });
  });

  it('asks again when either one is older than a moment', () => {
    expect(upiOpening({ payee: readAt(UPI_CURRENT_MS), apps: listedAt(0), ...phone })).toMatchObject({ open: true, check: true });
    expect(upiOpening({ payee: readAt(0), apps: listedAt(UPI_CURRENT_MS), ...phone })).toMatchObject({ open: true, check: true });
  });

  it('waits for the server when who to pay was never read, or too long ago', () => {
    expect(upiOpening({ payee: undefined, apps: listedAt(100), ...phone })).toEqual({ open: false });
    expect(upiOpening({ payee: readAt(UPI_HEAD_MS), apps: listedAt(100), ...phone })).toEqual({ open: false });
    expect(upiOpening({ payee: readAt(UPI_HEAD_MS - 1), apps: listedAt(100), ...phone })).toMatchObject({ open: true });
  });

  it('waits for the phone when its apps were never listed, or too long ago', () => {
    expect(upiOpening({ payee: readAt(100), apps: undefined, ...phone })).toEqual({ open: false });
    expect(upiOpening({ payee: readAt(100), apps: listedAt(UPI_APPS_HEAD_MS), ...phone })).toEqual({ open: false });
  });

  it('opens on a phone that can’t list its apps, with none to show', () => {
    expect(upiOpening({ payee: readAt(100), apps: listedAt(100, null), ...phone })).toEqual({
      open: true,
      payee: priya,
      apps: null,
      check: false,
    });
  });
});

describe('Pay by UPI in a browser, which can’t hold a payment back', () => {
  const browser = { holdsPayment: false, apps: undefined, now: NOW };

  it('opens at once only on an answer as good as asked now, and asks nothing behind it', () => {
    expect(upiOpening({ payee: readAt(UPI_CURRENT_MS - 1), ...browser })).toEqual({
      open: true,
      payee: priya,
      apps: null,
      check: false,
    });
  });

  it('waits for the server on anything older, however recently it was read ahead', () => {
    expect(upiOpening({ payee: readAt(UPI_CURRENT_MS), ...browser })).toEqual({ open: false });
    expect(upiOpening({ payee: readAt(10_000), ...browser })).toEqual({ open: false });
    expect(upiOpening({ payee: undefined, ...browser })).toEqual({ open: false });
  });
});

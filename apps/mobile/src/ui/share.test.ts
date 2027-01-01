/** Whose a tap on a sheet of ours is, with the phone's share sheet over it: ours stays up on one that wasn't for it. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The share sheet as an iPhone has it: up from when it's asked for until `ended` says how it went, which it may never.
const phone = vi.hoisted(() => ({ ended: (_: { action: string }) => {} }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Share: {
    sharedAction: 'sharedAction',
    dismissedAction: 'dismissedAction',
    share: () => new Promise((resolve) => (phone.ended = resolve)),
  },
}));
vi.mock('expo-clipboard', () => ({}));
vi.mock('../analytics/analytics', () => ({ analytics: { action: () => {} } }));

const { sendOrCopy, tapIsForShareSheet } = await import('./share');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('tapIsForShareSheet', () => {
  it('is no, before anything was shared', () => {
    expect(tapIsForShareSheet()).toBe(false);
  });

  it('is yes while the share sheet is up, however long that is, and no once it has gone', async () => {
    const outcome = sendOrCopy('Hello');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tapIsForShareSheet()).toBe(true);
    // Tapped twice.
    await vi.advanceTimersByTimeAsync(200);
    expect(tapIsForShareSheet()).toBe(true);
    phone.ended({ action: 'dismissedAction' });
    expect(await outcome).toBe('not-sent');
    expect(tapIsForShareSheet()).toBe(false);
  });

  it('is no a second after the first tap when the share sheet never says how it ended, until the next one', async () => {
    void sendOrCopy('Hello');
    expect(tapIsForShareSheet()).toBe(true);
    await vi.advanceTimersByTimeAsync(1001);
    expect(tapIsForShareSheet()).toBe(false);
    expect(tapIsForShareSheet()).toBe(false);

    const again = sendOrCopy('Hello');
    expect(tapIsForShareSheet()).toBe(true);
    phone.ended({ action: 'sharedAction' });
    expect(await again).toBe('sent');
    expect(tapIsForShareSheet()).toBe(false);
  });
});

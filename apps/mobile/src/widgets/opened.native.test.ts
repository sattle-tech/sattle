import { describe, expect, it, vi } from 'vitest';

/** The phone's side of it: the link the app was started with, and a way to send it more. */
const phone = vi.hoisted(() => ({ first: null as string | null, send: (_url: string) => {}, os: 'ios', holds: false }));
vi.mock('../bill/scanner', () => ({ billScanner: { receive: async () => phone.holds } }));
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return phone.os;
    },
  },
  Linking: {
    getInitialURL: async () => phone.first,
    addEventListener: (_kind: 'url', hear: (event: { url: string }) => void) => {
      phone.send = (url) => hear({ url });
      return { remove() {} };
    },
  },
}));

/** The app as it is when it has just been started, with this link or with none. */
async function start(first: string | null = null) {
  phone.first = first;
  vi.resetModules();
  const { watchOpened } = await import('./opened.native');
  const opened: string[] = [];
  return { opened, watch: () => watchOpened((url) => opened.push(url)) };
}
const settled = () => new Promise((done) => setTimeout(done));

describe('the links a phone opens the app with', () => {
  it('has the one it was started with, then each that comes', async () => {
    const { opened, watch } = await start('sattle://add-expense');
    watch();
    await settled();
    phone.send('sattle://scan-bill');
    expect(opened).toEqual(['sattle://add-expense', 'sattle://scan-bill']);
  });

  it('has none for an app that was opened from its icon', async () => {
    const { opened, watch } = await start();
    watch();
    await settled();
    expect(opened).toEqual([]);
  });

  it('hears of a file that an iPhone started it for without a link', async () => {
    phone.holds = true;
    const { opened, watch } = await start();
    watch();
    await settled();
    expect(opened).toEqual(['file:']);

    // Android's link is only late, and asking would take the file from under it.
    phone.os = 'android';
    const android = await start();
    android.watch();
    await settled();
    expect(android.opened).toEqual([]);
    Object.assign(phone, { os: 'ios', holds: false });
  });

  it('follows the one it was started with once, though they sign out and in again', async () => {
    const { opened, watch } = await start('sattle://add-expense');
    watch()();
    await settled();
    watch();
    await settled();
    expect(opened).toEqual(['sattle://add-expense']);
  });

  it('keeps one that comes before they’ve signed in, in place of what the app was started with', async () => {
    const { opened, watch } = await start('sattle://add-expense');
    phone.send('sattle://scan-bill');
    phone.send('sattle://shared-bill');
    expect(opened).toEqual([]);
    watch();
    await settled();
    expect(opened).toEqual(['sattle://shared-bill']);
  });

  it('keeps one that comes after they’ve signed out, and follows it once', async () => {
    const { opened, watch } = await start();
    watch()();
    phone.send('sattle://scan-bill');
    watch()();
    watch();
    await settled();
    expect(opened).toEqual(['sattle://scan-bill']);
  });
});

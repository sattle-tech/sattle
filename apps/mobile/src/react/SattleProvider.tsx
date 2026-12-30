/**
 * Context, hooks, and the mock/real swap.
 *
 * EXPO_PUBLIC_USE_MOCK=true swaps in the in-memory mock, with its demo data
 * and fake wallet. Anything else talks to the real API. Nothing below this
 * provider knows or cares which one it got.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DependencyList,
} from 'react';
import { AppState, Platform } from 'react-native';

import { ApiClient } from '../client/ApiClient';
import { MockClient } from '../client/MockClient';
import { ActionKeys, type SattleClient } from '../client/SattleClient';
import { AppData, tokenFingerprint } from '../data/AppData';
import { carriedRead } from '../data/carriedRead';
import { isJoinView, JOIN_VIEW_KEY, type Read } from '../data/reads';
import { savedStore } from '../data/savedStore';
import { SattleError, type PaymentMode, type Settlement } from '@sattle/core';
import { appVersion } from '../appInfo';
import { MockWallet, UnavailableWallet, type WalletProvider } from '../wallet/WalletProvider';

interface SattleContextValue {
  client: SattleClient;
  wallet: WalletProvider;
  /** What the app knows, for the screens to open on: see AppData. */
  data: AppData;
}

const SattleContext = createContext<SattleContextValue | null>(null);

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : fallback;
};

/** Demo mode: opt-in, so a build that forgets the variable still talks to the real API. */
export const isMock = () => process.env.EXPO_PUBLIC_USE_MOCK === 'true';

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000';

/** `token` is the device account's; the mock ignores it. */
export function buildClient(token: string | null = null): SattleClient {
  if (!isMock()) return new ApiClient(API_URL, () => token, appVersion);
  return new MockClient({
    latencyMs: num(process.env.EXPO_PUBLIC_MOCK_LATENCY, 400),
    failureRate: num(process.env.EXPO_PUBLIC_MOCK_FAILURE_RATE, 0),
    alwaysFailSettlement: process.env.EXPO_PUBLIC_MOCK_ALWAYS_FAIL === 'true',
  });
}

/**
 * The account's AppData: its copy kept on the device under the token's
 * fingerprint, opened at once if there is one. Demo mode keeps nothing: the
 * mock starts afresh on every launch. `onSignedOut` runs when the server no
 * longer knows the token.
 */
export function buildAppData(client: SattleClient, token: string | null, onSignedOut?: () => void): AppData {
  const keep = !isMock() && token !== null;
  return withCarried(
    new AppData(client, {
      saved: keep ? savedStore : null,
      owner: keep ? tokenFingerprint(token) : null,
      onSignedOut,
    })
  );
}

/**
 * On the web, the page before this one may have read ahead for it and carried
 * the answer over the page load (carriedRead.ts): who a group's link offers to
 * join as, from the group's page. It's taken in as a head start for the join
 * screen, which asks again as it opens. Only that, and only if it is what it
 * says it is: it comes out of storage. Anything a link's token names is public
 * to whoever holds the link, so it is the same for any account.
 */
function withCarried(data: AppData): AppData {
  const carried = carriedRead();
  if (carried && carried.key.startsWith(JOIN_VIEW_KEY) && isJoinView(carried.value)) {
    data.adopt(carried.key, carried.value, carried.at);
  }
  return data;
}

/** Drops what the device kept of an account: it was deleted, or its token no longer works. */
export function forgetSavedData(): void {
  try {
    savedStore.clear();
  } catch {
    // Nothing kept, then.
  }
}

/**
 * There's no in-app wallet yet; people receive into their own wallet over
 * NWC. MockWallet's made-up balance only appears in demo mode, on native.
 * Replace UnavailableWallet with BreezWallet here when it exists.
 */
export function buildWallet(): WalletProvider {
  return isMock() && Platform.OS !== 'web' ? new MockWallet() : new UnavailableWallet();
}

export function SattleProvider({
  children,
  client,
  wallet,
  data,
}: {
  children: React.ReactNode;
  /** Override for tests and storybooks. */
  client?: SattleClient;
  wallet?: WalletProvider;
  /** The account's AppData (buildAppData). Without one, one that keeps nothing on the device. */
  data?: AppData;
}) {
  const value = useMemo<SattleContextValue>(() => {
    const c = client ?? buildClient();
    return { client: c, wallet: wallet ?? buildWallet(), data: data ?? withCarried(new AppData(c)) };
  }, [client, wallet, data]);
  // Kept current only while the app is in front, and checked at once on coming back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => value.data.setActive(state === 'active'));
    // A browser tab can be closed or reloaded without going to the background first: keep the copy as it is.
    const leaving = () => value.data.saveNow();
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.addEventListener('pagehide', leaving);
    return () => {
      sub.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.removeEventListener('pagehide', leaving);
    };
  }, [value.data]);
  // One made here goes with the provider; one handed in is its owner's to stop.
  useEffect(() => (data ? undefined : () => value.data.dispose()), [data, value.data]);
  return <SattleContext.Provider value={value}>{children}</SattleContext.Provider>;
}

function useCtx() {
  const ctx = useContext(SattleContext);
  if (!ctx) throw new Error('Wrap your app in <SattleProvider>.');
  return ctx;
}

export const useClient = () => useCtx().client;
export const useWallet = () => useCtx().wallet;
export const useAppDataContext = () => useCtx().data;

/**
 * Whether the server moves real money. Until it answers, assume it does: the
 * stricter rules only hide options for a moment, the looser ones would offer
 * payments that fail.
 */
export function usePaymentMode(): PaymentMode {
  return usePaymentModeAnswer().mode;
}

/**
 * The same, and whether the server has still to answer. Something that acts on
 * its own waits for that. If asking fails, the assumption stands.
 */
export function usePaymentModeAnswer(): { mode: PaymentMode; pending: boolean } {
  const client = useClient();
  // Once a client has answered, a screen opening later starts on the answer: asking again only to
  // be told the same would draw the whole screen a second time.
  const [answer, setAnswer] = useState<{ mode: PaymentMode; pending: boolean }>(() => {
    const known = answeredModes.get(client);
    return known ? { mode: known, pending: false } : { mode: isMock() ? 'simulated' : 'real', pending: true };
  });
  useEffect(() => {
    let live = true;
    client
      .getPaymentMode()
      .then((mode) => {
        answeredModes.set(client, mode);
        if (live) setAnswer((a) => (a.mode === mode && !a.pending ? a : { mode, pending: false }));
      })
      .catch(() => live && setAnswer((a) => (a.pending ? { ...a, pending: false } : a)));
    return () => {
      live = false;
    };
  }, [client]);
  return answer;
}

/** What each client's server said about its payments. It only changes when the server restarts. */
const answeredModes = new WeakMap<SattleClient, PaymentMode>();

/**
 * Asks which payments the server makes before any screen needs to know, so
 * the first one that does (a group, the sheet Pay opens) starts on the answer
 * instead of on the assumption. If asking fails, the screen asks for itself.
 */
export function useWarmPaymentMode(): void {
  const client = useClient();
  useEffect(() => {
    if (answeredModes.has(client)) return;
    client.getPaymentMode().then(
      (mode) => answeredModes.set(client, mode),
      () => {}
    );
  }, [client]);
}

/** Idempotency keys for the user actions on one screen. See ActionKeys. */
export function useActionKeys() {
  return useState(() => new ActionKeys())[0];
}

export interface AsyncState<T> {
  data: T | undefined;
  loading: boolean;
  error: Error | null;
  reload: () => void;
  /**
   * Fetches again in the background: no loading state, and a failure keeps
   * the data already on screen. For keeping a screen current.
   */
  refresh: () => void;
}

export interface AsyncOptions {
  /**
   * Keeps the answer under this name (AppData.remember), and opens on it next
   * time: no loading state, and the read goes on behind it, as the main screens
   * do with the view. A failure then keeps what's shown. Name it by what was
   * read, e.g. `history:<groupId>`.
   */
  key?: string;
  /** Keeps it on the device too, across launches. Never for anything that works as a key. */
  save?: boolean;
  /**
   * With `key`, for a screen that opens on what the screen before it read
   * ahead (AppData.warm): only an answer kept within this many ms is opened
   * on. That answer is a head start, not something to fall back on. The read
   * behind it decides: unless the connection was simply lost, its failure
   * shows, and what was kept is dropped. Without it, anything kept is opened
   * on, however old, and stays when the read behind it fails.
   */
  maxAge?: number;
}

const lostConnection = (e: unknown) => e instanceof SattleError && e.code === 'network';

/** Runs `fn` on mount and whenever `deps` change. Ignores stale results. */
export function useAsync<T>(fn: () => Promise<T>, deps: DependencyList, opts: AsyncOptions = {}): AsyncState<T> {
  const appData = useContext(SattleContext)?.data;
  const { key, save = false, maxAge } = opts;
  /** What there is to open on: what was kept under the key, if it isn't too old for a head start. */
  const keptNow = () => {
    const kept = key ? appData?.recall<T>(key) : undefined;
    return kept && (maxAge === undefined || Date.now() - kept.at < maxAge) ? kept : undefined;
  };
  const [data, setData] = useState<T | undefined>(() => keptNow()?.value);
  const [loading, setLoading] = useState(data === undefined);
  const [error, setError] = useState<Error | null>(null);
  const [nonce, setNonce] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    let live = true;
    const kept = keptNow();
    if (kept) setData(kept.value);
    setLoading(!kept);
    setError(null);
    // With a key there is one read at a time for it, and its answer is kept (AppData.read): a
    // screen that opens while the one before it is still reading ahead waits on that read.
    const asked = key && appData ? appData.read(key, () => fnRef.current(), save) : fnRef.current();
    asked
      .then((d) => {
        if (live) setData(d);
      })
      .catch((e) => {
        if (!live) return;
        // What was kept stays on screen; only a read with nothing to show fails the screen.
        if (kept && (maxAge === undefined || lostConnection(e))) return;
        // A head start the server has since contradicted: it goes, and what the server said shows.
        if (kept && key) {
          appData?.forget(key);
          setData(undefined);
        }
        setError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, key, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  // Results from a refresh started before the deps changed are dropped.
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
  }, [...deps, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      generation.current = -1;
    },
    []
  );
  const refresh = useCallback(() => {
    const started = generation.current;
    fnRef
      .current()
      .then((d) => {
        if (generation.current !== started) return;
        if (key) appData?.remember(key, d, save);
        setData(d);
      })
      .catch(() => {
        // Keep what's on screen; the next refresh tries again.
      });
  }, [key, save, appData]);

  return { data, loading, error, reload, refresh };
}

/**
 * One of the reads in reads.ts, for the screen that shows it: opens on what
 * was kept under its name, by this screen last time or by the screen before
 * reading ahead, and asks again behind that.
 */
export function useRead<T>(read: Read<T>, opts: Pick<AsyncOptions, 'maxAge'> = {}): AsyncState<T> {
  const client = useClient();
  return useAsync(() => read.read(client), [client, read.key], { key: read.key, save: read.save, ...opts });
}

/** Live view of one settlement: created → awaiting_payment → in_flight → confirmed. */
export function useSettlement(settlementId: string | null) {
  const client = useClient();
  const [settlement, setSettlement] = useState<Settlement | null>(null);

  useEffect(() => {
    if (!settlementId) return;
    let live = true;
    client.getSettlement(settlementId).then((s) => live && setSettlement(s)).catch(() => {});
    const unsub = client.onSettlementUpdate(settlementId, (s) => live && setSettlement(s));
    return () => {
      live = false;
      unsub();
    };
  }, [client, settlementId]);

  return settlement;
}

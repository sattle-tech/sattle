/**
 * Siri, on iOS 27 and later. The intents (apps/mobile/app-intents) ask
 * Sattle's server themselves, so the app hands them the account's sign-in key
 * when it opens an account, and takes it back when it's signed out. It also
 * publishes the groups and people Siri can pick from, and opens what Siri
 * asks it to: a group, or what the user owes someone, to pay it.
 */

import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import * as AppIntents from 'expo-app-intents';

import type { SyncView } from '@sattle/core';

import { API_URL, isMock } from '../react/SattleProvider';
import { catalogsOf, debtToPay } from './catalogs';
import type { SiriOpens } from './siri';

export type { SiriOpens } from './siri';

interface SessionModule {
  setSession(apiUrl: string, token: string): void;
  clearSession(): void;
}

const session = requireOptionalNativeModule<SessionModule>('SattleSiri');

/** iOS 27 and on, where the intents are (they're @available(iOS 27.0, *)), in a build that has them. The demo has no server for them to ask. */
export const siriAvailable: boolean =
  Number.parseInt(String(Platform.Version), 10) >= 27 && AppIntents.isAvailable() && session !== null && !isMock();

export function siriSignedIn(token: string): void {
  if (!siriAvailable) return;
  try {
    session!.setSession(API_URL, token);
  } catch (e) {
    console.warn('Siri can’t use this account', e);
  }
}

export function siriSignedOut(): void {
  if (!siriAvailable) return;
  try {
    session!.clearSession();
  } catch (e) {
    console.warn('Siri kept the sign-in key', e);
  }
  // Another account may sign in on this phone next: nothing of this one's is left to pick from.
  void publish({ groups: [], people: [] });
}

/** How long a Pay from Siri waits for the account to load before it's too old to act on. */
const PAY_WAITS_MS = 2 * 60_000;

/** How long a Pay from Siri waits to hear what's owed now, before it goes by what the app last saw. */
const PAY_ASKS_MS = 4_000;

/** What was last published, so the same catalogs aren't published again on every sync. */
let published = '';
/** One publication at a time, in order: an older one can't land over a newer one. */
let queue: Promise<void> = Promise.resolve();

function publish(catalogs: ReturnType<typeof catalogsOf>): Promise<void> {
  const text = JSON.stringify(catalogs);
  if (text === published) return queue;
  published = text;
  queue = queue
    .then(async () => {
      await AppIntents.setEntityCatalogAsync('group', catalogs.groups);
      await AppIntents.setEntityCatalogAsync('person', catalogs.people);
    })
    .catch((e) => {
      published = '';
      console.warn('Siri’s groups and people weren’t updated', e);
    });
  return queue;
}

export function useSiri(view: SyncView | null | undefined, opens: SiriOpens): void {
  // Only once the account's view is in: an empty catalog while it loads would take away what Siri had.
  useEffect(() => {
    if (siriAvailable && view) void publish(catalogsOf(view));
  }, [view]);

  // The handler is kept once; it reads what's current through these.
  const current = useRef({ view, opens });
  current.current = { view, opens };
  // Delivery is at least once, and the queue is read in two places (below): each is acted on once.
  const handled = useRef(new Set<string>());

  const handle = useCallback(async (pending: AppIntents.AppIntentInvocation[]) => {
    for (const invocation of pending) {
      if (handled.current.has(invocation.id)) continue;
      const { view: v, opens: o } = current.current;
      const { groupId, name } = invocation.params;
      const fresh = Date.now() - invocation.createdAt < PAY_WAITS_MS;
      // Siri opening the app from cold gets here before the account's view: Pay waits for it.
      if (invocation.name === 'pay' && !v && fresh) continue;
      handled.current.add(invocation.id);
      if (invocation.name === 'openGroup' && typeof groupId === 'string') o.openGroup(groupId);
      else if (invocation.name === 'pay' && typeof name === 'string' && v && fresh) {
        // "Dinner 500 with Aman", then "pay Aman": the spend was added on the server, and what the
        // app last saw doesn't have it. So the debt is read from the account as it is now. If the
        // server doesn't answer in time, from what the app has, which every way of paying checks again.
        const asked = o.latest().catch(() => null);
        const waited = new Promise<null>((done) => setTimeout(() => done(null), PAY_ASKS_MS));
        const owed = debtToPay((await Promise.race([asked, waited])) ?? current.current.view ?? v, name);
        if (owed) current.current.opens.pay(owed.snapshot, owed.debt);
      } else if (invocation.name !== 'openGroup' && invocation.name !== 'pay') {
        console.warn('Siri asked for something this version of Sattle doesn’t know', invocation.name);
      }
      await AppIntents.removePendingInvocationAsync(invocation.id).catch(() => {});
    }
  }, []);

  AppIntents.useAppIntents(async (pending) => {
    if (siriAvailable) await handle(pending);
  });

  // The hook hands the queue over again only when Siri sends something new, so a Pay left
  // waiting is picked up here, once the view is in.
  const loaded = view != null;
  useEffect(() => {
    if (siriAvailable && loaded) {
      AppIntents.getPendingInvocationsAsync()
        .then(handle)
        .catch((e) => console.warn('Siri’s waiting requests couldn’t be read', e));
    }
  }, [loaded, handle]);
}

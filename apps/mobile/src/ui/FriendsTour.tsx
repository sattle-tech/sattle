/**
 * What there is to know about friends, once on a device, in two steps: the
 * Friends tab, then the button on it that adds a spend with one of them.
 *
 * It goes up at a launch that opens on the groups list, as soon as there's a
 * friend to show and nothing else is up. A tap on the tab, through the hole,
 * goes on to the second step, as Next does, so which step is up is which of
 * the two tabs is showing. Someone who finds the tab before it has gone up
 * gets the second step there, and that's all of it.
 *
 * It isn't for the launch that showed how Sattle works (`newHere`): that was
 * three screens already. Anyone who had the app before Friends has seen those
 * and doesn't get them again, only this.
 *
 * Skip and Got it are the end of it, and so is the add button, tour or no
 * tour: whoever has found that by themselves needs neither step. Taken
 * somewhere else while it's up, by a link or by Siri, it comes back at the
 * next launch. So it does when a widget or a shared bill opens the app
 * (`errand`): what that asks goes up in its place.
 */

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { friendsOf, keepsFriends, listOf } from '../data/friends';
import { useAppData } from '../data/useAppData';
import { Coachmarks, type Coachmark } from './Coachmarks';
import { IOS } from './glass';
import { markTipSeen, useTipSeen } from './tips';

type Target = React.RefObject<React.ComponentRef<typeof View> | null>;

export interface FriendsTour {
  /** It's up. */
  up: boolean;
  /** It's up, or may yet go up at this launch: whatever else would, waits. */
  holding: boolean;
  tabTarget: Target;
  addTarget: Target;
  /** The add button was tapped, through the hole or with no tour up at all. Either way there's nothing left to tell. */
  added: () => void;
  /** Drawn over everything, the tab bar too. */
  marks: React.ReactNode;
}

export function useFriendsTour({
  tab,
  clear,
  errand,
  newHere,
  go,
}: {
  /** The tab showing, or null on anything opened from one. */
  tab: string | null;
  /** Nothing else is up at launch, or may yet come up. */
  clear: boolean;
  /** They're on what a widget, or a bill shared with the app, opened it for. */
  errand: boolean;
  /** This launch has shown how Sattle works. */
  newHere: boolean;
  go: (tab: 'groups' | 'friends') => void;
}): FriendsTour {
  const appData = useAppData();
  const seen = useTipSeen('friendsTour');
  const tabTarget: Target = useRef(null);
  const addTarget: Target = useRef(null);
  // The steps it went up with: both, or only the second.
  const [on, setOn] = useState<'both' | 'add' | null>(null);
  const [launching, setLaunching] = useState(!newHere && tab === 'groups');

  // Whether there's a friend to show. Not known until this launch has heard from the server: what
  // the device kept from before it had Friends can't say.
  const worth = useSyncExternalStore(
    appData.subscribe,
    useCallback((): boolean | undefined => {
      const view = appData.getView();
      if (view && keepsFriends(view) && listOf(friendsOf(view)).length > 0) return true;
      return appData.isFresh(Infinity) || appData.getStatus().error ? false : undefined;
    }, [appData])
  );

  const mayStart = on === null && launching && tab === 'groups' && seen !== true && worth !== false;
  useEffect(() => {
    // Only as the app opens: it doesn't come up over someone already doing something.
    if (tab !== 'groups' || worth === false || errand) setLaunching(false);
    if ((tab !== 'groups' && tab !== 'friends') || errand) setOn(null);
  }, [tab, worth, errand]);
  useEffect(() => {
    if (on !== null || seen !== false || !worth || !clear || errand) return;
    if (tab === 'groups' && launching) setOn('both');
    if (tab === 'friends' && !newHere) setOn('add');
  }, [on, seen, worth, clear, errand, tab, launching, newHere]);

  const end = (how: 'done' | 'skipped') => {
    markTipSeen('friendsTour');
    analytics.action('friends guide', { outcome: how, step: tab === 'friends' ? 1 : 0 });
    setOn(null);
  };

  const add: Coachmark = {
    key: 'add',
    target: addTarget,
    title: 'Just you two',
    body: 'Add something you split with one friend, outside any group.',
    pad: 4,
    radius: IOS ? 999 : 20,
  };
  const steps: Coachmark[] =
    on === 'add'
      ? [add]
      : [
          {
            key: 'tab',
            target: tabTarget,
            title: 'Friends',
            body: 'Everyone you split with, and what you owe each other in all.',
            pad: 2,
            radius: 999,
          },
          add,
        ];
  const up = on !== null && !errand && (tab === 'friends' || (on === 'both' && tab === 'groups'));

  return {
    up,
    holding: up || mayStart,
    tabTarget,
    addTarget,
    added: () => {
      if (up) end('done');
      else markTipSeen('friendsTour');
    },
    marks: up ? (
      <Coachmarks
        steps={steps}
        at={on === 'both' && tab === 'friends' ? 1 : 0}
        onAt={(at) => go(at === 1 ? 'friends' : 'groups')}
        onEnd={end}
        delay={300}
        label="Friends"
      />
    ) : null,
  };
}

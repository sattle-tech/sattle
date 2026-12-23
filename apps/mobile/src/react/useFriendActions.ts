/**
 * What the user changes about their friends: who is one person, what's kept
 * out of sight, and what the two of them share outside any group, made as the
 * first spend in it is saved. Each is on screen as soon as the server has
 * answered, and throws what the server said when it wouldn't.
 */

import { useMemo } from 'react';

import type { FriendPrefs, GroupSnapshot, OpenPairInput } from '@sattle/core';
import { useAppData } from '../data/useAppData';
import { withSnapshot } from '../data/views';
import { useActionKeys, useClient } from './SattleProvider';

export interface FriendActions {
  /** Each list is one person, as the members they are in the user's groups (SattleClient.setFriends). */
  setPeople: (people: string[][]) => Promise<void>;
  /** Puts pairs (Group.pair) out of the user's sight, or back in it. */
  setHidden: (groupIds: readonly string[], hidden: boolean) => Promise<void>;
  /** What the user and a friend share outside every group, in one currency: the one there is, or a new one. */
  openPair: (input: OpenPairInput) => Promise<GroupSnapshot>;
}

export function useFriendActions(): FriendActions {
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  return useMemo(() => {
    // What's said about a friend has no key kept for a retry (useActionKeys): said twice it comes to the same.
    // A key kept from an answer that was lost would be answered with that again, whatever has been said since.
    const said = (friends: FriendPrefs) => {
      appData.known((v) => ({ ...v, friends }));
      void appData.sync();
    };
    return {
      async setPeople(people) {
        said(await client.setFriends(people));
      },
      async setHidden(groupIds, hidden) {
        // One at a time: each answer is everything the user has said, the last one's included.
        for (const groupId of groupIds) {
          said(await client.hidePair(groupId, hidden));
        }
      },
      async openPair(input) {
        try {
          const { pair, friends } = await keys.run('open-pair', input, (k) => client.openPair(input, k));
          appData.known((v) => ({ ...withSnapshot(v, pair), friends }), pair.group.id);
          return pair;
        } catch (e) {
          // It can have been made and the answer lost, or the friend can have gone from a group the app still has them in.
          void appData.sync();
          throw e;
        }
      },
    };
  }, [client, appData, keys]);
}

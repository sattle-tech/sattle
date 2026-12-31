/**
 * Settles what the user and one friend owe each other in several groups, as
 * one payment (SattleClient.settleTogether). Each group shows it at once,
 * and each is then asked for again.
 */

import { useCallback } from 'react';

import type { DebtToSettle, Settlement, UpiReceipt } from '@sattle/core';
import { useAppData } from '../data/useAppData';
import { upsert, withGroup } from '../data/views';
import { useActionKeys, useClient } from './SattleProvider';

/** `upi` is what the payer's UPI app said, or what they said, when the difference was paid that way, and `seen` goes with it (SettleTogetherInput). */
export function useSettleTogether(): (debts: readonly DebtToSettle[], upi?: UpiReceipt, seen?: string[]) => Promise<Settlement[]> {
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  return useCallback(
    async (debts, upi, seen) => {
      const input = { debts: [...debts], ...(upi && { upi, seen }) };
      const settled = await keys.run('settle-together', input, (k) => client.settleTogether(input, k));
      for (const s of settled) {
        appData.known((v) => withGroup(v, s.groupId, (g) => ({ ...g, settlements: upsert(g.settlements, s) })), s.groupId);
      }
      void appData.sync(settled.map((s) => s.groupId));
      return settled;
    },
    [client, appData, keys]
  );
}

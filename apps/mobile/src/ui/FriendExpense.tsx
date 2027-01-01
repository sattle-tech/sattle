/**
 * The expense form for a spend between the user and one friend, in no group.
 *
 * It's kept in a group with only the two of them in it (Group.pair), one for
 * each currency, which the server makes as the first spend in it is saved. So
 * going back leaves nothing behind. Until then the form is given two people
 * who are nobody yet, and who they really are is put in as it's saved.
 *
 * The currency is asked over the amount, only of someone with more than one
 * to choose from, by a chip that steps through them, as New group's does.
 */

import React, { useMemo, useState } from 'react';
import { Pressable, Text } from 'react-native';

import {
  currencySign,
  isBitcoin,
  isHeldBy,
  SUPPORTED_CURRENCIES,
  type ExpenseInput,
  type Member,
} from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { friendsOf, friendStill, lastCurrency, pairsWith, type Friend } from '../data/friends';
import { useAppData, useView } from '../data/useAppData';
import { useCurrencyPrefs } from '../prefs/useCurrencyPrefs';
import { useFriendActions } from '../react/useFriendActions';
import { AddExpenseScreen } from './AddExpenseScreen';
import { currencyName } from './CurrencyPicker';
import { Glyph } from './primitives';
import { makeStyles, radius, space, useColors } from './theme';

/** Who the form is with: a friend the user has, or a new name. */
export interface FriendOrName {
  /** The friend, as every member they are, the one they go by first: any of those groups can go while the form is open. */
  ids?: readonly string[];
  name: string;
  /** The user has a friend of that name, and this isn't them. */
  someoneElse?: boolean;
}

export const asWho = ({ id, members, name }: Friend): FriendOrName => ({ ids: [id, ...members.map((m) => m.id)], name });

// Who the form splits it between until it's saved.
const NOT_YET = 'between-two';
const ME = 'me';
const THEM = 'them';

export function FriendExpense({
  who,
  onBack,
  onSaved,
}: {
  who: FriendOrName;
  onBack: () => void;
  /** It's saved. The id is of what's between the two of them, which finds the friend (friendWith). */
  onSaved: (pairId: string) => void;
}) {
  const color = useColors();
  const s = useStyles();
  const appData = useAppData();
  const view = useView();
  const prefs = useCurrencyPrefs();
  const { openPair } = useFriendActions();

  const friend = useMemo(() => (view && who.ids ? friendStill(friendsOf(view), who.ids[0]!, who.ids) : undefined), [view, who.ids]);
  const sharedIn = (c: string) => (view && friend ? pairsWith(view, friend, c) : undefined);
  // As the last spend between them was, and otherwise as new groups are.
  const [currency, setCurrency] = useState<string>(() => lastCurrency(sharedIn(prefs.newGroups)?.pairs ?? []) ?? prefs.newGroups);
  const shared = sharedIn(currency);
  const choices = SUPPORTED_CURRENCIES.filter(
    (c) => prefs.uses.includes(c) || shared?.pairs.some((x) => x.snapshot.group.currency === c)
  );

  const userId = view?.user.id ?? '';
  // As it'll be kept: they can go by another name there than their account does.
  const myName = shared?.there?.me.displayName ?? view?.user.displayName ?? '';
  const theirName = friend?.name ?? who.name;
  const members = useMemo(
    (): Member[] => [
      { id: ME, groupId: NOT_YET, displayName: myName, status: 'joined', claimedByUserId: userId },
      { id: THEM, groupId: NOT_YET, displayName: theirName, status: 'ghost' },
    ],
    [userId, myName, theirName]
  );

  const add = async (input: ExpenseInput) => {
    const ask = { currency, ...(friend ? { memberId: friend.id } : { name: who.name, someoneElse: who.someoneElse }) };
    // One that's already there takes it at once, offline too. Otherwise it's made first, or brought back if the
    // user had hidden it.
    const there = shared?.there;
    const pair = there?.snapshot ?? (await openPair(ask));
    const me = pair.members.find((m) => isHeldBy(m, userId));
    const them = pair.members.find((m) => m !== me);
    if (!me || !them) throw new Error('That didn’t work. Try again.');
    const real = (id: string) => (id === ME ? me.id : them.id);
    appData.addExpense({
      ...input,
      groupId: pair.group.id,
      paidByMemberId: real(input.paidByMemberId),
      parts: input.parts.map((p) => ({ ...p, memberId: real(p.memberId) })),
    });
    // They've joined since some of it was started: now they can be let into it.
    if (there && shared.waiting) openPair(ask).catch(() => {});
    onSaved(pair.group.id);
  };

  return (
    <AddExpenseScreen
      groupId={NOT_YET}
      groupName={theirName}
      withFriend
      members={members}
      currency={currency}
      userId={userId}
      onAdd={add}
      lead={
        choices.length > 1 && (
          <Pressable
            onPress={() => {
              analytics.tap('Kept in', { control: 'chip' });
              const at = choices.findIndex((c) => c === currency);
              setCurrency(choices[(at + 1) % choices.length]!);
            }}
            accessibilityRole="button"
            accessibilityLabel={`In ${currencyName(currency)}. Change`}
            style={({ pressed }) => [s.chip, pressed && { backgroundColor: color.surfaceSunken }]}
          >
            <Text style={s.chipText}>
              {currencyName(currency)}
              {isBitcoin(currency) ? ', in sats' : ` ${currencySign(currency)}`}
            </Text>
            <Glyph name="chevronDown" ink={color.inkMuted} size={14} weight={2.2} />
          </Pressable>
        )
      }
      onBack={onBack}
      onAdded={onBack}
    />
  );
}

const useStyles = makeStyles((color) => ({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: space.md + 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
  },
  chipText: { fontSize: 14, fontWeight: '500', color: color.ink },
}));

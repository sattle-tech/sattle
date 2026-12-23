/**
 * Who a spend is with: one of the user's friends, or somebody new, by name.
 * Nobody is looked up or invited: a new name is only a name, as in a group,
 * until they open the link the user can then send them.
 *
 * Typing narrows the list. What's typed can always be a new person, even
 * when it's the name of a friend, since two people can share one.
 */

import React, { useMemo, useState } from 'react';
import { TextInput } from 'react-native';

import { foldName } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { useScreenView } from '../analytics/useScreenView';
import { friendsOf, listOf, toldApart } from '../data/friends';
import { useView } from '../data/useAppData';
import { BalanceRow, RowCard } from './BalanceRow';
import { asWho, type FriendOrName } from './FriendExpense';
import { FriendFace } from './FriendFace';
import { Avatar, SheetBody } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';

/** The longest name the server takes. */
const NAME_MAX = 40;

export function FriendPicker({ onPick, onClose }: { onPick: (who: FriendOrName) => void; onClose: () => void }) {
  useScreenView('Pick a friend');
  const color = useColors();
  const s = useStyles();
  const view = useView();
  const [typed, setTyped] = useState('');

  const friends = useMemo(() => (view ? friendsOf(view) : []), [view]);
  const notes = useMemo(() => toldApart(friends), [friends]);
  const name = typed.trim();
  const said = foldName(name);
  // Someone put out of sight is still found by name: adding a spend with them brings them back.
  const found = said ? friends.filter((f) => foldName(f.name).includes(said)) : listOf(friends);
  const exact = found.filter((f) => foldName(f.name) === said);

  const pick = (who: FriendOrName, control: string) => {
    analytics.tap(who.ids ? 'Friend' : 'New friend', { control });
    onPick(who);
  };

  return (
    <SheetBody title="Add expense with" onClose={onClose}>
      <TextInput
        style={s.input}
        value={typed}
        onChangeText={setTyped}
        placeholder="Name"
        placeholderTextColor={color.inkFaint}
        accessibilityLabel="Name"
        maxLength={NAME_MAX}
        autoCapitalize="words"
        autoCorrect={false}
        // With friends to pick from, the keyboard would only cover them.
        autoFocus={friends.length === 0}
        returnKeyType="done"
        onSubmitEditing={() => {
          if (!name) return;
          // Whoever is called that, or somebody new when it's in nobody's name. Anything else is left to a
          // tap: "Ama" can be half of Aman, and "Riya" is in Priya but isn't her.
          if (exact.length === 1) pick(asWho(exact[0]!), 'keyboard');
          else if (found.length === 0) pick({ name }, 'keyboard');
        }}
      />
      {(found.length > 0 || name !== '') && (
        <RowCard>
          {found.map((f, i) => (
            <BalanceRow
              key={f.id}
              face={<FriendFace name={f.name} />}
              name={f.name}
              note={notes.get(f.id)}
              totals={[]}
              settled={false}
              last={i === found.length - 1 && name === ''}
              onPress={() => pick(asWho(f), 'row')}
            />
          ))}
          {name !== '' && (
            <BalanceRow
              face={<Avatar name={name} size={40} dim />}
              name={exact.length > 0 ? `Someone else called “${name}”` : `Add “${name}”`}
              totals={[]}
              settled={false}
              last
              onPress={() => pick({ name, someoneElse: exact.length > 0 }, 'row')}
            />
          )}
        </RowCard>
      )}
    </SheetBody>
  );
}

const useStyles = makeStyles((color) => ({
  input: {
    // Taller only when a large text size needs it.
    minHeight: 48,
    borderWidth: 1,
    borderColor: color.lineStrong,
    borderRadius: radius.md + 2,
    paddingHorizontal: space.md + 2,
    ...type.body,
    color: color.ink,
    backgroundColor: color.surface,
  },
}));

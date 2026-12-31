/**
 * The link to what's between the user and one friend, outside any group. It
 * is a group's link like any other (Group.pair): whoever holds it sees what's
 * owed, can pay it, and can join, as one of the two. So it's how a friend who
 * is only a name here gets it on their own phone, and how someone already in
 * it gets it on a second one.
 *
 * Opening this makes the link if there isn't one, as Add people does for a
 * group. A group's link is turned off in Manage, which this has none of, so
 * that's here too.
 */

import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';

import { settledByMarking } from '@sattle/core';
import type { Shared } from '../data/friends';
import { reads, recent } from '../data/reads';
import { useAppData } from '../data/useAppData';
import { useActionKeys, useClient } from '../react/SattleProvider';
import { groupLinkToShare, groupLinkUrl } from '../react/useSettleFlow';
import { currencyName } from './CurrencyPicker';
import { ConfirmButton, ErrorState, Loading, Segmented, SheetBody } from './primitives';
import { ShareVia } from './ShareVia';
import { makeStyles, type } from './theme';

/** How new a link read earlier has to be to open on it. It's looked for again behind that. */
const LINK_HEAD_MS = 5 * 60_000;

/**
 * What tells everything two friends share outside a group apart, by its id:
 * the currency. Two in one currency, when each of the two started one before
 * seeing the other's, are numbered.
 */
export function pairLabels(pairs: readonly Shared[]): Map<string, string> {
  return new Map(
    pairs.map(({ snapshot: { group } }, i) => {
      const before = pairs.slice(0, i).filter((x) => x.snapshot.group.currency === group.currency).length;
      return [group.id, before > 0 ? `${currencyName(group.currency)} ${before + 1}` : currencyName(group.currency)];
    })
  );
}

export function FriendLinkSheet({
  pairs,
  onDone,
  onClose,
}: {
  /** What's between the two of them: at least one, and as a rule one for each currency. */
  pairs: readonly Shared[];
  /** It was sent, or turned off: a line saying so. */
  onDone: (note: string) => void;
  onClose: () => void;
}) {
  const [id, setId] = useState(pairs[0]!.snapshot.group.id);
  const pair = pairs.find((x) => x.snapshot.group.id === id) ?? pairs[0]!;
  // Each has a link of its own.
  const tabs = [...pairLabels(pairs)].map(([value, label]) => ({ value, label }));
  return (
    <SheetBody title={`Share with ${pair.them.displayName}`} onClose={onClose}>
      {tabs.length > 1 && <Segmented options={tabs} value={pair.snapshot.group.id} onChange={setId} />}
      <Link key={pair.snapshot.group.id} pair={pair} onDone={onDone} />
    </SheetBody>
  );
}

function Link({ pair, onDone }: { pair: Shared; onDone: (note: string) => void }) {
  const s = useStyles();
  const client = useClient();
  const appData = useAppData();
  const keys = useActionKeys();
  const { id: groupId, currency } = pair.snapshot.group;
  const [url, setUrl] = useState<string | null>(() => {
    const link = recent(appData, reads.groupLink(groupId), LINK_HEAD_MS)?.value;
    return link ? groupLinkUrl(link) : null;
  });
  const [failed, setFailed] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    groupLinkToShare(client, groupId).then(
      (made) => {
        // In memory only: it's a key.
        appData.remember(reads.groupLink(groupId).key, made.link);
        if (live) setUrl(made.url);
      },
      (e) => live && setFailed(e instanceof Error ? e.message : 'Couldn’t make a link. Try again.')
    );
    return () => {
      live = false;
    };
  }, [client, appData, groupId]);

  if (failed) return <ErrorState message={failed} />;
  if (!url) return <Loading lines={2} />;

  // Paying is only for a friend who owes something.
  const see =
    pair.net <= 0
      ? 'See it all, no app needed.'
      : settledByMarking(currency)
        ? 'See what you owe, and mark it paid once you have, no app needed.'
        : 'See what you owe and pay it, no app needed.';
  return (
    <>
      <Text style={s.url} selectable numberOfLines={1}>
        {url}
      </Text>
      <ShareVia
        message={`Here’s what we’ve split, just the two of us. ${see} To join, tap Join there: ${url}`}
        copy={url}
        label="Share the link with"
        // Nothing went: another way can be tried, so the sheet stays and says so itself.
        onDone={(_, said, went) => (went ? onDone(said) : setNote(said))}
      />
      {note && <Text style={s.note}>{note}</Text>}
      {/* Worth knowing before it goes: nothing else asks who's opening it. */}
      <Text style={s.note}>Anyone with this link can join, so send it only to {pair.them.displayName}.</Text>
      <ConfirmButton
        label="Turn off the link"
        confirmLabel="Yes, turn it off"
        onConfirm={async () => {
          await keys.run('remove-link', { groupId, old: url }, (k) => client.removeGroupLink(groupId, k));
          appData.remember(reads.groupLink(groupId).key, null);
          onDone('Link turned off');
        }}
      />
    </>
  );
}

const useStyles = makeStyles((color) => ({
  url: { ...type.amountSm, color: color.inkFaint },
  note: { ...type.caption, color: color.inkMuted },
}));

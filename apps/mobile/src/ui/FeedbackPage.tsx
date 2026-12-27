/**
 * Report a bug, and Send feedback, at the bottom of Account: what they want
 * to say, up to four screenshots, and Send. Under it, what they've sent
 * before and what it was answered (feedback.ts in @sattle/core). An answer
 * also comes up as a popup when the app opens (MessageHost); reading it here
 * counts as having seen it.
 */

import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { FEEDBACK_LIMITS, type Feedback, type FeedbackKind } from '@sattle/core';
import { analytics } from '../analytics/analytics';
import { appPlatform, appVersion } from '../appInfo';
import { choosePictures, pictureUri, type Picture } from '../feedback/pictures';
import { useActionKeys, useAsync, useClient } from '../react/SattleProvider';
import { Button, Card, Glyph, SectionLabel } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';
import { useUnsaved } from './unsaved';

const ASKS: Record<FeedbackKind, string> = {
  bug: 'What went wrong?',
  feedback: 'What would make Sattle better?',
};

export function FeedbackPage({ kind }: { kind: FeedbackKind }) {
  const client = useClient();
  const before = useAsync(() => client.getFeedback(), [client], { key: 'feedback' });
  const reports = before.data?.filter((r) => r.kind === kind) ?? [];

  // They're on screen now, so they needn't come up when the app opens.
  const unseen = reports.flatMap((r) => r.replies.filter((x) => !x.seenAt).map((x) => x.id)).join(' ');
  useEffect(() => {
    for (const id of unseen.split(' ').filter(Boolean)) client.sawReply(id).catch(() => {});
  }, [client, unseen]);

  return (
    <>
      <Form kind={kind} onSent={before.refresh} />
      {reports.length > 0 && (
        <View>
          <SectionLabel>Sent</SectionLabel>
          <View style={{ gap: space.md }}>
            {reports.map((r) => (
              <Sent key={r.id} report={r} />
            ))}
          </View>
        </View>
      )}
    </>
  );
}

function Form({ kind, onSent }: { kind: FeedbackKind; onSent: () => void }) {
  const color = useColors();
  const s = useStyles();
  const client = useClient();
  const keys = useActionKeys();
  const [text, setText] = useState('');
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  useUnsaved(Boolean(text.trim()) || pictures.length > 0);

  const room = FEEDBACK_LIMITS.pictures - pictures.length;

  const add = async () => {
    if (adding || busy) return;
    setAdding(true);
    setError(null);
    try {
      const chosen = await choosePictures(room);
      setPictures((now) => [...now, ...chosen.pictures].slice(0, FEEDBACK_LIMITS.pictures));
      if (chosen.left > 0) {
        setError(chosen.pictures.length === room ? `Only ${FEEDBACK_LIMITS.pictures} screenshots fit.` : 'Couldn’t read every screenshot.');
      }
    } catch {
      setError('Couldn’t open your photos. Try again.');
    } finally {
      setAdding(false);
    }
  };

  const send = async () => {
    if (!text.trim() || busy || adding) return;
    setBusy(true);
    setError(null);
    try {
      const input = { kind, text: text.trim(), platform: appPlatform, appVersion };
      // The screenshots by name: tried again with the same ones, it's the same report.
      await keys.run('feedback', { ...input, pictures: pictures.map((p) => p.id) }, (key) =>
        client.sendFeedback(input, pictures.map((p) => p.jpeg), key)
      );
      setText('');
      setPictures([]);
      setSent(true);
      onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t send that. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Card style={{ gap: space.md }}>
        <View style={s.thanks} accessibilityRole="alert">
          <Glyph name="check" ink={color.accent} weight={2.6} />
          <Text style={s.thanksText}>Sent. Thank you.</Text>
        </View>
        <Button label="Send another" variant="quiet" onPress={() => setSent(false)} />
      </Card>
    );
  }

  return (
    <Card style={{ gap: space.md }}>
      <TextInput
        style={s.input}
        value={text}
        onChangeText={setText}
        placeholder={ASKS[kind]}
        accessibilityLabel={ASKS[kind]}
        placeholderTextColor={color.inkFaint}
        maxLength={FEEDBACK_LIMITS.text}
        editable={!busy}
        multiline
      />
      <View style={s.pictures}>
        {pictures.map((p, i) => (
          <View key={p.id}>
            <Image source={{ uri: pictureUri(p) }} style={s.picture} accessibilityLabel={`Screenshot ${i + 1}`} />
            <Pressable
              onPress={() => {
                analytics.tap('Remove screenshot', { control: 'icon' });
                setPictures((now) => now.filter((x) => x.id !== p.id));
              }}
              disabled={busy}
              hitSlop={10}
              style={s.remove}
              accessibilityRole="button"
              accessibilityLabel={`Remove screenshot ${i + 1}`}
            >
              <Glyph name="close" size={12} weight={3} ink={color.paper} />
            </Pressable>
          </View>
        ))}
        {room > 0 && (
          <Pressable
            onPress={() => {
              analytics.tap('Add screenshots', { control: 'button' });
              void add();
            }}
            disabled={adding || busy}
            style={({ pressed }) => [s.add, pressed && { opacity: 0.6 }]}
            accessibilityRole="button"
            accessibilityLabel="Add screenshots"
            accessibilityState={{ busy: adding }}
          >
            <View style={[s.picture, s.addTile]}>
              {adding ? <ActivityIndicator color={color.inkMuted} /> : <Glyph name="photo" ink={color.inkMuted} />}
              {/* In the tile, not beside it, so it and three screenshots are one row on a narrow phone. */}
              {pictures.length > 0 && <Text style={s.count}>{`${pictures.length} of ${FEEDBACK_LIMITS.pictures}`}</Text>}
            </View>
            {pictures.length === 0 && <Text style={s.addText}>Add screenshots</Text>}
          </Pressable>
        )}
      </View>
      {error && <Text style={s.error}>{error}</Text>}
      <Button label="Send" variant="primary" busy={busy} disabled={!text.trim() || adding} onPress={send} />
    </Card>
  );
}

/** One they sent: their words, when, and what came back. */
function Sent({ report }: { report: Feedback }) {
  const s = useStyles();
  const when = new Date(report.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const n = report.pictures;
  return (
    <Card style={{ gap: space.sm }}>
      <Text style={s.body}>{report.text}</Text>
      <Text style={s.meta}>{n > 0 ? `${when} · ${n} ${n === 1 ? 'screenshot' : 'screenshots'}` : when}</Text>
      {report.replies.map((r) => (
        <View key={r.id} style={s.reply}>
          <Text style={s.replyFrom}>Sattle</Text>
          <Text style={s.body}>{r.text}</Text>
        </View>
      ))}
    </Card>
  );
}

const PICTURE = 64;

const useStyles = makeStyles((color) => ({
  input: {
    minHeight: 120,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    borderRadius: radius.md,
    padding: space.md,
    ...type.body,
    color: color.ink,
    backgroundColor: color.paper,
    textAlignVertical: 'top',
  },
  pictures: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.md },
  picture: { width: PICTURE, height: PICTURE, borderRadius: radius.md, backgroundColor: color.surfaceSunken },
  remove: {
    position: 'absolute',
    top: -7,
    right: -7,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.ink,
  },
  add: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  addTile: { alignItems: 'center', justifyContent: 'center', gap: 2, borderWidth: 1, borderStyle: 'dashed', borderColor: color.lineStrong },
  addText: { ...type.label, color: color.inkMuted },
  count: { ...type.caption, color: color.inkMuted },
  thanks: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingTop: space.sm },
  thanksText: { ...type.heading, color: color.ink },
  body: { ...type.body, color: color.ink },
  meta: { ...type.caption, color: color.inkFaint },
  reply: { gap: 2, padding: space.md, borderRadius: radius.md, backgroundColor: color.accentWash },
  replyFrom: { ...type.label, color: color.accent },
  error: { ...type.caption, color: color.danger },
}));

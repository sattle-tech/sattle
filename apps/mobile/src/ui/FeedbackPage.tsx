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
  // Once their words are in and a screenshot isn't: the report they're on, and the screenshots it was sent with,
  // in order. `pictures` is then what's left to send.
  const [report, setReport] = useState<{ id: string; order: string[] } | null>(null);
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

  const done = () => {
    setText('');
    setPictures([]);
    setReport(null);
    setError(null);
    setSent(true);
  };

  const remove = (p: Picture) => {
    const left = pictures.filter((x) => x.id !== p.id);
    if (report && left.length === 0) done();
    else setPictures(left);
  };

  /**
   * The words, once, and then the screenshots, one after another: all at once, on a slow connection,
   * none might make it in time. Trying again once the words are in is for the screenshots that are
   * left, on the same report, whichever of them they've taken off since.
   */
  const send = async () => {
    if ((!report && !text.trim()) || busy || adding) return;
    setBusy(true);
    setError(null);
    let on = report;
    const arrived = new Set<string>();
    try {
      if (!on) {
        const input = { kind, text: text.trim(), platform: appPlatform, appVersion };
        const { id } = await keys.run('feedback', input, (key) => client.sendFeedback(input, key));
        on = { id, order: pictures.map((p) => p.id) };
      }
      for (const p of pictures) {
        await client.sendScreenshot(on.id, on.order.indexOf(p.id), p.jpeg);
        arrived.add(p.id);
      }
      done();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t send that. Try again.');
      if (on) {
        setText('');
        setReport(on);
        setPictures(pictures.filter((p) => !arrived.has(p.id)));
      }
    } finally {
      setBusy(false);
      if (on) onSent();
    }
  };

  if (sent) {
    return (
      <Card style={{ gap: space.md }}>
        <Arrived>Sent. Thank you.</Arrived>
        <Button label="Send another" variant="quiet" onPress={() => setSent(false)} />
      </Card>
    );
  }

  if (report) {
    return (
      <Card style={{ gap: space.md }}>
        <Arrived>What you wrote was sent.</Arrived>
        <View style={s.pictures}>
          <Thumbs pictures={pictures} disabled={busy} onRemove={remove} />
        </View>
        {error && <Text style={s.error}>{error}</Text>}
        <Button label={pictures.length === 1 ? 'Send screenshot' : 'Send screenshots'} variant="primary" busy={busy} onPress={send} />
        <Button label="Skip" variant="quiet" disabled={busy} onPress={done} />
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
        <Thumbs pictures={pictures} disabled={busy} onRemove={remove} />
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

/** What has got through, with a tick. */
function Arrived({ children }: { children: string }) {
  const color = useColors();
  const s = useStyles();
  return (
    <View style={s.thanks} accessibilityRole="alert">
      <Glyph name="check" ink={color.accent} weight={2.6} />
      <Text style={s.thanksText}>{children}</Text>
    </View>
  );
}

/** The screenshots to send, each with a cross that takes it off. */
function Thumbs({ pictures, disabled, onRemove }: { pictures: readonly Picture[]; disabled: boolean; onRemove: (p: Picture) => void }) {
  const color = useColors();
  const s = useStyles();
  return pictures.map((p, i) => (
    <View key={p.id}>
      <Image source={{ uri: pictureUri(p) }} style={s.picture} accessibilityLabel={`Screenshot ${i + 1}`} />
      <Pressable
        onPress={() => {
          analytics.tap('Remove screenshot', { control: 'icon' });
          onRemove(p);
        }}
        disabled={disabled}
        hitSlop={10}
        style={s.remove}
        accessibilityRole="button"
        accessibilityLabel={`Remove screenshot ${i + 1}`}
      >
        <Glyph name="close" size={12} weight={3} ink={color.paper} />
      </Pressable>
    </View>
  ));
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

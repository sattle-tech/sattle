/**
 * Contact us, at the bottom of Account: the group on Signal where Sattle is
 * talked about, and an email address. Both open in another app, so nothing
 * said there comes through Sattle.
 */

import React, { useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { openAppLink } from './openLink';
import { Button, Card, Glyph, type GlyphName } from './primitives';
import { copyText } from './share';
import { makeStyles, space, type, useColors } from './theme';

/** Opens the group in Signal, or in a browser a page that says how to get it. Resetting the link there ends this one. */
export const SIGNAL_GROUP = 'https://signal.group/#CjQKIKYDLNadts3IzjOdvrmb3h7CiWEUtJBaWQyNEffPozqvEhBwk05gd3rwZPEybqmJ-7P3';
export const CONTACT_EMAIL = 'contact@sattle.tech';

export function ContactPage() {
  const color = useColors();
  const s = useStyles();
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const copy = async () => setNote(await copyText(CONTACT_EMAIL));

  return (
    <>
      <Card style={{ gap: space.lg }}>
        <View style={s.top}>
          <Mark name="chat" />
          <View style={s.words}>
            <Text style={s.title} accessibilityRole="header">
              Join the discussion
            </Text>
            <Text style={s.body}>Ask for help, share ideas and hear what’s next, with the people who make and use Sattle.</Text>
          </View>
        </View>
        <Button
          label="Join us on Signal"
          variant="primary"
          onPress={() => {
            setFailed(false);
            Linking.openURL(SIGNAL_GROUP).catch(() => setFailed(true));
          }}
        />
        {failed && <Text style={s.error}>Couldn’t open Signal. Try again.</Text>}
      </Card>

      <Card style={{ gap: space.sm }}>
        <View style={[s.top, { alignItems: 'center' }]}>
          <Pressable
            onPress={() => {
              analytics.tap('Email us', { control: 'link' });
              setNote(null);
              // A phone with no email app set up can't open it: then they have the address to paste.
              openAppLink(`mailto:${CONTACT_EMAIL}`).catch(copy);
            }}
            accessibilityRole="link"
            accessibilityLabel={`Email us, ${CONTACT_EMAIL}`}
            style={({ pressed }) => [s.email, pressed && { opacity: 0.6 }]}
          >
            <Mark name="mail" />
            <View style={s.words}>
              <Text style={s.title}>Email us</Text>
              <Text style={[s.body, { color: color.accent }]}>{CONTACT_EMAIL}</Text>
            </View>
          </Pressable>
          <Glyph name="copy" label="Copy email address" ink={color.inkMuted} onPress={copy} />
        </View>
        {note && (
          <Text style={s.note} accessibilityLiveRegion="polite">
            {note}
          </Text>
        )}
      </Card>
    </>
  );
}

function Mark({ name }: { name: GlyphName }) {
  const color = useColors();
  const s = useStyles();
  return (
    <View style={s.mark}>
      <Glyph name={name} ink={color.accent} />
    </View>
  );
}

const MARK = 44;

const useStyles = makeStyles((color) => ({
  top: { flexDirection: 'row', gap: space.md },
  words: { flex: 1, gap: 2 },
  mark: { width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.accentWash },
  title: { ...type.heading, color: color.ink },
  body: { ...type.body, color: color.inkMuted },
  email: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
  // Under the words, not under the mark.
  note: { ...type.caption, color: color.inkMuted, marginLeft: MARK + space.md },
  error: { ...type.caption, color: color.danger },
}));

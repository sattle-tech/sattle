/**
 * Account → Widgets: the app's two buttons for a phone's home screen. Where the
 * phone lets an app put one there (widgets/homeWidgets.ts), a tap on its row
 * here does. Where it doesn't, as on an iPhone, the page says how it's done.
 */

import React, { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { analytics } from '../analytics/analytics';
import { billScanner } from '../bill/scanner';
import { homeWidgets, type HomeWidget } from '../widgets/homeWidgets';
import { Card, Divider, Glyph, type GlyphName } from './primitives';
import { makeStyles, radius, space, type, useColors } from './theme';

const WIDGETS: ReadonlyArray<{ which: HomeWidget; name: string; does: string; icon: GlyphName }> = [
  { which: 'add', name: 'Add expense', does: 'Opens a new expense', icon: 'plus' },
  { which: 'scan', name: 'Scan bill', does: 'Opens the camera, for a group in rupees', icon: 'camera' },
];

/** In the words the phone's own screens have for it. */
function howTo(): string {
  if (Platform.OS !== 'ios') return 'To add one, touch and hold an empty part of your home screen, tap Widgets, and find Sattle.';
  const edit = parseInt(String(Platform.Version), 10) >= 18 ? 'tap Edit, then Add Widget' : 'tap + at the top';
  return `To add one, touch and hold an empty part of your Home Screen, ${edit}, and find Sattle.`;
}

export function WidgetsPage() {
  const s = useStyles();
  const color = useColors();
  const phone = homeWidgets();
  // A home screen can turn out not to take one after all. Then it's done by hand there too.
  const [byHand, setByHand] = useState(!phone?.canPin);

  const row = ({ which, name, does, icon }: (typeof WIDGETS)[number]) => {
    const filled = which === 'add';
    const drawn = (
      <>
        <View style={[s.tile, filled && { backgroundColor: color.accent, borderColor: color.accent }]}>
          <Glyph name={icon} ink={filled ? color.onAccent : color.accent} size={22} weight={2} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{name}</Text>
          <Text style={s.does}>{does}</Text>
        </View>
      </>
    );
    if (byHand) return <View style={s.row}>{drawn}</View>;
    return (
      <Pressable
        onPress={() => {
          analytics.tap('Add widget', { control: 'row', which });
          phone!.pin(which).then(
            (asked) => asked || setByHand(true),
            () => setByHand(true)
          );
        }}
        accessibilityRole="button"
        accessibilityLabel={`Put ${name} on your home screen`}
        style={({ pressed }) => [s.row, pressed && { backgroundColor: color.surfaceSunken }]}
      >
        {drawn}
        <Text style={s.add}>Add</Text>
      </Pressable>
    );
  };

  return (
    <View style={{ gap: space.lg }}>
      <Text style={s.body}>One tap from your home screen. They show nothing of your groups or what you owe.</Text>
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        {WIDGETS.filter((w) => w.which !== 'scan' || billScanner).map((w, i) => (
          <View key={w.which}>
            {i > 0 && <Divider />}
            {row(w)}
          </View>
        ))}
      </Card>
      {byHand && <Text style={s.body}>{howTo()}</Text>}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  body: { ...type.body, color: color.inkMuted },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  tile: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: { ...type.label, color: color.ink },
  does: { ...type.caption, color: color.inkFaint, marginTop: 2 },
  add: { ...type.label, color: color.accent },
}));

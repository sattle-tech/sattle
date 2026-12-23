/**
 * A button at the top of a screen: the + on Friends. On an iPhone it's a
 * circle of glass, as the system's own header buttons are. On Android, and in
 * a browser, it's the icon alone. On a group's or a friend's cover the
 * buttons are a shade of the cover instead.
 */

import React from 'react';

import { Glass, IOS } from './glass';
import { Glyph, type GlyphName } from './primitives';

/** How tall one is, and how wide. */
export const HEADER_BUTTON = 44;

export function HeaderButton({ name, label, onPress }: { name: GlyphName; label: string; onPress: () => void }) {
  const icon = <Glyph name={name} label={label} onPress={onPress} weight={2.2} />;
  return IOS ? <Glass style={{ borderRadius: HEADER_BUTTON / 2 }}>{icon}</Glass> : icon;
}

/**
 * What's drawn on a group's cover band, and on a hero (Hero.tsx): a light in
 * the cover's lighter shade from the top right corner, two panes of glass one
 * over the other, each with a fine light edge, and a dotted zigzag, so the
 * band reads as the group's own and not a plain bar. Laid over the band,
 * behind what's on it. `plain` is without the zigzag, for a cover with
 * something of its own there.
 *
 * The light stays up in its corner, and the panes add little of their own:
 * white has to hold 4.5:1 wherever a long name may run, over a pane's edge
 * too. So an edge is lit at its right end and all but gone by its left.
 */

import React, { useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import type { Cover } from './theme';

/** How bright a pane's edge gets, at the most that text can cross. */
const EDGE = 0.08;

export function CoverArt({ cover, plain }: { cover: Cover; plain?: boolean }) {
  // An id is the whole page's in a browser, and there's a cover on the screen under this one.
  const id = useId().replace(/\W/g, '');
  return (
    // In a box of its own, edge to edge on the band. Straight on the band, the drawing's "100%"
    // was measured inside the band's padding on a phone, and it stopped that far short of the
    // right and bottom edges; a browser measures to the edges either way.
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="0 0 390 230" preserveAspectRatio="xMaxYMin slice">
        <Defs>
          <RadialGradient id={`light${id}`} cx={350} cy={-20} rx={260} ry={120} fx={350} fy={-20} gradientUnits="userSpaceOnUse">
            <Stop offset={0} stopColor={cover.light} stopOpacity={0.85} />
            <Stop offset={1} stopColor={cover.light} stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id={`edge${id}`} x1="0.8" y1="0" x2="0" y2="0.6">
            <Stop offset={0} stopColor="#FFFFFF" stopOpacity={EDGE} />
            <Stop offset={1} stopColor="#FFFFFF" stopOpacity={0.03} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={-20} width={390} height={270} fill={`url(#light${id})`} />
        <Rect x={230} y={-40} width={210} height={150} rx={24} fill="#FFFFFF" fillOpacity={0.05} stroke={`url(#edge${id})`} strokeWidth={1} rotation={18} origin="335, 35" />
        <Rect x={262} y={70} width={190} height={140} rx={24} fill={cover.dark} fillOpacity={0.55} stroke={`url(#edge${id})`} strokeWidth={1} rotation={-12} origin="357, 140" />
        {!plain && (
          <Path
            d="M-20 206 L40 174 L100 206 L160 174 L220 206 L280 174 L340 206 L400 174"
            fill="none"
            stroke="#FFFFFF"
            strokeOpacity={0.3}
            strokeWidth={2}
            strokeDasharray="2 8"
            strokeLinecap="round"
          />
        )}
      </Svg>
    </View>
  );
}

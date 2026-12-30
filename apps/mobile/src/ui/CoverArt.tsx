/**
 * What's drawn on a group's cover band: two rounded shapes in the cover's
 * lighter and darker shade, and a dotted zigzag, so the band reads as the
 * group's own and not a plain bar. Laid over the band, behind what's on it.
 * `plain` is without the zigzag, for a cover with something of its own there.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import type { Cover } from './theme';

export function CoverArt({ cover, plain }: { cover: Cover; plain?: boolean }) {
  return (
    // In a box of its own, edge to edge on the band. Straight on the band, the drawing's "100%"
    // was measured inside the band's padding on a phone, and it stopped that far short of the
    // right and bottom edges; a browser measures to the edges either way.
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="0 0 390 230" preserveAspectRatio="xMaxYMin slice">
        <Rect x={230} y={-40} width={210} height={150} rx={22} fill={cover.light} rotation={18} origin="335, 35" />
        <Rect x={262} y={70} width={190} height={140} rx={22} fill={cover.dark} rotation={-12} origin="357, 140" />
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

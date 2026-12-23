/**
 * Tells the second tap of a double tap from a tap of its own. Some things go
 * when they're tapped, and what was after them moves into their place: a
 * friend's chip, a question that's been answered. The second tap would then
 * land on that, and do something nobody has read yet.
 */

import { useCallback, useMemo, useRef } from 'react';
import type { GestureResponderEvent } from 'react-native';

/** A tap this soon after the last, and this close to it, is the second of a double tap. */
const DOUBLE_TAP_MS = 400;
const DOUBLE_TAP_PX = 24;

/** Asked at each tap on any of the things that take each other's place at once, and held by what stays when one of them goes. */
export function useSecondTap(): (e: GestureResponderEvent) => boolean {
  const last = useRef({ at: 0, x: 0, y: 0 });
  return useCallback((e) => {
    const { pageX: x, pageY: y } = e.nativeEvent;
    const { at, ...was } = last.current;
    last.current = { at: Date.now(), x, y };
    return Date.now() - at < DOUBLE_TAP_MS && Math.hypot(x - was.x, y - was.y) < DOUBLE_TAP_PX;
  }, []);
}

export interface JustMoved {
  /** The answer has come, and something else is where the last thing was. */
  moved: () => void;
  /** Whether that was only now: a tap here was meant for what's gone. */
  just: () => boolean;
}

/**
 * The same for things that go once the server has answered. That can take
 * longer than a double tap, and someone who taps again while they wait hits
 * whatever comes next, so it's counted from the answer and not from the tap.
 */
export function useJustMoved(): JustMoved {
  const at = useRef(0);
  return useMemo(
    () => ({
      moved: () => void (at.current = Date.now()),
      just: () => Date.now() - at.current < DOUBLE_TAP_MS,
    }),
    []
  );
}

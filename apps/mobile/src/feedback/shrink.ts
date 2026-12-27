/**
 * Making a screenshot small enough to send. A phone's screenshot is a few MB
 * as it's saved, and the server takes FEEDBACK_LIMITS.pictureBytes. Going by
 * its shorter side keeps the words on a long, scrolled one readable, which
 * going by the longer would not.
 *
 * Nothing here imports React Native, so it runs under vitest.
 */

import { FEEDBACK_LIMITS } from '@sattle/core';

/** Tried in turn until one is small enough: the most its shorter side can be, in pixels, and the JPEG's quality. */
const STEPS = [
  { side: 1080, quality: 0.8 },
  { side: 1080, quality: 0.5 },
  { side: 720, quality: 0.5 },
  { side: 480, quality: 0.4 },
] as const;

/** One side to resize to, the other following. */
export type Size = { width: number } | { height: number };

const bytesOf = (base64: string) => Math.floor((base64.replace(/=+$/, '').length * 3) / 4);

/**
 * The picture as a JPEG in base64, no bigger than the server takes, or null
 * when even the smallest is. `draw` makes one: at that size, or as it is.
 */
export async function shrink(
  { width, height }: { width: number; height: number },
  draw: (size: Size | null, quality: number) => Promise<string>
): Promise<string | null> {
  for (const { side, quality } of STEPS) {
    const size = Math.min(width, height) <= side ? null : width <= height ? { width: side } : { height: side };
    const jpeg = await draw(size, quality);
    if (bytesOf(jpeg) <= FEEDBACK_LIMITS.pictureBytes) return jpeg;
  }
  return null;
}

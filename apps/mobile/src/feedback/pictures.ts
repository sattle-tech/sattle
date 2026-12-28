/**
 * Choosing screenshots to go with a report: the phone's own photo picker, or
 * the browser's, which hands over what was picked and nothing else, so there
 * is no permission to ask for. Each is made into a JPEG of a size to send
 * (shrink.ts), which also leaves behind whatever the photo said about where
 * and when it was taken.
 */

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';

import { forgetCopies } from './copies';
import { shrink, type Size } from './shrink';

export interface Picture {
  /** Its own, so the same screenshot chosen twice is two. */
  id: string;
  /** Base64, as it's sent. */
  jpeg: string;
}

/** To draw one on screen. */
export const pictureUri = (p: Picture) => `data:image/jpeg;base64,${p.jpeg}`;

async function drawn(uri: string, size: Size | null, quality: number): Promise<string> {
  const context = ImageManipulator.manipulate(uri);
  try {
    const image = await (size ? context.resize(size) : context).renderAsync();
    try {
      const { base64 } = await image.saveAsync({ base64: true, compress: quality, format: SaveFormat.JPEG });
      if (!base64) throw new Error('No picture came back.');
      return base64;
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

let made = 0;

/**
 * Up to `room` screenshots, in the order they were picked: none when the
 * picker was closed. `left` is how many of those picked aren't among them,
 * for there being no room (a browser lets any number be picked) or for one
 * that couldn't be read.
 */
export async function choosePictures(room: number): Promise<{ pictures: Picture[]; left: number }> {
  const picked = await launchImageLibraryAsync({
    mediaTypes: ['images'],
    // Android's picker for several can't be asked for one.
    allowsMultipleSelection: room > 1,
    selectionLimit: room,
    orderedSelection: true,
  });
  if (picked.canceled) return { pictures: [], left: 0 };
  const pictures: Picture[] = [];
  try {
    // One at a time: each is held whole in memory while it's drawn.
    for (const asset of picked.assets.slice(0, room)) {
      const jpeg = await shrink(asset, (size, quality) => drawn(asset.uri, size, quality)).catch(() => null);
      if (jpeg) pictures.push({ id: `${Date.now()}-${made++}`, jpeg });
    }
  } finally {
    forgetCopies(picked.assets.map((a) => a.uri));
  }
  return { pictures, left: picked.assets.length - pictures.length };
}

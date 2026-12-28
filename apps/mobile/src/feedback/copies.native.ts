/**
 * What choosing screenshots leaves on the phone. The picker gives the app a
 * copy of each photo picked, and making one smaller writes a file at every
 * try, though only what's in memory is sent. Nothing else deletes them, so
 * they'd outlast the report and the account. The photos themselves are the
 * phone's, and aren't touched.
 */

import { Directory, File, Paths } from 'expo-file-system';

/** The folders in the app's cache that expo-image-picker and expo-image-manipulator write to. Only feedback uses either. */
const FOLDERS = ['ImagePicker', 'ImageManipulator'];

function remove(it: File | Directory): void {
  try {
    if (it.exists) it.delete();
  } catch {
    // Still there. It's in the cache, which the phone empties when space runs short, and the next time tries again.
  }
}

/** Deletes them all. `picked` is what the picker gave, which an iPhone may keep beside its folder and not in it. */
export function forgetCopies(picked: readonly string[]): void {
  for (const uri of picked) if (uri.startsWith(Paths.cache.uri)) remove(new File(uri));
  for (const name of FOLDERS) remove(new Directory(Paths.cache, name));
}

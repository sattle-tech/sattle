/** The links the phone opens the app with: the one it was started with, then any that come while it's running. */

import { Linking, Platform } from 'react-native';

import { billScanner } from '../bill/scanner';

type Open = (url: string) => void;

let watching: Open | null = null;
/**
 * One that came with nobody watching: until they've signed in, and seen what the app does, there's no group to
 * open. It's kept for when there is, as the one the app was started with is. Of several, the last is what they want.
 */
let missed: string | null = null;
/**
 * The one it was started with has been looked at. It stays the same for as long as the app runs,
 * so someone who signs out and in again isn't sent where it leads a second time.
 */
let started = false;

// For as long as the app runs, so there's nothing to remove.
Linking.addEventListener('url', ({ url }) => {
  if (watching) watching(url);
  else missed = url;
});

export function watchOpened(open: Open): () => void {
  watching = open;
  const url = missed;
  missed = null;
  if (url) open(url);
  // Older than any that was missed.
  else if (!started) {
    Linking.getInitialURL()
      // An iPhone that's sharing a file from its Files app starts this one without a link, and sends it a moment
      // later, when nobody here may be listening yet. But by then the phone's side has the file.
      .then(async (first) => first ?? (Platform.OS === 'ios' && (await billScanner?.receive?.()) ? 'file:' : null))
      .then((first) => first && open(first))
      .catch(() => {});
  }
  started = true;
  return () => {
    if (watching === open) watching = null;
  };
}

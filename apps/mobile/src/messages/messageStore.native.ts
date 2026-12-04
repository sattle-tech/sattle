/**
 * The admin site's messages, as this phone knows them: a file in the app's
 * documents folder, which the phone never empties, so a message meant to
 * show once doesn't come back because space ran short. It holds nothing
 * private: messages everyone is sent, and when each was shown here.
 */

import { File, Paths } from 'expo-file-system';

const file = () => new File(Paths.document, 'sattle-messages.json');

export function readMessages(): string | null {
  try {
    const f = file();
    return f.exists ? f.textSync() : null;
  } catch {
    return null;
  }
}

export function writeMessages(text: string): void {
  try {
    file().write(text);
  } catch {
    // Can't be kept: a message meant to show once may show again.
  }
}

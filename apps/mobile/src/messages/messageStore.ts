/**
 * Where this device keeps what it knows of the admin site's messages: the
 * last list the server sent, and what each one has done here (MessageSeen).
 * Web: localStorage. Losing it means a message meant to show once may show
 * once more, nothing worse.
 *
 * Native uses messageStore.native.ts instead; Metro picks that file on iOS
 * and Android.
 */

const KEY = 'sattle.messages';

export function readMessages(): string | null {
  try {
    return globalThis.localStorage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeMessages(text: string): void {
  try {
    globalThis.localStorage?.setItem(KEY, text);
  } catch {
    // Storage blocked or full: what was seen lasts until the tab closes.
  }
}

/**
 * Whether there's something typed on the page that's showing which leaving it
 * would lose. The page says so while it's up. What would take someone off it
 * unasked, a tap on a widget or a message's button or a bill shared with the
 * app, looks here first (WidgetAsk, LeaveAsk). So every page with a field to
 * type in says it, while what's typed isn't on its way to being saved.
 */

import { useEffect } from 'react';

const pages = new Set<object>();
export const hasUnsaved = () => pages.size > 0;

export function useUnsaved(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    const page = {};
    pages.add(page);
    return () => void pages.delete(page);
  }, [unsaved]);
}

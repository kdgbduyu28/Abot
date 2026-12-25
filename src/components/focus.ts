import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

/** The id of the heading that names the current view; see `Heading` in ui.tsx. */
export const VIEW_HEADING = 'view-heading';

/**
 * When `view` changes and that removed the focused control (a pressed button, say), the
 * browser drops focus to the top of the page. Move it to the element with `id` instead.
 * If the control came back under its own id (a theme change rebuilds the page), that wins.
 * Focus that is still on something is left alone. Web only.
 */
export function useKeepFocus(view: string, id: string = VIEW_HEADING): void {
  const last = useRef<Element | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    last.current = document.activeElement;
    const on = (e: FocusEvent) => {
      last.current = e.target as Element;
    };
    document.addEventListener('focusin', on);
    return () => document.removeEventListener('focusin', on);
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const lost = !!last.current && !last.current.isConnected;
    const nowhere = !document.activeElement || document.activeElement === document.body;
    if (!lost || !nowhere) return;
    const same = last.current?.id ? document.getElementById(last.current.id) : null;
    (same ?? document.getElementById(id))?.focus();
  }, [view, id]);
}

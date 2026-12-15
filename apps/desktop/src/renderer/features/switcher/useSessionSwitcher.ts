import { useEffect, useRef, useState } from 'react';
import { switchOrder } from './switch-order.ts';

interface SwitcherOptions {
  /** The active sessions, in the order of the sidebar. */
  active: readonly string[];
  /** The sessions from the most recently opened. */
  recent: readonly string[];
  current: string | null;
  /** Whether the switcher may start now, such as no dialog being open. */
  enabled: () => boolean;
  onOpen: (sessionId: string) => void;
}

/**
 * Switches sessions with Ctrl+Tab. While Ctrl is held, each Tab marks the next session of
 * switchOrder and Shift+Tab the one before; releasing Ctrl opens the marked session. Escape,
 * or the window losing the focus, ends the switch without opening anything. Returns the
 * marked session, or null when no switch is under way.
 */
export function useSessionSwitcher({
  active,
  recent,
  current,
  enabled,
  onOpen,
}: SwitcherOptions): string | null {
  const [marked, setMarked] = useState<string | null>(null);
  // The order is fixed when the switch starts, so a session that moves in the sidebar during
  // the switch does not move under the mark.
  const order = useRef<string[] | null>(null);
  const markedRef = useRef<string | null>(null);
  const latest = useRef({ active, recent, current, enabled, onOpen });
  useEffect(() => {
    latest.current = { active, recent, current, enabled, onOpen };
  });

  useEffect(() => {
    const mark = (id: string | null) => {
      markedRef.current = id;
      setMarked(id);
    };
    const end = () => {
      order.current = null;
      mark(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (order.current && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        end();
        return;
      }
      if (event.code !== 'Tab' || !event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing) return;
      const now = latest.current;
      if (!order.current) {
        if (!now.enabled()) return;
        const found = switchOrder(now.recent, now.active, now.current);
        if (found.length < 2) return;
        order.current = found;
      }
      event.preventDefault();
      event.stopPropagation();
      const list = order.current;
      const at = markedRef.current ? list.indexOf(markedRef.current) : 0;
      const step = event.shiftKey ? -1 : 1;
      mark(list[(Math.max(at, 0) + step + list.length) % list.length]!);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Control' || !order.current) return;
      const target = markedRef.current;
      end();
      if (target && target !== latest.current.current) latest.current.onOpen(target);
    };
    // The capture phase runs before the terminal sees the key.
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', end);
    };
  }, []);

  return marked;
}

import { useEffect, useRef, useState } from 'react';
import { switchOrder } from './switch-order.ts';

interface SwitcherOptions {
  /** The active sessions, in the order of the sidebar. */
  active: readonly string[];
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
  current,
  enabled,
  onOpen,
}: SwitcherOptions): string | null {
  const [marked, setMarked] = useState<string | null>(null);
  // The order is fixed when the switch starts, so a session that moves in the sidebar during
  // the switch does not move under the mark.
  const order = useRef<string[] | null>(null);
  const markedRef = useRef<string | null>(null);
  const latest = useRef({ active, current, enabled, onOpen });
  useEffect(() => {
    latest.current = { active, current, enabled, onOpen };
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
        const found = switchOrder(now.active, now.current);
        // With no open session in the order, a single session is a target.
        if (found.length < (now.current && found[0] === now.current ? 2 : 1)) return;
        order.current = found;
      }
      event.preventDefault();
      event.stopPropagation();
      const list = order.current;
      const step = event.shiftKey ? -1 : 1;
      const at = markedRef.current
        ? Math.max(list.indexOf(markedRef.current), 0)
        : list[0] === now.current
          ? 0
          : null;
      // The first Tab without an open session at the start marks the first or the last row.
      if (at === null) mark(step === 1 ? list[0]! : list[list.length - 1]!);
      else mark(list[(at + step + list.length) % list.length]!);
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

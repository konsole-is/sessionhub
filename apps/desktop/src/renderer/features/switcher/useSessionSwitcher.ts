import { useEffect, useRef, useState } from 'react';
import type { ShortcutMap } from '../../keys/shortcuts-map.ts';
import { isTextField, needsYouStep } from '../../shortcuts.ts';
import { needsYouSwitchOrder, switchOrder } from './switch-order.ts';

interface SwitcherOptions {
  /** The active sessions, in the order of the sidebar. */
  active: readonly string[];
  /** The sessions that need the owner, in the order of the sidebar. */
  needsYou: readonly string[];
  current: string | null;
  /** Whether `current` is on screen, and not behind another view such as Settings. */
  showing: boolean;
  shortcuts: ShortcutMap;
  /** Whether the switcher may act now, such as no dialog being open. */
  enabled: () => boolean;
  /** Called when a switch starts, and when the key of `nextNeedsYou` finds no session. */
  onStart: () => void;
  onOpen: (sessionId: string) => void;
}

type Kind = 'active' | 'needsYou';

interface Switch {
  kind: Kind;
  // The order is fixed when the switch starts, so a session that moves in the sidebar during
  // the switch does not move under the mark.
  order: string[];
  marked: string | null;
}

/** The step of a key event and the list that it goes through, or null for any other key. */
function stepOf(
  event: KeyboardEvent,
  shortcuts: ShortcutMap,
  switching: boolean,
): { kind: Kind; step: 1 | -1 } | null {
  if (event.isComposing) return null;
  if (event.code === 'Tab' && event.ctrlKey && !event.altKey && !event.metaKey)
    return { kind: 'active', step: event.shiftKey ? -1 : 1 };
  // Settings records a new key for a shortcut.
  if (event.target instanceof Element && event.target.closest('[data-key-recorder]')) return null;
  const input = {
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    inTextField: isTextField(event.target),
  };
  const step = needsYouStep(input, shortcuts, switching);
  return step && { kind: 'needsYou', step };
}

/** Whether a keyup lets go of a modifier that holds the switch. */
function lifts(event: KeyboardEvent, kind: Kind, shortcuts: ShortcutMap): boolean {
  if (kind === 'active') return event.key === 'Control';
  const key = shortcuts.get('nextNeedsYou')?.key;
  if (!key) return true;
  // Alt can have the name of another key while Shift is down, so its flag counts too.
  return (
    (key.ctrl && (event.key === 'Control' || !event.ctrlKey)) ||
    (key.alt && (event.key === 'Alt' || !event.altKey)) ||
    (key.mod && (event.key === 'Meta' || !event.metaKey))
  );
}

/**
 * Switches sessions with Ctrl+Tab, or with the key of `nextNeedsYou` for the sessions that need
 * the owner. While the modifiers of the key are held, each press marks the next session of that
 * list and a press with Shift the one before; releasing a modifier opens the marked session.
 * Escape, or the window losing the focus, ends the switch without opening anything. The other
 * key starts over with its own list. Returns the marked session, or null when no switch is
 * under way.
 */
export function useSessionSwitcher(options: SwitcherOptions): string | null {
  const [marked, setMarked] = useState<string | null>(null);
  const running = useRef<Switch | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    const run = (next: Switch | null) => {
      running.current = next;
      setMarked(next?.marked ?? null);
    };
    // The key for the sessions that need the owner can open the session behind Settings.
    const openSession = (kind: Kind) => {
      const { current, showing } = latest.current;
      return kind === 'active' || showing ? current : null;
    };
    const start = (kind: Kind): Switch | null => {
      const { active, needsYou } = latest.current;
      const from = openSession(kind);
      const order =
        kind === 'active' ? switchOrder(active, from) : needsYouSwitchOrder(needsYou, from);
      const startsAtOpen = from !== null && order[0] === from;
      // With no open session in the order, a single session is a target.
      if (order.length < (startsAtOpen ? 2 : 1)) return null;
      return { kind, order, marked: startsAtOpen ? from : null };
    };
    const take = (event: KeyboardEvent) => {
      event.preventDefault();
      // The shortcuts of the app listen on the window too, and must not act on this key.
      event.stopImmediatePropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (running.current && event.key === 'Escape') {
        take(event);
        run(null);
        return;
      }
      const { shortcuts, enabled, onStart } = latest.current;
      const pressed = stepOf(event, shortcuts, running.current !== null);
      if (!pressed) return;
      if (!enabled()) {
        run(null);
        return;
      }
      let now = running.current;
      if (now?.kind !== pressed.kind) {
        now = start(pressed.kind);
        // The agent would read Ctrl+Alt+J as a new line in its prompt.
        if (now || pressed.kind === 'needsYou') {
          take(event);
          onStart();
        }
        if (!now) {
          run(null);
          return;
        }
      } else take(event);
      const { order } = now;
      const at = now.marked ? order.indexOf(now.marked) : null;
      // The first press without an open session at the start marks the first or the last row.
      const next =
        at === null
          ? order.at(pressed.step === 1 ? 0 : -1)!
          : order[(at + pressed.step + order.length) % order.length]!;
      run({ ...now, marked: next });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const now = running.current;
      if (!now || !lifts(event, now.kind, latest.current.shortcuts)) return;
      run(null);
      const { enabled, onOpen } = latest.current;
      if (now.marked && now.marked !== openSession(now.kind) && enabled()) onOpen(now.marked);
    };
    const onBlur = () => run(null);
    // The capture phase runs before the terminal sees the key.
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  return marked;
}

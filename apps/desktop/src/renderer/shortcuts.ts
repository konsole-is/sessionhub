import type { Move } from './keys/focus-map.ts';
import {
  matchShortcut,
  type ActionId,
  type KeyInput,
  type LetterId,
  type ShortcutMap,
} from './keys/shortcuts-map.ts';

/**
 * The actions that the app handles before focus keys. The moves, the shell tab keys and the single
 * letters are not in it, so the terminal keeps those keys.
 */
const appActions = new Set<ActionId>([
  'launcher',
  'tab1',
  'tab2',
  'tab3',
  'tab4',
  'shell',
  'closeShell',
  'phases',
  'switchPanel',
  'back',
  'prevSession',
  'nextSession',
  'editor',
  'external',
  'rename',
  'stop',
  'archive',
  'settings',
  'prompts',
  'resizePane',
]);

/**
 * The app's own shortcut that a key event is, or null. Back leaves terminal and text input alone. A key
 * that an input method is composing is never a shortcut. A text field keeps the keys with
 * Alt and no Meta, such as Alt+Up and the macOS rename key Control+Option+R.
 */
export function appShortcut(
  input: KeyInput & {
    isComposing?: boolean;
    /** True when the key goes to a text field of the app. The terminal does not count. */
    inTextField?: boolean;
    inTerminal?: boolean;
  },
  map: ShortcutMap,
): ActionId | null {
  if (input.isComposing) return null;
  if (input.inTextField && input.altKey && !input.metaKey) return null;
  const id = matchShortcut(map, input);
  if (id === 'back' && (input.inTextField || input.inTerminal)) return null;
  return id && appActions.has(id as ActionId) ? (id as ActionId) : null;
}

const moves: Partial<Record<string, Move>> = {
  moveLeft: 'left',
  moveRight: 'right',
  moveUp: 'up',
  moveDown: 'down',
};
const arrows: Partial<Record<string, Move>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/**
 * The focus key that a key event is, or null: a move (Shift and an arrow by default), a plain
 * arrow, or a single letter. A key that an input method is composing and a key in a text field
 * are none of them. In a terminal, only a move counts, so the terminal keeps the arrows and
 * the letters.
 */
export function focusKey(
  input: KeyInput & { isComposing?: boolean; inTextField?: boolean; inTerminal?: boolean },
  map: ShortcutMap,
): { move: Move; plain: boolean } | { letter: LetterId } | null {
  if (input.isComposing || input.inTextField) return null;
  const id = matchShortcut(map, input);
  const move = id && moves[id];
  if (move) return { move, plain: false };
  if (input.inTerminal) return null;
  if (id?.startsWith('letter')) return { letter: id as LetterId };
  const arrow = arrows[input.code];
  const modified = input.ctrlKey || input.altKey || input.metaKey || input.shiftKey;
  return arrow && !id && !modified ? { move: arrow, plain: true } : null;
}

/**
 * The step through the shell tabs of a row that a key event is: 1 for the next tab, -1 for
 * the previous one, or null. It counts in a terminal too. A key that an input method is
 * composing and a key in a text field are no step.
 */
export function shellTabStep(
  input: KeyInput & { isComposing?: boolean; inTextField?: boolean },
  map: ShortcutMap,
): 1 | -1 | null {
  if (input.isComposing || input.inTextField) return null;
  const id = matchShortcut(map, input);
  return id === 'nextShellTab' ? 1 : id === 'prevShellTab' ? -1 : null;
}

/**
 * The step that a key event is through the sessions that need the owner: 1 for the next one, -1
 * for the previous one, or null. The previous one has the key of `nextNeedsYou` with Shift, unless
 * another action has that key. While a switch is under way, which `switching` says, it has the key
 * also when another action does, and the key without Shift when `nextNeedsYou` itself has Shift.
 * A key that an input method is composing is no step, and neither is a key with Alt and no Meta
 * in a text field.
 */
export function needsYouStep(
  input: KeyInput & { isComposing?: boolean; inTextField?: boolean },
  map: ShortcutMap,
  switching: boolean,
): 1 | -1 | null {
  if (input.isComposing || (input.inTextField && input.altKey && !input.metaKey)) return null;
  const id = matchShortcut(map, input);
  if (id === 'nextNeedsYou') return 1;
  if (!switching && (id || !input.shiftKey)) return null;
  const reversed = { ...input, shiftKey: !input.shiftKey };
  return matchShortcut(map, reversed) === 'nextNeedsYou' ? -1 : null;
}

/** Whether a key event target is the input of a terminal. */
export function isTerminal(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.classList.contains('xterm-helper-textarea');
}

const textInputTypes = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** Whether a key event target is a field that the owner types text into, other than a terminal. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.classList.contains('xterm-helper-textarea')) return false;
  if (target instanceof HTMLInputElement) return textInputTypes.has(target.type);
  return target instanceof HTMLTextAreaElement || target.isContentEditable === true;
}

/** Whether `target` is in an open menu or other popup, or is the button that opened it. */
export function isInOpenPopup(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const popup = '[data-section="dialogs"]';
  const opened = target.closest('[aria-expanded="true"]')?.getAttribute('aria-controls');
  return !!(target.closest(popup) ?? (opened && document.getElementById(opened)?.closest(popup)));
}

/** The next session in the list, wrapping at the ends. */
export function stepSession(order: string[], current: string | null, step: 1 | -1): string | null {
  if (order.length === 0) return null;
  const index = current ? order.indexOf(current) : -1;
  if (index === -1) return order[step === 1 ? 0 : order.length - 1]!;
  return order[(index + step + order.length) % order.length]!;
}

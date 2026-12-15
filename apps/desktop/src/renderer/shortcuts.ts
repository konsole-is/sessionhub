import {
  matchShortcut,
  type ActionId,
  type KeyInput,
  type ShortcutMap,
} from './keys/shortcuts-map.ts';

/**
 * The actions that the app runs from any focus. The moves, the shell tab keys and the single
 * letters are not in it, so the terminal keeps those keys.
 */
const appActions = new Set<ActionId>([
  'launcher',
  'tab1',
  'tab2',
  'tab3',
  'shell',
  'closeShell',
  'prevSession',
  'nextSession',
  'editor',
  'external',
  'rename',
  'archive',
  'settings',
]);

/**
 * The app's own shortcut that a key event is, or null. These win over the terminal. A key
 * that an input method is composing is never a shortcut. A text field keeps the shortcuts
 * whose only modifier is Alt, such as Alt+Up, because Option types characters on macOS.
 */
export function appShortcut(
  input: KeyInput & {
    isComposing?: boolean;
    /** True when the key goes to a text field of the app. The terminal does not count. */
    inTextField?: boolean;
  },
  map: ShortcutMap,
): ActionId | null {
  if (input.isComposing) return null;
  if (input.inTextField && input.altKey && !input.ctrlKey && !input.metaKey) return null;
  const id = matchShortcut(map, input);
  return id && appActions.has(id as ActionId) ? (id as ActionId) : null;
}

const textInputTypes = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** Whether a key event target is a field that the owner types text into, other than a terminal. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.classList.contains('xterm-helper-textarea')) return false;
  if (target instanceof HTMLInputElement) return textInputTypes.has(target.type);
  return target instanceof HTMLTextAreaElement || target.isContentEditable === true;
}

/** The next session in the list, wrapping at the ends. */
export function stepSession(order: string[], current: string | null, step: 1 | -1): string | null {
  if (order.length === 0) return null;
  const index = current ? order.indexOf(current) : -1;
  if (index === -1) return order[step === 1 ? 0 : order.length - 1]!;
  return order[(index + step + order.length) % order.length]!;
}

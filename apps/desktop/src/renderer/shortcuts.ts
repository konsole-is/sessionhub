import type { Tab } from './features/session/SessionView.tsx';
import type { Platform } from './platform.ts';

export type AppAction =
  | { kind: 'launcher' }
  | { kind: 'tab'; tab: Tab }
  | { kind: 'shell' }
  | { kind: 'session'; step: 1 | -1 };

interface KeyInput {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  /** True when the key goes to a text field of the app. The terminal does not count. */
  inTextField?: boolean;
}

const tabByDigit: Record<string, Tab> = {
  Digit1: 'terminal',
  Digit2: 'overview',
  Digit3: 'changes',
};

/**
 * The app's own shortcuts, which win over the terminal. On Linux, Ctrl+Space opens the launcher
 * and Ctrl+1 to Ctrl+3 switch tabs. On macOS, Command+K and Command+1 to Command+3 do that,
 * because macOS keeps Ctrl+Space for the input source. Ctrl+` opens a shell, and Alt+Up and
 * Alt+Down (Option on macOS) move between sessions, on both. A text field keeps
 * Alt+Up and Alt+Down.
 */
export function appShortcut(input: KeyInput, platform: Platform = 'other'): AppAction | null {
  if (input.isComposing) return null;
  const mac = platform === 'mac';
  const only = (ctrl: boolean, meta: boolean, alt: boolean) =>
    input.ctrlKey === ctrl && input.metaKey === meta && input.altKey === alt && !input.shiftKey;
  if (only(!mac, mac, false)) {
    if (input.code === (mac ? 'KeyK' : 'Space')) return { kind: 'launcher' };
    const tab = tabByDigit[input.code];
    if (tab) return { kind: 'tab', tab };
  }
  if (only(true, false, false) && input.code === 'Backquote') return { kind: 'shell' };
  if (only(false, false, true) && !input.inTextField) {
    if (input.key === 'ArrowUp') return { kind: 'session', step: -1 };
    if (input.key === 'ArrowDown') return { kind: 'session', step: 1 };
  }
  return null;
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

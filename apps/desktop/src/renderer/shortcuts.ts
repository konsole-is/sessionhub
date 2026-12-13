import type { Tab } from './features/session/SessionView.tsx';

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
}

const tabByDigit: Record<string, Tab> = {
  Digit1: 'terminal',
  Digit2: 'overview',
  Digit3: 'changes',
};

/**
 * The app's own shortcuts, which win over the terminal: Ctrl+Space opens the launcher,
 * Ctrl+1 to Ctrl+3 switch tabs, Ctrl+` opens a shell, Alt+Up and Alt+Down move between sessions.
 */
export function appShortcut(input: KeyInput): AppAction | null {
  if (input.metaKey) return null;
  if (input.ctrlKey && !input.altKey && !input.shiftKey) {
    if (input.code === 'Space') return { kind: 'launcher' };
    if (input.code === 'Backquote') return { kind: 'shell' };
    const tab = tabByDigit[input.code];
    if (tab) return { kind: 'tab', tab };
  }
  if (input.altKey && !input.ctrlKey && !input.shiftKey) {
    if (input.key === 'ArrowUp') return { kind: 'session', step: -1 };
    if (input.key === 'ArrowDown') return { kind: 'session', step: 1 };
  }
  return null;
}

/** The next session in the list, wrapping at the ends. */
export function stepSession(order: string[], current: string | null, step: 1 | -1): string | null {
  if (order.length === 0) return null;
  const index = current ? order.indexOf(current) : -1;
  if (index === -1) return order[step === 1 ? 0 : order.length - 1]!;
  return order[(index + step + order.length) % order.length]!;
}

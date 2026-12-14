import type { Platform } from '../../platform.ts';

export interface KeyInput {
  key: string;
  /** The physical key, such as "KeyC". */
  code?: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export type KeyAction =
  /** Write these bytes to the terminal. */
  | { kind: 'send'; data: string }
  /** Copy the selection, if there is one. */
  | { kind: 'copy' }
  /** Paste the clipboard. */
  | { kind: 'paste' }
  /** Let the terminal handle the key as usual. */
  | { kind: 'default' };

/** What agents such as Claude Code read as a new line that does not submit. */
export const SOFT_NEWLINE = '\x1b\r';

/** The byte that Ctrl+V sends, for agents that read an image from the clipboard themselves. */
export const RAW_CTRL_V = '\x16';

/** The key in lower case. On a layout without Latin letters, the Latin letter at the key's position. */
function latinKey(input: KeyInput): string {
  const key = input.key.toLowerCase();
  if (key.length !== 1 || /[a-z]/.test(key)) return key;
  const position = /^Key([A-Z])$/.exec(input.code ?? '');
  return position ? position[1]!.toLowerCase() : key;
}

/**
 * Decides what a key press does in a terminal pane. Shift+Enter adds a new line.
 * On Linux, Ctrl+C copies when text is selected and interrupts otherwise, Ctrl+V pastes,
 * and Ctrl+Shift+C and Ctrl+Shift+V always copy and paste. This also holds on a layout
 * without Latin letters when the input gives the physical key in code. On macOS, every
 * Ctrl key goes to the terminal, and Command+C and Command+V copy and paste through the
 * app's Edit menu.
 */
export function terminalKeyAction(
  input: KeyInput,
  hasSelection: boolean,
  platform: Platform = 'other',
): KeyAction {
  const key = latinKey(input);
  if (input.altKey || input.metaKey) return { kind: 'default' };
  if (key === 'enter' && input.shiftKey && !input.ctrlKey)
    return { kind: 'send', data: SOFT_NEWLINE };
  if (!input.ctrlKey || platform === 'mac') return { kind: 'default' };
  if (key === 'c') return input.shiftKey || hasSelection ? { kind: 'copy' } : { kind: 'default' };
  if (key === 'v') return { kind: 'paste' };
  return { kind: 'default' };
}

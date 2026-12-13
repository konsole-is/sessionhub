export interface KeyInput {
  key: string;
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

/**
 * Decides what a key press does in a terminal pane:
 * Shift+Enter adds a new line, Ctrl+C copies when text is selected and interrupts otherwise,
 * Ctrl+V pastes, and Ctrl+Shift+C and Ctrl+Shift+V always copy and paste.
 */
export function terminalKeyAction(input: KeyInput, hasSelection: boolean): KeyAction {
  const key = input.key.toLowerCase();
  if (input.altKey || input.metaKey) return { kind: 'default' };
  if (key === 'enter' && input.shiftKey && !input.ctrlKey)
    return { kind: 'send', data: SOFT_NEWLINE };
  if (!input.ctrlKey) return { kind: 'default' };
  if (key === 'c') return input.shiftKey || hasSelection ? { kind: 'copy' } : { kind: 'default' };
  if (key === 'v') return { kind: 'paste' };
  return { kind: 'default' };
}

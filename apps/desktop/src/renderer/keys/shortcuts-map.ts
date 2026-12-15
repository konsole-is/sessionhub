import type { Platform } from '../platform.ts';

/** An action that a shortcut with modifiers runs. The names are the keys of `config.shortcuts`. */
export type ActionId =
  | 'launcher'
  | 'tab1'
  | 'tab2'
  | 'tab3'
  | 'shell'
  | 'closeShell'
  | 'prevSession'
  | 'nextSession'
  | 'editor'
  | 'external'
  | 'rename'
  | 'archive'
  | 'settings'
  | 'moveLeft'
  | 'moveRight'
  | 'moveUp'
  | 'moveDown'
  | 'nextShellTab'
  | 'prevShellTab';

/** An action that a single key runs, outside the terminal and outside a text field. */
export type LetterId =
  'letterTerminal' | 'letterRename' | 'letterArchive' | 'letterEditor' | 'letterExternal';

export type ShortcutId = ActionId | LetterId;

/**
 * A key with its modifiers. `mod` is the platform modifier, and `ctrl` is the Control key on
 * every platform. `code` is a `KeyboardEvent.code`, so it names the physical key.
 */
export interface ParsedKey {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  code: string;
}

/** The parts of a key event that a shortcut reads. */
export interface KeyInput {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** The shortcuts that are on, each with the text form that it came from. */
export type ShortcutMap = ReadonlyMap<ShortcutId, { text: string; key: ParsedKey }>;

/** The default key of each action. The launcher is `Mod+K` on macOS, which keeps Ctrl+Space. */
export function defaultShortcuts(platform: Platform): Record<ShortcutId, string> {
  return {
    launcher: platform === 'mac' ? 'Mod+K' : 'Ctrl+Space',
    tab1: 'Mod+1',
    tab2: 'Mod+2',
    tab3: 'Mod+3',
    // Ctrl also on macOS, which keeps Command+` for its windows.
    shell: 'Ctrl+`',
    closeShell: 'Mod+Shift+W',
    prevSession: 'Alt+ArrowUp',
    nextSession: 'Alt+ArrowDown',
    editor: 'Mod+Shift+E',
    external: 'Mod+Shift+X',
    rename: 'Alt+R',
    archive: 'Alt+A',
    settings: 'Mod+,',
    moveLeft: 'Shift+ArrowLeft',
    moveRight: 'Shift+ArrowRight',
    moveUp: 'Shift+ArrowUp',
    moveDown: 'Shift+ArrowDown',
    nextShellTab: 'Mod+PageDown',
    prevShellTab: 'Mod+PageUp',
    letterTerminal: 'T',
    letterRename: 'R',
    letterArchive: 'A',
    letterEditor: 'E',
    letterExternal: 'X',
  };
}

/** The defaults on Linux and Windows. */
export const DEFAULT_SHORTCUTS: Record<ShortcutId, string> = defaultShortcuts('other');

const symbolCodes: Record<string, string> = {
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '-': 'Minus',
  '=': 'Equal',
  '`': 'Backquote',
};

const namedKeys = new Set([
  'Space',
  'Enter',
  'Escape',
  'Tab',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
]);

const keyNames: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  Escape: 'Esc',
};

function codeOf(token: string): string | null {
  if (/^[a-z]$/i.test(token)) return `Key${token.toUpperCase()}`;
  if (/^[0-9]$/.test(token)) return `Digit${token}`;
  if (Object.hasOwn(symbolCodes, token)) return symbolCodes[token]!;
  return namedKeys.has(token) ? token : null;
}

/**
 * Reads a key in its text form: modifiers, then one key, joined by `+`, such as `Mod+Shift+E`.
 * The modifiers are `Mod`, `Ctrl`, `Alt` and `Shift`. The key is a letter, a digit, a symbol
 * such as `,` or `` ` ``, or a key name such as `Space`, `ArrowUp` or `PageDown`. Returns null
 * for text that is not exactly that.
 */
export function parseKey(text: string): ParsedKey | null {
  const parts = text.split('+');
  const code = codeOf(parts.pop()!);
  if (!code) return null;
  const parsed: ParsedKey = { mod: false, ctrl: false, alt: false, shift: false, code };
  for (const part of parts) {
    const modifier = part.toLowerCase();
    if (modifier !== 'mod' && modifier !== 'ctrl' && modifier !== 'alt' && modifier !== 'shift')
      return null;
    if (parsed[modifier]) return null;
    parsed[modifier] = true;
  }
  return parsed;
}

function isShortcutId(name: string): name is ShortcutId {
  return Object.hasOwn(DEFAULT_SHORTCUTS, name);
}

/**
 * The shortcuts of the app: the defaults of the platform, changed by the `config.shortcuts`
 * entry given as overrides. An override of null turns that shortcut off. An unknown action
 * name and a key that `parseKey` cannot read are ignored, so that action keeps its default.
 */
export function buildShortcutMap(
  overrides: Record<string, string | null>,
  platform: Platform,
): ShortcutMap {
  const texts: Record<ShortcutId, string | null> = defaultShortcuts(platform);
  for (const [name, text] of Object.entries(overrides)) {
    if (isShortcutId(name) && (text === null || parseKey(text))) texts[name] = text;
  }
  const map = new Map<ShortcutId, { text: string; key: ParsedKey }>();
  for (const [id, text] of Object.entries(texts) as Array<[ShortcutId, string | null]>) {
    const key = text === null ? null : parseKey(text);
    if (text !== null && key) map.set(id, { text, key: platformKey(key, platform) });
  }
  return map;
}

/** Turns `mod` into Ctrl or Command, so a key is matched by the modifiers that are pressed. */
function platformKey(key: ParsedKey, platform: Platform): ParsedKey {
  if (!key.mod || platform === 'mac') return key;
  return { ...key, mod: false, ctrl: true };
}

/**
 * The action whose key the event is, or null. The modifiers must match exactly, and the key
 * matches by its physical position, so a shortcut works on every keyboard layout.
 */
export function matchShortcut(map: ShortcutMap, input: KeyInput): ShortcutId | null {
  for (const [id, { key }] of map) {
    if (
      input.code === key.code &&
      input.ctrlKey === key.ctrl &&
      input.metaKey === key.mod &&
      input.altKey === key.alt &&
      input.shiftKey === key.shift
    )
      return id;
  }
  return null;
}

/**
 * The names of the keys of a shortcut, one per key, in the order that the platform shows
 * them: `["Ctrl", "Shift", "E"]`, or `["⌘", "⇧", "E"]` on macOS. Empty for a key that
 * `parseKey` cannot read.
 */
export function keyParts(text: string, platform: Platform): string[] {
  const key = parseKey(text);
  if (!key) return [];
  const mac = platform === 'mac';
  const ctrl = key.ctrl || (key.mod && !mac);
  const command = key.mod && mac;
  const parts = mac
    ? [ctrl && '⌃', key.alt && '⌥', key.shift && '⇧', command && '⌘']
    : [ctrl && 'Ctrl', key.alt && 'Alt', key.shift && 'Shift'];
  const symbol = Object.keys(symbolCodes).find((token) => symbolCodes[token] === key.code);
  const name = symbol ?? keyNames[key.code] ?? key.code.replace(/^Key/, '').replace(/^Digit/, '');
  return [...parts.filter((part): part is string => !!part), name];
}

/** The label of a shortcut as the app shows it, such as `Ctrl Shift E` or `⌘ ⇧ E`. */
export function keyLabel(text: string, platform: Platform): string {
  return keyParts(text, platform).join(' ');
}

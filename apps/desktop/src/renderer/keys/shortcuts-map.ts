import type { Platform } from '../platform.ts';

/** An action that a shortcut with modifiers runs. The names are the keys of `config.shortcuts`. */
export type ActionId =
  | 'launcher'
  | 'tab1'
  | 'tab2'
  | 'tab3'
  | 'tab4'
  | 'shell'
  | 'closeShell'
  | 'phases'
  | 'switchPanel'
  | 'back'
  | 'prevSession'
  | 'nextSession'
  | 'nextNeedsYou'
  | 'editor'
  | 'external'
  | 'rename'
  | 'stop'
  | 'archive'
  | 'settings'
  | 'moveLeft'
  | 'moveRight'
  | 'moveUp'
  | 'moveDown'
  | 'nextShellTab'
  | 'prevShellTab'
  | 'pushToTalk'
  | 'prompts'
  | 'resizePane'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset';

/** An action that a single key runs, outside the terminal and outside a text field. */
export type LetterId =
  | 'letterTerminal'
  | 'letterRename'
  | 'letterStop'
  | 'letterArchive'
  | 'letterEditor'
  | 'letterExternal';

export type ShortcutId = ActionId | LetterId;

/**
 * A key with its modifiers. `mod` is the platform modifier, and `ctrl` is the Control key on
 * every platform. `code` is a `KeyboardEvent.code`, so it names the physical key, or one of
 * `characterCodes`, which names the character that the key types.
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

/**
 * Single keys are off by default (null). The launcher is `Mod+K` on macOS, which keeps Ctrl+Space.
 */
export function defaultShortcuts(platform: Platform): Record<ShortcutId, string | null> {
  return {
    launcher: platform === 'mac' ? 'Mod+K' : 'Ctrl+Space',
    tab1: 'Mod+1',
    tab2: 'Mod+2',
    tab3: 'Mod+3',
    tab4: 'Mod+4',
    // Ctrl also on macOS, which keeps Command+` for its windows.
    shell: 'Ctrl+`',
    closeShell: 'Mod+Shift+W',
    phases: 'Mod+Shift+P',
    switchPanel: 'Ctrl+P',
    back: 'Shift+Backspace',
    prevSession: 'Alt+ArrowUp',
    nextSession: 'Alt+ArrowDown',
    // Ctrl+J adds a new line in the prompt of Claude Code.
    nextNeedsYou: 'Ctrl+Alt+J',
    editor: 'Mod+Shift+E',
    external: 'Mod+Shift+X',
    // Option and a letter types a character on macOS, and Control+Option types none.
    rename: platform === 'mac' ? 'Ctrl+Alt+R' : 'Alt+R',
    stop: platform === 'mac' ? 'Ctrl+Alt+S' : 'Alt+S',
    archive: platform === 'mac' ? 'Ctrl+Alt+A' : 'Alt+A',
    settings: 'Mod+,',
    moveLeft: 'Shift+ArrowLeft',
    moveRight: 'Shift+ArrowRight',
    moveUp: 'Shift+ArrowUp',
    moveDown: 'Shift+ArrowDown',
    nextShellTab: 'Mod+PageDown',
    prevShellTab: 'Mod+PageUp',
    // Held while the owner speaks. GNOME takes Alt+Space for its window menu.
    pushToTalk: platform === 'mac' ? 'Ctrl+Alt+V' : 'Alt+V',
    prompts: platform === 'mac' ? 'Ctrl+Alt+P' : 'Alt+P',
    resizePane: 'Mod+Shift+R',
    zoomIn: 'Mod+Plus',
    zoomOut: 'Mod+Minus',
    zoomReset: 'Mod+0',
    letterTerminal: null,
    letterRename: null,
    letterStop: null,
    letterArchive: null,
    letterEditor: null,
    letterExternal: null,
  };
}

/** The defaults on Linux and Windows. */
export const DEFAULT_SHORTCUTS = defaultShortcuts('other');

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

// Plus and minus sit on other keys on most layouts outside the US. The code of the key that types
// them there would name the wrong action, such as Equal, which types a minus in Iceland.
const characterCodes: Record<string, string> = { Plus: 'char:+', Minus: 'char:-' };

const namedKeys = [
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
];
const namedCodes = new Map([
  ...namedKeys.map((name): [string, string] => [name.toLowerCase(), name]),
  ...Object.entries(characterCodes).map(([name, code]): [string, string] => [
    name.toLowerCase(),
    code,
  ]),
]);

const keyNames: Record<string, string> = {
  'char:+': '+',
  'char:-': '-',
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
  return namedCodes.get(token.toLowerCase()) ?? null;
}

/**
 * Reads a key in its text form: modifiers, then one key, joined by `+`, such as `Mod+Shift+E`.
 * The modifiers are `Mod`, `Ctrl`, `Alt` and `Shift`. The key is a letter, a digit, a symbol
 * such as `,` or `` ` ``, or a key name such as `Space`, `ArrowUp` or `PageDown`. A key goes by
 * its position on a US keyboard, except `Plus` and `Minus`, which go by the character. Case does
 * not matter. Returns null for text that is not exactly that.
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

const moves = new Set<ShortcutId>(['moveLeft', 'moveRight', 'moveUp', 'moveDown']);

/** Why a key cannot be the key of an action. */
export type KeyRefusal =
  'unreadable' | 'escape' | 'reserved' | 'sessionSwitcher' | 'moveModifier' | 'modifier';

const reservedCodes = new Set(['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

const zoomIds: ShortcutId[] = ['zoomIn', 'zoomOut', 'zoomReset'];

// These actions have a key listener of their own, which competes with the one of the switcher.
const besideSwitcher = new Set<ShortcutId>(['switchPanel', 'nextNeedsYou', ...zoomIds]);

// The terminal keeps Escape and Shift+Backspace. Outside the terminal, Enter, Tab
// and the plain arrows act on the focused item, so no single key can take them.
function keyRefusal(id: ShortcutId, key: ParsedKey): KeyRefusal | null {
  if (key.code === 'Escape') return 'escape';
  // An action that is held, such as push to talk, finds the release of its key by the code.
  if (Object.values(characterCodes).includes(key.code) && !zoomIds.includes(id))
    return 'unreadable';
  if (besideSwitcher.has(id) && key.code === 'Tab' && key.ctrl && !key.mod && !key.alt)
    return 'sessionSwitcher';
  if (id === 'back' && key.shift && key.code === 'Backspace') return null;
  if (id.startsWith('letter')) {
    const plain = !key.mod && !key.ctrl && !key.alt && !key.shift;
    return plain && reservedCodes.has(key.code) ? 'reserved' : null;
  }
  if (moves.has(id)) return key.ctrl || key.mod || key.alt || key.shift ? null : 'moveModifier';
  return key.ctrl || key.mod || key.alt ? null : 'modifier';
}

// These defaults came later than the others, so an owner can already have the key on another action.
const yieldingDefaults: ShortcutId[] = ['switchPanel', 'nextNeedsYou', ...zoomIds];

/**
 * The shortcuts of the app: the defaults of the platform, changed by the `config.shortcuts` entry
 * given as overrides. An override of null turns that shortcut off. The map ignores an unknown
 * action name, a value that is neither a string nor null, a key that `parseKey` cannot read, `Plus`
 * or `Minus` for an action other than the zoom, Escape, Enter, Tab or a plain arrow for a single
 * key, a key without any modifier for a move, and a key without Ctrl, Mod or Alt for an action
 * other than a single key or a move. Back also accepts Shift+Backspace. A rejected override leaves
 * the default in place. The keys of the panel, of the sessions that need the owner and of the zoom
 * are off when their default is the key of another action.
 */
export function buildShortcutMap(
  overrides: Record<string, unknown>,
  platform: Platform,
): ShortcutMap {
  const texts = defaultShortcuts(platform);
  for (const [name, text] of Object.entries(overrides)) {
    if (!isShortcutId(name)) continue;
    if (text === null) texts[name] = null;
    else if (typeof text === 'string') {
      const key = parseKey(text);
      if (key && !keyRefusal(name, platformKey(key, platform))) texts[name] = text;
    }
  }
  const map = new Map<ShortcutId, { text: string; key: ParsedKey }>();
  for (const [id, text] of Object.entries(texts) as Array<[ShortcutId, string | null]>) {
    const key = text === null ? null : parseKey(text);
    if (text !== null && key) map.set(id, { text, key: platformKey(key, platform) });
  }
  for (const name of yieldingDefaults) {
    const own = map.get(name);
    if (!own || Object.hasOwn(overrides, name)) continue;
    for (const [id, { key }] of map)
      if (id !== name && sameParsedKey(key, own.key)) map.delete(name);
  }
  return map;
}

/**
 * Whether the action called id can take the key given in its text form, with the shortcuts that the
 * overrides give for the other actions. Null when it can. A refusal names a key that
 * buildShortcutMap would ignore: `unreadable` for text that parseKey cannot read and for `Plus` or
 * `Minus` outside the zoom, `escape`, `reserved` for Enter, Tab or a plain arrow as a single key,
 * `moveModifier` for a move without any modifier, and `modifier` for an action other than a single
 * key or a move without Ctrl, Mod or Alt. `taken` names the action that already has the key,
 * matched as matchShortcut matches, so `Mod` is Ctrl outside macOS.
 */
export function checkShortcut(
  overrides: Record<string, unknown>,
  id: ShortcutId,
  text: string,
  platform: Platform,
): { refused: KeyRefusal } | { taken: ShortcutId } | null {
  const parsed = parseKey(text);
  if (!parsed) return { refused: 'unreadable' };
  const refusal = keyRefusal(id, platformKey(parsed, platform));
  if (refusal) return { refused: refusal };
  const key = platformKey(parsed, platform);
  for (const [other, entry] of buildShortcutMap(overrides, platform))
    if (other !== id && sameParsedKey(entry.key, key)) return { taken: other };
  return null;
}

function sameParsedKey(a: ParsedKey, b: ParsedKey): boolean {
  return (
    a.code === b.code &&
    a.ctrl === b.ctrl &&
    a.mod === b.mod &&
    a.alt === b.alt &&
    a.shift === b.shift
  );
}

/**
 * The text form of a pressed key, as `config.shortcuts` holds it, such as `Mod+Shift+N`. The
 * platform modifier becomes `Mod`, and the key is named by its physical position, so the text
 * is the same on every keyboard layout. Null for a modifier pressed alone, for a key that
 * parseKey cannot read, and for the Super key outside macOS, which no shortcut can use.
 */
export function keyFromEvent(input: KeyInput, platform: Platform): string | null {
  const mac = platform === 'mac';
  if (!mac && input.metaKey) return null;
  const token = tokenOf(input.code);
  if (!token) return null;
  const parts = [
    (mac ? input.metaKey : input.ctrlKey) && 'Mod',
    mac && input.ctrlKey && 'Ctrl',
    input.altKey && 'Alt',
    input.shiftKey && 'Shift',
    token,
  ];
  return parts.filter((part): part is string => !!part).join('+');
}

// The token that codeOf reads back as the code.
function tokenOf(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1]!;
  const symbol = Object.keys(symbolCodes).find((token) => symbolCodes[token] === code);
  if (symbol) return symbol;
  return namedCodes.get(code.toLowerCase()) === code ? code : null;
}

/** Turns `mod` into Ctrl or Command, so a key is matched by the modifiers that are pressed. */
function platformKey(key: ParsedKey, platform: Platform): ParsedKey {
  if (!key.mod || platform === 'mac') return key;
  return { ...key, mod: false, ctrl: true };
}

/**
 * The action whose key the event is, or null. The modifiers must match exactly, and the key
 * matches by its physical position, so a shortcut works on every keyboard layout. `Plus` and
 * `Minus` match by the character, with or without Shift for a plus, when no other action has the
 * physical key.
 */
export function matchShortcut(map: ShortcutMap, input: KeyInput): ShortcutId | null {
  for (const [id, { key }] of map) if (sameKey(key, input)) return id;
  for (const [id, { key }] of map) if (sameCharacter(key, input)) return id;
  return null;
}

/** Whether a key event is the key given in its text form, matched like `matchShortcut`. */
export function matchesKey(text: string, input: KeyInput, platform: Platform): boolean {
  const key = parseKey(text);
  if (!key) return false;
  const pressed = platformKey(key, platform);
  return sameKey(pressed, input) || sameCharacter(pressed, input);
}

// The key comes from platformKey, so its mod is the Command key.
function sameKey(key: ParsedKey, input: KeyInput): boolean {
  return (
    input.code === key.code &&
    input.ctrlKey === key.ctrl &&
    input.metaKey === key.mod &&
    input.altKey === key.alt &&
    input.shiftKey === key.shift
  );
}

// Like sameKey, for a key that `characterCodes` names.
function sameCharacter(key: ParsedKey, input: KeyInput): boolean {
  if (input.ctrlKey !== key.ctrl || input.metaKey !== key.mod || input.altKey !== key.alt)
    return false;
  if (key.shift && !input.shiftKey) return false;
  if (key.code === characterCodes.Minus) return input.key === '-';
  if (key.code !== characterCodes.Plus) return false;
  // The key that types = on a US keyboard has the plus sign on it. macOS reports = for it also with
  // Shift while Command is down. Elsewhere, Shift and = can be another key, such as 0 in Germany.
  return input.key === '+' || (input.key === '=' && (!input.shiftKey || input.code === 'Equal'));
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

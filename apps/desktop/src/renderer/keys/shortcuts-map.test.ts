import { describe, expect, it } from 'vitest';
import {
  buildShortcutMap,
  defaultShortcuts,
  keyLabel,
  keyParts,
  matchShortcut,
  matchesKey,
  parseKey,
  type KeyInput,
} from './shortcuts-map.ts';

const key = (patch: Partial<KeyInput>): KeyInput => ({
  key: '',
  code: '',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...patch,
});

describe('defaultShortcuts', () => {
  it('gives every action its documented key on Linux', () => {
    expect(defaultShortcuts('other')).toEqual({
      launcher: 'Ctrl+Space',
      tab1: 'Mod+1',
      tab2: 'Mod+2',
      tab3: 'Mod+3',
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
    });
  });

  it('differs on macOS only for the launcher, rename and archive', () => {
    expect(defaultShortcuts('mac')).toEqual({
      ...defaultShortcuts('other'),
      launcher: 'Mod+K',
      rename: 'Ctrl+Alt+R',
      archive: 'Ctrl+Alt+A',
    });
  });
});

describe('parseKey', () => {
  it('reads modifiers and a key, by physical key', () => {
    expect(parseKey('Mod+Shift+E')).toEqual({
      mod: true,
      ctrl: false,
      alt: false,
      shift: true,
      code: 'KeyE',
    });
    expect(parseKey('Ctrl+`')?.code).toBe('Backquote');
    expect(parseKey('Mod+,')?.code).toBe('Comma');
    expect(parseKey('Mod+1')?.code).toBe('Digit1');
    expect(parseKey('Alt+ArrowUp')?.code).toBe('ArrowUp');
    expect(parseKey('Mod+PageDown')?.code).toBe('PageDown');
    expect(parseKey('r')).toEqual({
      mod: false,
      ctrl: false,
      alt: false,
      shift: false,
      code: 'KeyR',
    });
  });

  it('reads key names and modifiers without regard to case', () => {
    expect(parseKey('ctrl+space')).toEqual(parseKey('Ctrl+Space'));
    expect(parseKey('mod+pagedown')).toEqual(parseKey('Mod+PageDown'));
    expect(parseKey('ALT+ARROWUP')).toEqual(parseKey('Alt+ArrowUp'));
    expect(parseKey('mod+pagedown')?.code).toBe('PageDown');
  });

  it('refuses text that is not one key after its modifiers', () => {
    for (const text of [
      '',
      'Alt+',
      '+R',
      'Alt+R+E',
      'Hyper+R',
      'Alt+Ctrl',
      'Alt+Banana',
      'Alt+Alt+R',
    ])
      expect(parseKey(text), text).toBeNull();
  });
});

describe('buildShortcutMap and matchShortcut', () => {
  const linux = buildShortcutMap({}, 'other');
  const mac = buildShortcutMap({}, 'mac');

  it('matches each default shortcut', () => {
    expect(matchShortcut(linux, key({ code: 'KeyE', ctrlKey: true, shiftKey: true }))).toBe(
      'editor',
    );
    expect(matchShortcut(linux, key({ code: 'KeyX', ctrlKey: true, shiftKey: true }))).toBe(
      'external',
    );
    expect(matchShortcut(linux, key({ code: 'KeyR', altKey: true }))).toBe('rename');
    expect(matchShortcut(linux, key({ code: 'KeyA', altKey: true }))).toBe('archive');
    expect(matchShortcut(linux, key({ code: 'KeyW', ctrlKey: true, shiftKey: true }))).toBe(
      'closeShell',
    );
    expect(matchShortcut(linux, key({ code: 'Comma', ctrlKey: true }))).toBe('settings');
    expect(matchShortcut(linux, key({ code: 'KeyT' }))).toBe('letterTerminal');
  });

  it('needs the exact modifiers, so Ctrl+Shift+E is not Ctrl+E and Ctrl+Alt+R is not Alt+R', () => {
    expect(matchShortcut(linux, key({ code: 'KeyE', ctrlKey: true }))).toBeNull();
    expect(matchShortcut(linux, key({ code: 'KeyR', altKey: true, ctrlKey: true }))).toBeNull();
    expect(matchShortcut(linux, key({ code: 'KeyT', shiftKey: true }))).toBeNull();
  });

  it('reads Mod as Ctrl on Linux and as Command on macOS', () => {
    const editor = { code: 'KeyE', shiftKey: true };
    expect(matchShortcut(linux, key({ ...editor, ctrlKey: true }))).toBe('editor');
    expect(matchShortcut(linux, key({ ...editor, metaKey: true }))).toBeNull();
    expect(matchShortcut(mac, key({ ...editor, metaKey: true }))).toBe('editor');
    expect(matchShortcut(mac, key({ ...editor, ctrlKey: true }))).toBeNull();
  });

  it('leaves Option and a letter alone on macOS, where Option types a character', () => {
    expect(matchShortcut(mac, key({ code: 'KeyA', key: 'å', altKey: true }))).toBeNull();
    expect(matchShortcut(mac, key({ code: 'KeyA', altKey: true, ctrlKey: true }))).toBe('archive');
    expect(matchShortcut(mac, key({ code: 'KeyR', altKey: true, ctrlKey: true }))).toBe('rename');
  });

  it('reads Ctrl as the Control key also on macOS', () => {
    expect(matchShortcut(mac, key({ code: 'Backquote', ctrlKey: true }))).toBe('shell');
  });

  it('matches by physical key, so a Cyrillic layout still renames', () => {
    expect(matchShortcut(linux, key({ code: 'KeyR', key: 'к', altKey: true }))).toBe('rename');
    expect(matchShortcut(mac, key({ code: 'KeyR', key: '®', altKey: true, ctrlKey: true }))).toBe(
      'rename',
    );
  });

  it('moves an action to the key that the configuration gives', () => {
    const map = buildShortcutMap({ rename: 'Alt+N' }, 'other');
    expect(matchShortcut(map, key({ code: 'KeyN', altKey: true }))).toBe('rename');
    expect(matchShortcut(map, key({ code: 'KeyR', altKey: true }))).toBeNull();
  });

  it('turns off an action that the configuration sets to null', () => {
    const map = buildShortcutMap({ archive: null }, 'other');
    expect(matchShortcut(map, key({ code: 'KeyA', altKey: true }))).toBeNull();
    expect(map.has('archive')).toBe(false);
  });

  it('ignores an unknown action name and a key that does not parse, and keeps the default', () => {
    const map = buildShortcutMap({ noSuchAction: 'Alt+Q', rename: 'Alt+Banana' }, 'other');
    expect(matchShortcut(map, key({ code: 'KeyQ', altKey: true }))).toBeNull();
    expect(matchShortcut(map, key({ code: 'KeyR', altKey: true }))).toBe('rename');
  });

  it('ignores a value that is neither a key string nor null', () => {
    const map = buildShortcutMap({ archive: false, rename: 7, editor: { key: 'E' } }, 'other');
    expect(matchShortcut(map, key({ code: 'KeyA', altKey: true }))).toBe('archive');
    expect(matchShortcut(map, key({ code: 'KeyR', altKey: true }))).toBe('rename');
    expect(matchShortcut(map, key({ code: 'KeyE', ctrlKey: true, shiftKey: true }))).toBe('editor');
  });

  it('refuses for an action a key without Ctrl, Mod or Alt, which the terminal would lose', () => {
    const map = buildShortcutMap({ rename: 'R', archive: 'Shift+A', editor: 'F2' }, 'other');
    expect(map.get('rename')?.text).toBe('Alt+R');
    expect(map.get('archive')?.text).toBe('Alt+A');
    expect(map.get('editor')?.text).toBe('Mod+Shift+E');
    expect(matchShortcut(map, key({ code: 'KeyR' }))).not.toBe('rename');
  });

  it('keeps a plain letter for a single key', () => {
    const map = buildShortcutMap({ letterRename: 'N' }, 'other');
    expect(map.get('letterRename')?.text).toBe('N');
  });

  it('refuses for a move a key without any modifier, so a move never takes a plain key from the terminal', () => {
    const map = buildShortcutMap({ moveLeft: 'H', moveRight: 'ArrowRight' }, 'other');
    expect(map.get('moveLeft')?.text).toBe('Shift+ArrowLeft');
    expect(map.get('moveRight')?.text).toBe('Shift+ArrowRight');
  });

  it('accepts for a move a key with Shift alone, or with another modifier', () => {
    const map = buildShortcutMap({ moveLeft: 'Shift+H', moveRight: 'Alt+L' }, 'other');
    expect(map.get('moveLeft')?.text).toBe('Shift+H');
    expect(map.get('moveRight')?.text).toBe('Alt+L');
  });

  it('refuses Escape for every action and single key, because the terminal needs it', () => {
    const map = buildShortcutMap(
      { settings: 'Ctrl+Escape', letterTerminal: 'Escape', moveLeft: 'Shift+Escape' },
      'other',
    );
    expect(map.get('settings')?.text).toBe('Mod+,');
    expect(map.get('letterTerminal')?.text).toBe('T');
    expect(map.get('moveLeft')?.text).toBe('Shift+ArrowLeft');
  });

  it('ignores a name that only exists on objects, such as toString', () => {
    const map = buildShortcutMap({ toString: 'Alt+Q', constructor: 'Alt+W' }, 'other');
    expect(matchShortcut(map, key({ code: 'KeyQ', altKey: true }))).toBeNull();
    expect(matchShortcut(map, key({ code: 'KeyW', altKey: true }))).toBeNull();
  });
});

describe('matchesKey', () => {
  it('matches a key event against one key in its text form, with the exact modifiers', () => {
    expect(matchesKey('R', key({ code: 'KeyR', key: 'r' }), 'other')).toBe(true);
    expect(matchesKey('R', key({ code: 'KeyR', key: 'к' }), 'other')).toBe(true);
    expect(matchesKey('R', key({ code: 'KeyR', altKey: true }), 'other')).toBe(false);
    expect(matchesKey('Mod+E', key({ code: 'KeyE', metaKey: true }), 'mac')).toBe(true);
    expect(matchesKey('Mod+E', key({ code: 'KeyE', ctrlKey: true }), 'other')).toBe(true);
  });

  it('matches nothing for a key that does not parse', () => {
    expect(matchesKey('Hyper+R', key({ code: 'KeyR' }), 'other')).toBe(false);
  });
});

describe('keyLabel and keyParts', () => {
  it('names the keys with words on Linux', () => {
    expect(keyLabel('Mod+Shift+E', 'other')).toBe('Ctrl Shift E');
    expect(keyLabel('Alt+R', 'other')).toBe('Alt R');
    expect(keyLabel('Ctrl+Space', 'other')).toBe('Ctrl Space');
    expect(keyLabel('Ctrl+`', 'other')).toBe('Ctrl `');
    expect(keyLabel('Mod+,', 'other')).toBe('Ctrl ,');
    expect(keyLabel('Alt+ArrowUp', 'other')).toBe('Alt ↑');
  });

  it('names the keys with the macOS symbols, in the order of the macOS menus', () => {
    expect(keyLabel('Mod+Shift+E', 'mac')).toBe('⇧ ⌘ E');
    expect(keyLabel('Mod+K', 'mac')).toBe('⌘ K');
    expect(keyLabel('Alt+R', 'mac')).toBe('⌥ R');
    expect(keyLabel('Ctrl+Alt+A', 'mac')).toBe('⌃ ⌥ A');
    expect(keyLabel('Ctrl+`', 'mac')).toBe('⌃ `');
  });

  it('gives each key as one part, also a key whose name has a space', () => {
    expect(keyParts('Mod+PageDown', 'other')).toEqual(['Ctrl', 'Page Down']);
  });

  it('gives no label for a key that does not parse', () => {
    expect(keyLabel('Alt+Banana', 'other')).toBe('');
    expect(keyParts('Alt+Banana', 'other')).toEqual([]);
  });
});

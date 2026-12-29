import { describe, expect, it } from 'vitest';
import {
  buildShortcutMap,
  checkShortcut,
  defaultShortcuts,
  keyFromEvent,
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
      tab4: 'Mod+4',
      shell: 'Ctrl+`',
      closeShell: 'Mod+Shift+W',
      phases: 'Mod+Shift+P',
      switchPanel: 'Ctrl+P',
      back: 'Shift+Backspace',
      prevSession: 'Alt+ArrowUp',
      nextSession: 'Alt+ArrowDown',
      nextNeedsYou: 'Ctrl+Alt+J',
      editor: 'Mod+Shift+E',
      external: 'Mod+Shift+X',
      rename: 'Alt+R',
      stop: 'Alt+S',
      archive: 'Alt+A',
      settings: 'Mod+,',
      moveLeft: 'Shift+ArrowLeft',
      moveRight: 'Shift+ArrowRight',
      moveUp: 'Shift+ArrowUp',
      moveDown: 'Shift+ArrowDown',
      nextShellTab: 'Mod+PageDown',
      prevShellTab: 'Mod+PageUp',
      pushToTalk: 'Alt+V',
      prompts: 'Alt+P',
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
    });
  });

  it('differs on macOS only for the launcher, rename, stop, archive, push to talk and prompts', () => {
    expect(defaultShortcuts('mac')).toEqual({
      ...defaultShortcuts('other'),
      launcher: 'Mod+K',
      rename: 'Ctrl+Alt+R',
      stop: 'Ctrl+Alt+S',
      archive: 'Ctrl+Alt+A',
      pushToTalk: 'Ctrl+Alt+V',
      prompts: 'Ctrl+Alt+P',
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
  it('leaves both directions of Ctrl+Tab to the session switcher', () => {
    for (const text of ['Ctrl+Tab', 'Ctrl+Shift+Tab', 'Mod+Tab']) {
      expect(checkShortcut({}, 'switchPanel', text, 'other')).toEqual({
        refused: 'sessionSwitcher',
      });
      expect(buildShortcutMap({ switchPanel: text }, 'other').get('switchPanel')?.text).toBe(
        'Ctrl+P',
      );
      for (const id of ['nextNeedsYou', 'zoomIn', 'zoomOut', 'zoomReset'] as const)
        expect(checkShortcut({}, id, text, 'other')).toEqual({ refused: 'sessionSwitcher' });
    }
  });

  it('keeps an existing Ctrl+P override when the panel shortcut gains its default', () => {
    const map = buildShortcutMap({ prompts: 'Mod+P' }, 'other');
    expect(matchShortcut(map, key({ code: 'KeyP', ctrlKey: true }))).toBe('prompts');
    expect(map.has('switchPanel')).toBe(false);
  });

  it('keeps an existing Ctrl+Alt+J override when the key for sessions that need you gains its default', () => {
    const map = buildShortcutMap({ prompts: 'Mod+Alt+J' }, 'other');
    expect(matchShortcut(map, key({ code: 'KeyJ', ctrlKey: true, altKey: true }))).toBe('prompts');
    expect(map.has('nextNeedsYou')).toBe(false);
  });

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
    expect(matchShortcut(linux, key({ code: 'KeyS', altKey: true }))).toBe('stop');
    expect(matchShortcut(linux, key({ code: 'KeyA', altKey: true }))).toBe('archive');
    expect(matchShortcut(linux, key({ code: 'KeyW', ctrlKey: true, shiftKey: true }))).toBe(
      'closeShell',
    );
    expect(matchShortcut(linux, key({ code: 'Comma', ctrlKey: true }))).toBe('settings');
    expect(matchShortcut(linux, key({ code: 'KeyR', ctrlKey: true, shiftKey: true }))).toBe(
      'resizePane',
    );
  });

  it('leaves single letters unassigned by default on every platform', () => {
    for (const map of [linux, mac]) {
      for (const letter of 'TRSAEX') {
        expect(matchShortcut(map, key({ code: `Key${letter}` }))).toBeNull();
      }
    }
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
    expect(map.has('letterTerminal')).toBe(false);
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

describe('checkShortcut', () => {
  it('accepts a free key', () => {
    expect(checkShortcut({}, 'rename', 'Alt+N', 'other')).toBeNull();
  });

  it('refuses a key that another action uses, and names that action', () => {
    expect(checkShortcut({}, 'rename', 'Alt+A', 'other')).toEqual({ taken: 'archive' });
  });

  it('counts Mod as Ctrl on Linux and as Command on macOS when it looks for a shared key', () => {
    expect(checkShortcut({}, 'rename', 'Ctrl+Shift+E', 'other')).toEqual({ taken: 'editor' });
    expect(checkShortcut({}, 'rename', 'Ctrl+Shift+E', 'mac')).toBeNull();
  });

  it('looks for a shared key among the keys that the overrides give, single keys included', () => {
    expect(checkShortcut({ archive: 'Alt+Q' }, 'rename', 'Alt+A', 'other')).toBeNull();
    expect(checkShortcut({ archive: 'Alt+Q' }, 'rename', 'Alt+Q', 'other')).toEqual({
      taken: 'archive',
    });
    expect(checkShortcut({}, 'letterRename', 'E', 'other')).toBeNull();
    expect(checkShortcut({ letterEditor: 'E' }, 'letterRename', 'E', 'other')).toEqual({
      taken: 'letterEditor',
    });
  });

  it('accepts the key that the action has already', () => {
    expect(checkShortcut({}, 'rename', 'Alt+R', 'other')).toBeNull();
  });

  it('refuses each key that buildShortcutMap ignores, with the reason', () => {
    expect(checkShortcut({}, 'rename', 'Escape', 'other')).toEqual({ refused: 'escape' });
    expect(checkShortcut({}, 'rename', 'N', 'other')).toEqual({ refused: 'modifier' });
    expect(checkShortcut({}, 'rename', 'Shift+N', 'other')).toEqual({ refused: 'modifier' });
    expect(checkShortcut({}, 'moveLeft', 'ArrowLeft', 'other')).toEqual({
      refused: 'moveModifier',
    });
    expect(checkShortcut({}, 'rename', 'Alt+Hyper', 'other')).toEqual({ refused: 'unreadable' });
  });

  it('keeps Enter, Tab and the plain arrows from the single keys, which need them in a zone', () => {
    expect(checkShortcut({}, 'letterRename', 'Enter', 'other')).toEqual({ refused: 'reserved' });
    expect(checkShortcut({}, 'letterRename', 'Tab', 'other')).toEqual({ refused: 'reserved' });
    expect(checkShortcut({}, 'letterRename', 'ArrowDown', 'other')).toEqual({
      refused: 'reserved',
    });
    expect(checkShortcut({}, 'letterRename', 'Shift+ArrowDown', 'other')).toEqual({
      taken: 'moveDown',
    });
    expect(buildShortcutMap({ letterRename: 'Enter' }, 'other').has('letterRename')).toBe(false);
  });

  it('lets a single key be a key without modifiers, and a move be Shift and a key', () => {
    expect(checkShortcut({}, 'letterRename', 'N', 'other')).toBeNull();
    expect(checkShortcut({}, 'moveLeft', 'Shift+H', 'other')).toBeNull();
  });
});

describe('keyFromEvent', () => {
  it('writes the platform modifier as Mod, and the key by its physical position', () => {
    expect(
      keyFromEvent(key({ code: 'KeyN', key: 'т', ctrlKey: true, shiftKey: true }), 'other'),
    ).toBe('Mod+Shift+N');
    expect(keyFromEvent(key({ code: 'KeyN', key: 'n', metaKey: true }), 'mac')).toBe('Mod+N');
    expect(keyFromEvent(key({ code: 'KeyN', key: 'n', ctrlKey: true }), 'mac')).toBe('Ctrl+N');
  });

  it('writes symbols, digits and named keys in the form that parseKey reads', () => {
    expect(keyFromEvent(key({ code: 'Comma', altKey: true }), 'other')).toBe('Alt+,');
    expect(keyFromEvent(key({ code: 'Digit4', altKey: true }), 'other')).toBe('Alt+4');
    expect(keyFromEvent(key({ code: 'PageDown', ctrlKey: true }), 'other')).toBe('Mod+PageDown');
    expect(keyFromEvent(key({ code: 'KeyE' }), 'other')).toBe('E');
  });

  it('gives null for a modifier alone, for a key that parseKey cannot read, and for Super on Linux', () => {
    expect(keyFromEvent(key({ code: 'ShiftLeft', shiftKey: true }), 'other')).toBeNull();
    expect(keyFromEvent(key({ code: 'AltRight', altKey: true }), 'other')).toBeNull();
    expect(keyFromEvent(key({ code: 'Numpad5', altKey: true }), 'other')).toBeNull();
    expect(keyFromEvent(key({ code: 'KeyN', metaKey: true }), 'other')).toBeNull();
  });
});

describe('the zoom keys', () => {
  it('leave a key alone that the owner gave to another action', () => {
    const press = key({ key: '0', code: 'Digit0', ctrlKey: true });
    for (const id of ['stop', 'letterStop'] as const) {
      const map = buildShortcutMap({ [id]: 'Mod+0' }, 'other');
      expect(matchShortcut(map, press)).toBe(id);
      // The app then shows no key for the reset of the zoom.
      expect(map.has('zoomReset')).toBe(false);
      expect(map.has('zoomIn')).toBe(true);
    }
  });

  const linux = buildShortcutMap({}, 'other');
  const mac = buildShortcutMap({}, 'mac');

  it.each([
    ['a US keyboard without Shift', { key: '=', code: 'Equal' }, 'zoomIn'],
    ['a US keyboard with Shift', { key: '+', code: 'Equal', shiftKey: true }, 'zoomIn'],
    ['an Icelandic keyboard', { key: '+', code: 'BracketRight', shiftKey: true }, 'zoomIn'],
    ['a German keyboard', { key: '+', code: 'BracketRight' }, 'zoomIn'],
    ['the number pad', { key: '+', code: 'NumpadAdd' }, 'zoomIn'],
    ['a US keyboard', { key: '-', code: 'Minus' }, 'zoomOut'],
    ['an Icelandic keyboard', { key: '-', code: 'Equal' }, 'zoomOut'],
    ['a German keyboard', { key: '-', code: 'Slash' }, 'zoomOut'],
    ['a US keyboard', { key: '0', code: 'Digit0' }, 'zoomReset'],
  ])('match the character on %s: %o', (_keyboard, input, action) => {
    expect(matchShortcut(linux, key({ ...input, ctrlKey: true }))).toBe(action);
    expect(matchShortcut(mac, key({ ...input, metaKey: true }))).toBe(action);
  });

  it('take Shift and = on macOS, which reports no + while Command is down', () => {
    const input = { key: '=', code: 'Equal', shiftKey: true, metaKey: true };
    expect(matchShortcut(mac, key(input))).toBe('zoomIn');
  });

  it('leave the undo key of the terminal, the plain characters and other keys alone', () => {
    const undo = { key: '_', code: 'Minus', shiftKey: true, ctrlKey: true };
    expect(matchShortcut(linux, key(undo))).toBeNull();
    expect(matchShortcut(linux, key({ key: '+', code: 'Equal', shiftKey: true }))).toBeNull();
    expect(matchShortcut(linux, key({ key: '-', code: 'Minus' }))).toBeNull();
    // Shift and 0 types = on a German keyboard.
    const equals = { key: '=', code: 'Digit0', shiftKey: true, ctrlKey: true };
    expect(matchShortcut(linux, key(equals))).toBeNull();
  });

  it('are the only actions that take Plus and Minus, because push to talk misses the release', () => {
    for (const text of ['Mod+Plus', 'Mod+Minus']) {
      expect(buildShortcutMap({ pushToTalk: text }, 'other').get('pushToTalk')?.text).toBe('Alt+V');
      expect(checkShortcut({}, 'pushToTalk', text, 'other')).toEqual({ refused: 'unreadable' });
      expect(checkShortcut({ zoomIn: null }, 'zoomIn', 'Alt+Plus', 'other')).toBeNull();
    }
  });

  it('give way to an action that the owner put on the same physical key', () => {
    const map = buildShortcutMap({ editor: 'Mod+=' }, 'other');
    expect(matchShortcut(map, key({ key: '=', code: 'Equal', ctrlKey: true }))).toBe('editor');
  });

  it('show as the characters that they match', () => {
    expect(keyParts('Mod+Plus', 'other')).toEqual(['Ctrl', '+']);
    expect(keyParts('Mod+Minus', 'mac')).toEqual(['⌘', '-']);
  });
});

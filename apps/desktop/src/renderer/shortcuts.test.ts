import { describe, expect, it } from 'vitest';
import { buildShortcutMap } from './keys/shortcuts-map.ts';
import {
  appShortcut as appShortcutWith,
  focusKey as focusKeyWith,
  isTextField,
  needsYouStep,
  shellTabStep,
  stepSession,
} from './shortcuts.ts';
import type { Platform } from './platform.ts';

const appShortcut = (input: Parameters<typeof appShortcutWith>[0], platform: Platform = 'other') =>
  appShortcutWith(input, buildShortcutMap({}, platform));

const key = (patch: {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  inTextField?: boolean;
  inTerminal?: boolean;
}) => ({
  key: '',
  code: '',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...patch,
});

describe('appShortcut on macOS', () => {
  it('opens the launcher on Command+K, not on Ctrl+Space', () => {
    expect(appShortcut(key({ code: 'KeyK', metaKey: true }), 'mac')).toBe('launcher');
    expect(appShortcut(key({ code: 'Space', ctrlKey: true }), 'mac')).toBeNull();
  });

  it('switches tabs on Command+1 to Command+3', () => {
    expect(appShortcut(key({ code: 'Digit2', metaKey: true }), 'mac')).toBe('tab2');
    expect(appShortcut(key({ code: 'Digit2', ctrlKey: true }), 'mac')).toBeNull();
  });

  it('opens a shell on Ctrl+`, because macOS keeps Command+` for its windows', () => {
    expect(appShortcut(key({ code: 'Backquote', ctrlKey: true }), 'mac')).toBe('shell');
  });

  it('moves between sessions on Option+Up and Option+Down', () => {
    expect(appShortcut(key({ key: 'ArrowUp', code: 'ArrowUp', altKey: true }), 'mac')).toBe(
      'prevSession',
    );
  });
});

describe('appShortcut', () => {
  it('opens the launcher on Ctrl+Space', () => {
    expect(appShortcut(key({ code: 'Space', ctrlKey: true }))).toBe('launcher');
  });

  it('switches tabs on Ctrl+1 to Ctrl+3, by key position', () => {
    expect(appShortcut(key({ code: 'Digit3', key: '3', ctrlKey: true }))).toBe('tab3');
  });

  it('opens a shell on Ctrl+`', () => {
    expect(appShortcut(key({ code: 'Backquote', ctrlKey: true }))).toBe('shell');
  });

  it('moves between sessions on Alt+Up and Alt+Down', () => {
    expect(appShortcut(key({ key: 'ArrowDown', code: 'ArrowDown', altKey: true }))).toBe(
      'nextSession',
    );
  });

  it('opens the saved prompts on Alt+P, also from the terminal', () => {
    expect(appShortcut(key({ key: 'p', code: 'KeyP', altKey: true, inTerminal: true }))).toBe(
      'prompts',
    );
    expect(appShortcut(key({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true }), 'mac')).toBe(
      'prompts',
    );
  });

  it('leaves Alt+P to a text field of the app', () => {
    expect(
      appShortcut(key({ key: 'p', code: 'KeyP', altKey: true, inTextField: true })),
    ).toBeNull();
  });

  it('leaves terminal shortcuts such as Ctrl+C and Ctrl+Shift+V alone', () => {
    expect(appShortcut(key({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBeNull();
    expect(appShortcut(key({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }))).toBeNull();
  });
});

describe('stepSession', () => {
  it('moves to the next and the previous session, wrapping at the ends', () => {
    expect(stepSession(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(stepSession(['a', 'b', 'c'], 'a', -1)).toBe('c');
  });

  it('starts at the first session when none is selected', () => {
    expect(stepSession(['a', 'b'], null, 1)).toBe('a');
    expect(stepSession([], null, 1)).toBeNull();
  });
});

describe('appShortcut and text input', () => {
  it('ignores keys while an input method composes text', () => {
    expect(appShortcut(key({ code: 'Digit1', ctrlKey: true, isComposing: true }))).toBeNull();
  });

  it('leaves Alt+Up and Alt+Down to a text field on Linux', () => {
    expect(
      appShortcut(key({ key: 'ArrowDown', code: 'ArrowDown', altKey: true, inTextField: true })),
    ).toBeNull();
  });

  it('leaves Option+Up and Option+Down to a text field on macOS', () => {
    expect(
      appShortcut(key({ key: 'ArrowUp', code: 'ArrowUp', altKey: true, inTextField: true }), 'mac'),
    ).toBeNull();
    expect(appShortcut(key({ key: 'ArrowUp', code: 'ArrowUp', altKey: true }), 'mac')).toBe(
      'prevSession',
    );
  });

  it('counts the fields of the app as text fields, and the terminal not', () => {
    const textarea = document.createElement('textarea');
    expect(isTextField(textarea)).toBe(true);
    textarea.className = 'xterm-helper-textarea';
    expect(isTextField(textarea)).toBe(false);
    expect(isTextField(document.createElement('button'))).toBe(false);
  });

  it('counts only the inputs that take text as text fields', () => {
    const input = (type: string) => Object.assign(document.createElement('input'), { type });
    expect(isTextField(input('text'))).toBe(true);
    expect(isTextField(input('search'))).toBe(true);
    expect(isTextField(input('checkbox'))).toBe(false);
    expect(isTextField(input('radio'))).toBe(false);
    expect(isTextField(input('button'))).toBe(false);
  });
});

describe('appShortcut and the configured map', () => {
  it('archives on Control+Option+A on macOS, and leaves Option+A to the terminal', () => {
    expect(appShortcut(key({ code: 'KeyA', key: 'å', altKey: true }), 'mac')).toBeNull();
    expect(appShortcut(key({ code: 'KeyA', altKey: true, ctrlKey: true }), 'mac')).toBe('archive');
  });

  it('runs the new session actions', () => {
    expect(appShortcut(key({ code: 'KeyE', ctrlKey: true, shiftKey: true }))).toBe('editor');
    expect(appShortcut(key({ code: 'KeyX', ctrlKey: true, shiftKey: true }))).toBe('external');
    expect(appShortcut(key({ code: 'KeyR', altKey: true }))).toBe('rename');
    expect(appShortcut(key({ code: 'KeyS', altKey: true }))).toBe('stop');
    expect(appShortcut(key({ code: 'KeyA', altKey: true }))).toBe('archive');
    expect(appShortcut(key({ code: 'KeyW', ctrlKey: true, shiftKey: true }))).toBe('closeShell');
    expect(appShortcut(key({ code: 'KeyR', ctrlKey: true, shiftKey: true }))).toBe('resizePane');
    expect(appShortcut(key({ code: 'Comma', ctrlKey: true }))).toBe('settings');
  });

  it('switches the side column of the terminal on Ctrl+Shift+P, and Command+Shift+P on macOS', () => {
    expect(appShortcut(key({ code: 'KeyP', ctrlKey: true, shiftKey: true }))).toBe('phases');
    expect(appShortcut(key({ code: 'KeyP', metaKey: true, shiftKey: true }), 'mac')).toBe('phases');
  });

  it('runs an action on the key that the configuration gives it', () => {
    const map = buildShortcutMap({ rename: 'Alt+N', archive: null }, 'other');
    expect(appShortcutWith(key({ code: 'KeyN', altKey: true }), map)).toBe('rename');
    expect(appShortcutWith(key({ code: 'KeyA', altKey: true }), map)).toBeNull();
  });

  it('leaves the moves, the shell tab keys and the single letters to the terminal for now', () => {
    expect(appShortcut(key({ code: 'ArrowLeft', shiftKey: true }))).toBeNull();
    expect(appShortcut(key({ code: 'PageDown', ctrlKey: true }))).toBeNull();
    expect(appShortcut(key({ code: 'KeyT', key: 't' }))).toBeNull();
  });

  it('leaves the macOS rename and archive keys, Control+Option, to a text field', () => {
    const renameKey = { code: 'KeyR', altKey: true, ctrlKey: true };
    expect(appShortcut(key({ ...renameKey, inTextField: true }), 'mac')).toBeNull();
    expect(
      appShortcut(key({ code: 'KeyA', altKey: true, ctrlKey: true, inTextField: true }), 'mac'),
    ).toBeNull();
    expect(appShortcut(key(renameKey), 'mac')).toBe('rename');
  });

  it('leaves every Alt shortcut to a text field, so Option still types characters on macOS', () => {
    expect(appShortcut(key({ code: 'KeyR', altKey: true, inTextField: true }))).toBeNull();
    expect(appShortcut(key({ code: 'KeyR', altKey: true, inTextField: true }), 'mac')).toBeNull();
    expect(
      appShortcut(key({ code: 'KeyE', ctrlKey: true, shiftKey: true, inTextField: true })),
    ).toBe('editor');
  });
});

describe('focusKey', () => {
  const focusKey = (input: Parameters<typeof focusKeyWith>[0], overrides = {}) =>
    focusKeyWith(input, buildShortcutMap(overrides, 'other'));

  it('reads Shift and an arrow as a move, also in a terminal', () => {
    expect(focusKey(key({ code: 'ArrowLeft', shiftKey: true }))).toEqual({
      move: 'left',
      plain: false,
    });
    expect(focusKey(key({ code: 'ArrowUp', shiftKey: true, inTerminal: true }))).toEqual({
      move: 'up',
      plain: false,
    });
  });

  it('reads a plain arrow as a move inside a zone, but not in a terminal', () => {
    expect(focusKey(key({ code: 'ArrowDown' }))).toEqual({ move: 'down', plain: true });
    expect(focusKey(key({ code: 'ArrowDown', inTerminal: true }))).toBeNull();
    expect(focusKey(key({ code: 'ArrowDown', ctrlKey: true }))).toBeNull();
  });

  it('reads configured letters by physical key, but not in a terminal', () => {
    const overrides = { letterTerminal: 'T', letterArchive: 'A' };
    expect(focusKey(key({ code: 'KeyT', key: 'т' }), overrides)).toEqual({
      letter: 'letterTerminal',
    });
    expect(focusKey(key({ code: 'KeyA' }), overrides)).toEqual({ letter: 'letterArchive' });
    expect(focusKey(key({ code: 'KeyA', inTerminal: true }), overrides)).toBeNull();
    expect(focusKey(key({ code: 'KeyA', shiftKey: true }), overrides)).toBeNull();
  });

  it('leaves every key to a text field and to an input method', () => {
    const overrides = { letterRename: 'R' };
    expect(focusKey(key({ code: 'KeyR', inTextField: true }), overrides)).toBeNull();
    expect(focusKey(key({ code: 'ArrowLeft', shiftKey: true, inTextField: true }))).toBeNull();
    expect(focusKey(key({ code: 'ArrowLeft', inTextField: true }))).toBeNull();
    expect(focusKey(key({ code: 'KeyR', isComposing: true }), overrides)).toBeNull();
  });

  it('uses the moves and the letters that the configuration gives', () => {
    const overrides = { moveLeft: 'Alt+H', letterRename: 'N', letterArchive: null };
    expect(focusKey(key({ code: 'KeyH', altKey: true }), overrides)).toEqual({
      move: 'left',
      plain: false,
    });
    expect(focusKey(key({ code: 'KeyN' }), overrides)).toEqual({ letter: 'letterRename' });
    expect(focusKey(key({ code: 'KeyA' }), overrides)).toBeNull();
  });
});

describe('shellTabStep', () => {
  const map = buildShortcutMap({}, 'other');

  it('steps to the next tab on Ctrl+Page Down and the previous one on Ctrl+Page Up', () => {
    expect(shellTabStep(key({ code: 'PageDown', ctrlKey: true }), map)).toBe(1);
    expect(shellTabStep(key({ code: 'PageUp', ctrlKey: true }), map)).toBe(-1);
  });

  it('steps also from a terminal, and on the keys of the configuration', () => {
    const configured = buildShortcutMap({ nextShellTab: 'Alt+]' }, 'other');
    expect(
      shellTabStep(key({ code: 'BracketRight', altKey: true, inTerminal: true }), configured),
    ).toBe(1);
    expect(shellTabStep(key({ code: 'PageDown', ctrlKey: true }), configured)).toBeNull();
  });

  it('is no step for another key, a key that is composing, or a key in a text field', () => {
    expect(shellTabStep(key({ code: 'PageDown' }), map)).toBeNull();
    expect(
      shellTabStep(key({ code: 'PageDown', ctrlKey: true, isComposing: true }), map),
    ).toBeNull();
    expect(shellTabStep(key({ code: 'PageUp', ctrlKey: true, inTextField: true }), map)).toBeNull();
  });
});

describe('needsYouStep', () => {
  const map = buildShortcutMap({}, 'other');
  const next = key({ code: 'KeyJ', ctrlKey: true, altKey: true });
  const previous = { ...next, shiftKey: true };

  it('steps forward on Ctrl+Alt+J and back with Shift', () => {
    expect(needsYouStep(next, map, false)).toBe(1);
    expect(needsYouStep(previous, map, false)).toBe(-1);
  });

  it('steps back without Shift during a switch when the key of the configuration has Shift', () => {
    const configured = buildShortcutMap({ nextNeedsYou: 'Alt+Shift+N' }, 'other');
    expect(
      needsYouStep(key({ code: 'KeyN', altKey: true, shiftKey: true }), configured, false),
    ).toBe(1);
    expect(needsYouStep(key({ code: 'KeyN', altKey: true }), configured, true)).toBe(-1);
    expect(needsYouStep(key({ code: 'KeyN', altKey: true }), configured, false)).toBeNull();
  });

  it('leaves the key back to the action that has it, except during a switch', () => {
    const configured = buildShortcutMap({ rename: 'Ctrl+Alt+Shift+J' }, 'other');
    expect(needsYouStep(previous, configured, false)).toBeNull();
    expect(needsYouStep(previous, configured, true)).toBe(-1);
  });

  it('is no step for another key, a composing key, a key in a text field, or when it is off', () => {
    expect(needsYouStep(key({ code: 'KeyJ', ctrlKey: true }), map, true)).toBeNull();
    expect(needsYouStep({ ...next, isComposing: true }, map, false)).toBeNull();
    expect(needsYouStep({ ...next, inTextField: true }, map, false)).toBeNull();
    expect(needsYouStep(next, buildShortcutMap({ nextNeedsYou: null }, 'other'), false)).toBeNull();
  });
});

describe('Back', () => {
  const back = key({ code: 'Backspace', shiftKey: true });
  it('uses the configured binding on both platforms', () => {
    expect(appShortcut(back)).toBe('back');
    expect(appShortcut(back, 'mac')).toBe('back');
    expect(appShortcutWith(back, buildShortcutMap({ back: null }, 'other'))).toBeNull();
    expect(
      appShortcutWith(
        key({ code: 'KeyB', ctrlKey: true }),
        buildShortcutMap({ back: 'Ctrl+B' }, 'other'),
      ),
    ).toBe('back');
  });
  it('leaves deletion and composition alone', () => {
    expect(appShortcut({ ...back, shiftKey: false })).toBeNull();
    expect(appShortcut({ ...back, inTerminal: true })).toBeNull();
    expect(appShortcut({ ...back, inTextField: true })).toBeNull();
    expect(appShortcut({ ...back, isComposing: true })).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { appShortcut, isTextField, stepSession } from './shortcuts.ts';

const key = (patch: {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  inTextField?: boolean;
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
    expect(appShortcut(key({ code: 'KeyK', metaKey: true }), 'mac')).toEqual({ kind: 'launcher' });
    expect(appShortcut(key({ code: 'Space', ctrlKey: true }), 'mac')).toBeNull();
  });

  it('switches tabs on Command+1 to Command+3', () => {
    expect(appShortcut(key({ code: 'Digit2', metaKey: true }), 'mac')).toEqual({
      kind: 'tab',
      tab: 'overview',
    });
    expect(appShortcut(key({ code: 'Digit2', ctrlKey: true }), 'mac')).toBeNull();
  });

  it('opens a shell on Ctrl+`, because macOS keeps Command+` for its windows', () => {
    expect(appShortcut(key({ code: 'Backquote', ctrlKey: true }), 'mac')).toEqual({
      kind: 'shell',
    });
  });

  it('moves between sessions on Option+Up and Option+Down', () => {
    expect(appShortcut(key({ key: 'ArrowUp', altKey: true }), 'mac')).toEqual({
      kind: 'session',
      step: -1,
    });
  });
});

describe('appShortcut', () => {
  it('opens the launcher on Ctrl+Space', () => {
    expect(appShortcut(key({ code: 'Space', ctrlKey: true }))).toEqual({ kind: 'launcher' });
  });

  it('switches tabs on Ctrl+1 to Ctrl+3, by key position', () => {
    expect(appShortcut(key({ code: 'Digit3', key: '3', ctrlKey: true }))).toEqual({
      kind: 'tab',
      tab: 'changes',
    });
  });

  it('opens a shell on Ctrl+`', () => {
    expect(appShortcut(key({ code: 'Backquote', ctrlKey: true }))).toEqual({ kind: 'shell' });
  });

  it('moves between sessions on Alt+Up and Alt+Down', () => {
    expect(appShortcut(key({ key: 'ArrowDown', altKey: true }))).toEqual({
      kind: 'session',
      step: 1,
    });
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
    expect(appShortcut(key({ key: 'ArrowDown', altKey: true, inTextField: true }))).toBeNull();
  });

  it('leaves Option+Up and Option+Down to a text field on macOS', () => {
    expect(appShortcut(key({ key: 'ArrowUp', altKey: true, inTextField: true }), 'mac')).toBeNull();
    expect(appShortcut(key({ key: 'ArrowUp', altKey: true }), 'mac')).toEqual({
      kind: 'session',
      step: -1,
    });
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

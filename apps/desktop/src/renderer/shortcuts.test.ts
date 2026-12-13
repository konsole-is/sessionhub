import { describe, expect, it } from 'vitest';
import { appShortcut, stepSession } from './shortcuts.ts';

const key = (patch: {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}) => ({
  key: '',
  code: '',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...patch,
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

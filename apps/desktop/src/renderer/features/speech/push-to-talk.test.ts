import { describe, expect, it } from 'vitest';
import { buildShortcutMap, type KeyInput } from '../../keys/shortcuts-map.ts';
import { isTalkKey, nextTalk, releasesTalk } from './push-to-talk.ts';

describe('nextTalk', () => {
  it('starts on a keydown', () => {
    expect(nextTalk(null, { kind: 'keydown', repeat: false })).toEqual({
      holding: 'key',
      command: 'start',
    });
  });

  it('does nothing on a repeated keydown of the held key', () => {
    expect(nextTalk('key', { kind: 'keydown', repeat: true })).toEqual({
      holding: 'key',
      command: null,
    });
  });

  it('does not start on a repeated keydown that comes with nothing held', () => {
    expect(nextTalk(null, { kind: 'keydown', repeat: true })).toEqual({
      holding: null,
      command: null,
    });
  });

  it('stops on the keyup of the held key', () => {
    expect(nextTalk('key', { kind: 'keyup' })).toEqual({ holding: null, command: 'stop' });
  });

  it('stops when the window loses the focus while the key is held', () => {
    expect(nextTalk('key', { kind: 'blur' })).toEqual({ holding: null, command: 'stop' });
  });

  it('goes on listening when the window loses the focus after a click started it', () => {
    expect(nextTalk('click', { kind: 'blur' })).toEqual({ holding: 'click', command: null });
  });

  it('starts on a click and stops on the second click', () => {
    const first = nextTalk(null, { kind: 'click' });
    expect(first).toEqual({ holding: 'click', command: 'start' });
    expect(nextTalk(first.holding, { kind: 'click' })).toEqual({ holding: null, command: 'stop' });
  });

  it('goes on listening on a keyup after a click started it', () => {
    expect(nextTalk('click', { kind: 'keyup' })).toEqual({ holding: 'click', command: null });
  });

  it('does not start again on a keydown after a click started it', () => {
    expect(nextTalk('click', { kind: 'keydown', repeat: false })).toEqual({
      holding: 'click',
      command: null,
    });
  });

  it('stops on a click while the key is held', () => {
    expect(nextTalk('key', { kind: 'click' })).toEqual({ holding: null, command: 'stop' });
  });

  it('does nothing on a keyup or a blur with nothing held', () => {
    expect(nextTalk(null, { kind: 'keyup' })).toEqual({ holding: null, command: null });
    expect(nextTalk(null, { kind: 'blur' })).toEqual({ holding: null, command: null });
  });
});

const key = (patch: Partial<KeyInput>): KeyInput => ({
  key: '',
  code: '',
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...patch,
});
const altV = key({ key: 'v', code: 'KeyV', altKey: true });

describe('isTalkKey', () => {
  const map = buildShortcutMap({}, 'other');

  it('matches Alt+V by default', () => {
    expect(isTalkKey(altV, map)).toBe(true);
  });

  it('does not match V without Alt, or Alt+Space', () => {
    expect(isTalkKey(key({ key: 'v', code: 'KeyV' }), map)).toBe(false);
    expect(isTalkKey(key({ key: ' ', code: 'Space', altKey: true }), map)).toBe(false);
  });

  it('does not match a key that an input method is composing', () => {
    expect(isTalkKey({ ...altV, isComposing: true }, map)).toBe(false);
  });

  it('leaves the key to a text field', () => {
    expect(isTalkKey({ ...altV, inTextField: true }, map)).toBe(false);
  });

  it('matches nothing when the shortcut is off', () => {
    expect(isTalkKey(altV, buildShortcutMap({ pushToTalk: null }, 'other'))).toBe(false);
  });
});

describe('releasesTalk', () => {
  it('counts the keyup of the key and of its modifier', () => {
    const map = buildShortcutMap({}, 'other');
    expect(releasesTalk(key({ key: 'v', code: 'KeyV' }), map)).toBe(true);
    expect(releasesTalk(key({ key: 'Alt', code: 'AltLeft' }), map)).toBe(true);
    expect(releasesTalk(key({ key: 'Alt', code: 'AltRight' }), map)).toBe(true);
  });

  it('does not count the keyup of another key', () => {
    const map = buildShortcutMap({}, 'other');
    expect(releasesTalk(key({ key: 'Shift', code: 'ShiftLeft' }), map)).toBe(false);
    expect(releasesTalk(key({ key: 'a', code: 'KeyA' }), map)).toBe(false);
  });

  it('counts Control for Mod outside macOS and Command on macOS', () => {
    const other = buildShortcutMap({ pushToTalk: 'Mod+Shift+M' }, 'other');
    expect(releasesTalk(key({ key: 'Control', code: 'ControlLeft' }), other)).toBe(true);
    expect(releasesTalk(key({ key: 'Shift', code: 'ShiftRight' }), other)).toBe(true);
    expect(releasesTalk(key({ key: 'Meta', code: 'MetaLeft' }), other)).toBe(false);
    const mac = buildShortcutMap({ pushToTalk: 'Mod+Shift+M' }, 'mac');
    expect(releasesTalk(key({ key: 'Meta', code: 'MetaLeft' }), mac)).toBe(true);
    expect(releasesTalk(key({ key: 'Control', code: 'ControlLeft' }), mac)).toBe(false);
  });

  it('counts nothing when the shortcut is off', () => {
    const map = buildShortcutMap({ pushToTalk: null }, 'other');
    expect(releasesTalk(key({ key: 'v', code: 'KeyV' }), map)).toBe(false);
  });
});

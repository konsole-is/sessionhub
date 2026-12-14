import { describe, expect, it } from 'vitest';
import { SOFT_NEWLINE, terminalKeyAction, type KeyInput } from './keymap.ts';

const key = (patch: Partial<KeyInput> & { key: string }): KeyInput => ({
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...patch,
});

describe('terminalKeyAction', () => {
  it('turns Shift+Enter into a new line that does not submit', () => {
    expect(terminalKeyAction(key({ key: 'Enter', shiftKey: true }), false)).toEqual({
      kind: 'send',
      data: SOFT_NEWLINE,
    });
  });

  it('leaves Enter alone, so it submits', () => {
    expect(terminalKeyAction(key({ key: 'Enter' }), false)).toEqual({ kind: 'default' });
  });

  it('copies on Ctrl+C when text is selected', () => {
    expect(terminalKeyAction(key({ key: 'c', ctrlKey: true }), true)).toEqual({ kind: 'copy' });
  });

  it('lets Ctrl+C interrupt when nothing is selected', () => {
    expect(terminalKeyAction(key({ key: 'c', ctrlKey: true }), false)).toEqual({ kind: 'default' });
  });

  it('pastes on Ctrl+V', () => {
    expect(terminalKeyAction(key({ key: 'v', ctrlKey: true }), false)).toEqual({ kind: 'paste' });
  });

  it('copies and pastes on Ctrl+Shift+C and Ctrl+Shift+V, which report capital letters', () => {
    expect(terminalKeyAction(key({ key: 'C', ctrlKey: true, shiftKey: true }), false)).toEqual({
      kind: 'copy',
    });
    expect(terminalKeyAction(key({ key: 'V', ctrlKey: true, shiftKey: true }), false)).toEqual({
      kind: 'paste',
    });
  });

  it('copies and pastes by key position on a layout without Latin letters', () => {
    expect(terminalKeyAction(key({ key: 'с', code: 'KeyC', ctrlKey: true }), true)).toEqual({
      kind: 'copy',
    });
    expect(terminalKeyAction(key({ key: 'м', code: 'KeyV', ctrlKey: true }), false)).toEqual({
      kind: 'paste',
    });
  });

  it('follows the letter, not the key position, on a Latin layout such as Dvorak', () => {
    expect(terminalKeyAction(key({ key: 'j', code: 'KeyC', ctrlKey: true }), true)).toEqual({
      kind: 'default',
    });
  });

  it('leaves other shortcuts to the terminal', () => {
    expect(terminalKeyAction(key({ key: 'd', ctrlKey: true }), false)).toEqual({ kind: 'default' });
    expect(terminalKeyAction(key({ key: 'v', ctrlKey: true, altKey: true }), false)).toEqual({
      kind: 'default',
    });
    expect(terminalKeyAction(key({ key: 'a' }), true)).toEqual({ kind: 'default' });
  });
});

describe('terminalKeyAction on macOS', () => {
  it('turns Shift+Enter into a new line', () => {
    expect(terminalKeyAction(key({ key: 'Enter', shiftKey: true }), false, 'mac')).toEqual({
      kind: 'send',
      data: SOFT_NEWLINE,
    });
  });

  it('sends Ctrl+C to the terminal, also with a selection', () => {
    expect(terminalKeyAction(key({ key: 'c', ctrlKey: true }), true, 'mac')).toEqual({
      kind: 'default',
    });
  });

  it('sends Ctrl+V to the terminal, so the agent reads an image itself', () => {
    expect(terminalKeyAction(key({ key: 'v', ctrlKey: true }), false, 'mac')).toEqual({
      kind: 'default',
    });
  });

  it('leaves Command+C and Command+V to the Edit menu', () => {
    expect(terminalKeyAction(key({ key: 'c', metaKey: true }), true, 'mac')).toEqual({
      kind: 'default',
    });
    expect(terminalKeyAction(key({ key: 'v', metaKey: true }), false, 'mac')).toEqual({
      kind: 'default',
    });
  });
});

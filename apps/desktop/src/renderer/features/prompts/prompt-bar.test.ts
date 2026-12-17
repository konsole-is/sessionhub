import { describe, expect, it } from 'vitest';
import { promptBarKey, shownPrompts } from './prompt-bar.ts';

const key = (name: string, patch: Partial<Parameters<typeof promptBarKey>[0]> = {}) => ({
  key: name,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...patch,
});

describe('shownPrompts', () => {
  it('leaves out a prompt whose name or text is empty or only spaces, and keeps the order', () => {
    const prompts = [
      { name: 'Ship it', text: 'Merge when clean.' },
      { name: '', text: 'No name' },
      { name: 'Draft', text: '  ' },
      { name: 'Review loop', text: 'Run the review loop.' },
    ];
    expect(shownPrompts(prompts)).toEqual([prompts[0], prompts[3]]);
  });
});

describe('promptBarKey', () => {
  it('moves to the next prompt with the right and down arrows, and wraps at the end', () => {
    expect(promptBarKey(key('ArrowRight'), 0, 3)).toEqual({ kind: 'pick', index: 1 });
    expect(promptBarKey(key('ArrowDown'), 2, 3)).toEqual({ kind: 'pick', index: 0 });
  });

  it('moves to the previous prompt with the left and up arrows, and wraps at the start', () => {
    expect(promptBarKey(key('ArrowLeft'), 2, 3)).toEqual({ kind: 'pick', index: 1 });
    expect(promptBarKey(key('ArrowUp'), 0, 3)).toEqual({ kind: 'pick', index: 2 });
  });

  it('jumps to a prompt with its number, and ignores a number past the last prompt', () => {
    expect(promptBarKey(key('3'), 0, 4)).toEqual({ kind: 'pick', index: 2 });
    expect(promptBarKey(key('5'), 0, 4)).toBeNull();
    expect(promptBarKey(key('0'), 0, 4)).toBeNull();
  });

  it('sends with Enter, and puts the prompt in the input box with Shift+Enter', () => {
    expect(promptBarKey(key('Enter'), 1, 3)).toEqual({ kind: 'send', submit: true });
    expect(promptBarKey(key('Enter', { shiftKey: true }), 1, 3)).toEqual({
      kind: 'send',
      submit: false,
    });
  });

  it('closes with Escape', () => {
    expect(promptBarKey(key('Escape'), 0, 3)).toEqual({ kind: 'close' });
  });

  it('only closes when there are no prompts', () => {
    expect(promptBarKey(key('Escape'), 0, 0)).toEqual({ kind: 'close' });
    expect(promptBarKey(key('Enter'), 0, 0)).toBeNull();
    expect(promptBarKey(key('ArrowRight'), 0, 0)).toBeNull();
  });

  it('leaves a key with Ctrl, Alt or Meta to the app shortcuts', () => {
    expect(promptBarKey(key('Enter', { ctrlKey: true }), 0, 3)).toBeNull();
    expect(promptBarKey(key('ArrowRight', { altKey: true }), 0, 3)).toBeNull();
    expect(promptBarKey(key('1', { metaKey: true }), 0, 3)).toBeNull();
  });
});

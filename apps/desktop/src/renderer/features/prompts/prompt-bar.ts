/** A saved prompt, as `config.prompts` holds it. */
export interface SavedPrompt {
  name: string;
  text: string;
}

/** What a key does in the prompt bar. */
export type PromptBarAction =
  { kind: 'pick'; index: number } | { kind: 'send'; submit: boolean } | { kind: 'close' };

/** The prompts that the bar shows: those with a name and a text, in their saved order. */
export function shownPrompts(prompts: readonly SavedPrompt[]): SavedPrompt[] {
  return prompts.filter((prompt) => prompt.name.trim() !== '' && prompt.text.trim() !== '');
}

/**
 * What a key does in the prompt bar, with the prompt at index picked out of count prompts.
 * The arrows pick the next or the previous prompt and wrap, keys 1 to 9 pick a prompt by its
 * number, Enter sends the picked prompt, Shift+Enter puts it in the input box, and Escape
 * closes the bar. Null for any other key, and for a key with Ctrl, Alt or Meta, which stays
 * an app shortcut.
 */
export function promptBarKey(
  input: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean },
  index: number,
  count: number,
): PromptBarAction | null {
  if (input.ctrlKey || input.altKey || input.metaKey) return null;
  if (input.key === 'Escape') return { kind: 'close' };
  if (count === 0) return null;
  switch (input.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return { kind: 'pick', index: (index + 1) % count };
    case 'ArrowLeft':
    case 'ArrowUp':
      return { kind: 'pick', index: (index + count - 1) % count };
    case 'Enter':
      return { kind: 'send', submit: !input.shiftKey };
  }
  const number = /^[1-9]$/.test(input.key) ? Number(input.key) : 0;
  return number >= 1 && number <= count ? { kind: 'pick', index: number - 1 } : null;
}

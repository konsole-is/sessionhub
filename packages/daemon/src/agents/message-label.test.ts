import { describe, expect, it } from 'vitest';
import { isFromOwner, PROJECT_CHANGED_NOTE } from '@sessionhub/protocol';
import { labelled, messageRule } from './message-label.ts';

describe('labelled', () => {
  it('keeps the message first and ends with its sender and purpose', () => {
    const text = labelled(
      '[sessionhub comment 4 · a.go]\nFix it',
      { from: 'owner', purpose: 'a comment' },
      'ab12',
    );
    expect(text).toMatch(/^\[sessionhub comment 4 /);
    expect(text.split('\n').at(-1)).toMatch(/From: the owner.*Purpose: a comment/);
  });

  it('starts its last line as the rule for the agent says', () => {
    const line = labelled('Hi', { from: 'session', purpose: 'a message' }, 'ab12')
      .split('\n')
      .at(-1)!;
    const start = messageRule('ab12').match(/starts with "([^"]+)"/)![1]!;
    expect(line.startsWith(start)).toBe(true);
  });

  it('keeps a project note from counting as a message of the owner', () => {
    const label = { from: 'sessionhub', purpose: 'a note' } as const;
    expect(isFromOwner(labelled(PROJECT_CHANGED_NOTE, label, 'ab12'))).toBe(false);
  });
});

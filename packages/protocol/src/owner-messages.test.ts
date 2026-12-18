import { describe, expect, it } from 'vitest';
import { autoFixMessages } from './auto-fix-messages.ts';
import { ciMessages } from './ci-messages.ts';
import { isFromOwner } from './owner-messages.ts';
import { PROJECT_CHANGED_NOTE } from './project-messages.ts';
import { reviewReference } from './review-messages.ts';

describe('isFromOwner', () => {
  it('is false for each message that sessionhub types', () => {
    const items = [{ label: 'app #4', blocks: ['[sessionhub comment 3 · a.ts line 1]\nWhy?'] }];
    for (const prompt of [
      ...autoFixMessages(items, 'Fix them.'),
      ...ciMessages(items, 'Fix the failures.'),
      reviewReference('acme/app', 4),
      PROJECT_CHANGED_NOTE,
      '[sessionhub comment 3 · a.ts line 1]\nWhy?',
      '[sessionhub] app #4 was merged.',
    ])
      expect(isFromOwner(prompt), prompt).toBe(false);
  });

  it('is false for a notice that an agent sends itself', () => {
    expect(isFromOwner('<task-notification>\n<task-id>b1</task-id>')).toBe(false);
    expect(isFromOwner('<agent-message from="a1">\nDone')).toBe(false);
  });

  it('is true for a message of the owner, also one about the same subjects', () => {
    for (const prompt of [
      'Fix the restore',
      'Auto-fix: add a button for new sessions',
      'CI results: where do I see them?',
      'CI results: 1 result needs investigation',
      '<button> has no label',
      'What does [sessionhub comment 3] say?',
    ])
      expect(isFromOwner(prompt), prompt).toBe(true);
  });
});

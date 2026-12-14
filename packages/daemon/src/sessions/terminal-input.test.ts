import { describe, expect, it } from 'vitest';
import type { Thread } from '@sessionhub/protocol';
import { describeRange, formatComment, SOFT_NEWLINE, toSubmittedInput } from './terminal-input.ts';

const thread: Thread = {
  id: 12,
  sessionId: 's',
  root: '/repo',
  path: 'internal/restore.go',
  fromLine: 52,
  toLine: 53,
  resolved: false,
  github: null,
  createdAt: 0,
  messages: [],
};

describe('toSubmittedInput', () => {
  it('turns line breaks into soft new lines and submits once at the end', () => {
    expect(toSubmittedInput('one\ntwo\r\nthree')).toBe(
      `one${SOFT_NEWLINE}two${SOFT_NEWLINE}three\r`,
    );
  });

  it('drops control characters and turns tabs into spaces, so the text cannot press keys', () => {
    expect(toSubmittedInput('a\x1b[201~b\x03c\rd\x7fe\x9bf\tg\x00')).toBe(
      `a[201~bc${SOFT_NEWLINE}def    g\r`,
    );
  });
});

describe('describeRange', () => {
  it('names one line, a range, or the whole file', () => {
    expect(describeRange({ fromLine: 4, toLine: 4 })).toBe('line 4');
    expect(describeRange({ fromLine: 4, toLine: 9 })).toBe('lines 4-9');
    expect(describeRange({ fromLine: null, toLine: null })).toBe('whole file');
  });
});

describe('formatComment', () => {
  it('starts with a reference the agent can answer with reply_to_comment', () => {
    expect(formatComment(thread, 'Only restore completed backups.')).toBe(
      '[sessionhub comment 12 · internal/restore.go lines 52-53]\nOnly restore completed backups.',
    );
  });

  it('quotes a GitHub review comment for the agent', () => {
    const text = formatComment(thread, '', {
      author: 'octocat',
      text: 'This swallows errors.\nPlease fix.',
    });
    expect(text).toBe(
      '[sessionhub comment 12 · internal/restore.go lines 52-53]\nGitHub review comment by octocat:\n> This swallows errors.\n> Please fix.',
    );
  });
});

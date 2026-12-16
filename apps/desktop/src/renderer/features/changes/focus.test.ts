import { describe, expect, it } from 'vitest';
import type { Thread } from '@sessionhub/protocol';
import { findFocusedThread } from './focus.ts';

const thread = (id: number, prUrl: string | null, resolved = false): Thread => ({
  id,
  sessionId: 's',
  root: '/r',
  path: 'a.go',
  fromLine: 1,
  toLine: 1,
  resolved,
  fix: false,
  host: prUrl
    ? { host: 'github', hostName: 'GitHub', prUrl, threadId: `T${id}`, outdated: false }
    : null,
  createdAt: 0,
  messages: [],
});

describe('findFocusedThread', () => {
  const threads = [thread(1, null), thread(2, 'u', true), thread(3, 'u'), thread(4, 'v')];

  it('finds a thread by its id', () => {
    expect(findFocusedThread(threads, { threadId: 1, nonce: 0 })?.id).toBe(1);
  });

  it('finds the first unresolved review thread of a pull request', () => {
    expect(findFocusedThread(threads, { prUrl: 'u', nonce: 0 })?.id).toBe(3);
  });

  it('falls back to a resolved thread when the pull request has no open one', () => {
    expect(findFocusedThread([thread(2, 'u', true)], { prUrl: 'u', nonce: 0 })?.id).toBe(2);
  });

  it('finds nothing for an unknown pull request', () => {
    expect(findFocusedThread(threads, { prUrl: 'x', nonce: 0 })).toBeNull();
  });

  it('shows the review thread with the code host id, also when it is resolved', () => {
    const threads = [thread(1, 'u'), thread(2, 'u', true)];
    expect(findFocusedThread(threads, { prUrl: 'u', hostThreadId: 'T2', nonce: 0 })?.id).toBe(2);
  });

  it('falls back to the first open thread when the host thread is not in Changes', () => {
    const threads = [thread(1, 'u', true), thread(3, 'u')];
    expect(findFocusedThread(threads, { prUrl: 'u', hostThreadId: 'T9', nonce: 0 })?.id).toBe(3);
  });
});

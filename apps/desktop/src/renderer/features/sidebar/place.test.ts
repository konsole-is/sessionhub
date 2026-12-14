import { describe, expect, it } from 'vitest';
import type { Session } from '@sessionhub/protocol';
import { sessionPlace } from './place.ts';

function session(patch: Partial<Session>): Session {
  return {
    id: 's1',
    title: 'Fix restore',
    cwd: '/home/test/widgets-api/.claude/worktrees/fix-restore',
    agent: 'claude',
    state: 'idle',
    outside: false,
    parentId: null,
    agentSessionId: null,
    configDir: null,
    transcriptPath: null,
    attention: null,
    needsReopen: false,
    hooksSeen: true,
    workspaces: [],
    createdAt: 0,
    updatedAt: 0,
    endedAt: null,
    ...patch,
  };
}

describe('sessionPlace', () => {
  it('names the repository of a worktree, not the worktree folder', () => {
    const place = sessionPlace(
      session({
        title: 'fix-restore',
        repository: { name: 'widgets-api', worktree: 'fix-restore' },
      }),
    );
    expect(place).toBe('widgets-api');
  });

  it('adds the worktree name when the title does not show it', () => {
    const place = sessionPlace(
      session({ repository: { name: 'widgets-api', worktree: 'fix-restore' } }),
    );
    expect(place).toBe('widgets-api · fix-restore');
  });

  it('names the repository of a main checkout', () => {
    const place = sessionPlace(
      session({
        cwd: '/home/test/widgets-api/src',
        repository: { name: 'widgets-api', worktree: null },
      }),
    );
    expect(place).toBe('widgets-api');
  });

  it('shows the folder name outside a repository and before the daemon names it', () => {
    expect(sessionPlace(session({ cwd: '/home/test/notes', repository: null }))).toBe('notes');
    expect(sessionPlace(session({ cwd: '/home/test/notes' }))).toBe('notes');
  });
});

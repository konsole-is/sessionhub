import { describe, expect, it } from 'vitest';
import type { Session } from '@sessionhub/protocol';
import { groupSessions, navigationOrder } from './grouping.ts';

const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id,
  title: id,
  cwd: `/w/${id}`,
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
});

describe('groupSessions', () => {
  it('puts sessions that need the owner first, then working, then idle, newest first within each', () => {
    const grouped = groupSessions([
      session('idle-old', { updatedAt: 1 }),
      session('working', { state: 'working' }),
      session('idle-new', { updatedAt: 5 }),
      session('needs', { state: 'needs_you' }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual([
      'needs',
      'working',
      'idle-new',
      'idle-old',
    ]);
  });

  it('nests children under an active parent, oldest first', () => {
    const grouped = groupSessions([
      session('parent'),
      session('b', { parentId: 'parent', createdAt: 2 }),
      session('a', { parentId: 'parent', createdAt: 1 }),
    ]);
    expect(grouped.active).toHaveLength(1);
    expect(grouped.active[0]!.children.map((child) => child.id)).toEqual(['a', 'b']);
  });

  it('lists a child on its own when its parent ended', () => {
    const grouped = groupSessions([
      session('parent', { state: 'ended' }),
      session('child', { parentId: 'parent' }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['child']);
    expect(grouped.ended.map((item) => item.id)).toEqual(['parent']);
  });

  it('leaves archived sessions out', () => {
    const grouped = groupSessions([session('gone', { state: 'archived' })]);
    expect(grouped).toEqual({ active: [], ended: [] });
  });
});

describe('navigationOrder', () => {
  it('visits a parent, then its children, then the next group', () => {
    const grouped = groupSessions([
      session('p', { state: 'needs_you' }),
      session('c', { parentId: 'p' }),
      session('q'),
    ]);
    expect(navigationOrder(grouped)).toEqual(['p', 'c', 'q']);
  });
});

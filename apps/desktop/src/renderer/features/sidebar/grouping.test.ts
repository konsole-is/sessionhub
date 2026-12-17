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
  it('lists active sessions oldest first, whatever their state or last update', () => {
    const grouped = groupSessions([
      session('newest', { createdAt: 3, state: 'needs_you' }),
      session('oldest', { createdAt: 1, updatedAt: 1 }),
      session('middle', { createdAt: 2, state: 'working', updatedAt: 9 }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['oldest', 'middle', 'newest']);
  });

  it('keeps each session in its place when sessions change state', () => {
    const before = [
      session('a', { createdAt: 1 }),
      session('b', { createdAt: 2 }),
      session('c', { createdAt: 3 }),
    ];
    const after = [
      session('a', { createdAt: 1, state: 'working', updatedAt: 10 }),
      session('b', { createdAt: 2, updatedAt: 5 }),
      session('c', { createdAt: 3, state: 'needs_you', updatedAt: 11 }),
    ];
    expect(navigationOrder(groupSessions(after))).toEqual(navigationOrder(groupSessions(before)));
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

  it('keeps a session under its live ancestor when the session between them is archived', () => {
    const grouped = groupSessions([
      session('top'),
      session('between', { parentId: 'top', state: 'archived' }),
      session('kept', { parentId: 'between' }),
    ]);
    expect(grouped.active).toHaveLength(1);
    expect(grouped.active[0]!.children.map((child) => child.id)).toEqual(['kept']);
  });

  it('lists a child on its own when its parent is archived', () => {
    const grouped = groupSessions([
      session('parent', { state: 'archived' }),
      session('child', { parentId: 'parent' }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['child']);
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
    expect(grouped).toEqual({ active: [], done: [], ended: [], reviews: [] });
  });

  it('lists ended sessions with a done report under done until the owner clears them', () => {
    const report = { delivered: [], leftOut: [], summary: 'All done.', at: 1 };
    const grouped = groupSessions([
      session('stopped', { state: 'ended', endedAt: 4 }),
      session('older', { state: 'ended', endedAt: 1, done: { ...report, clearedAt: null } }),
      session('newer', { state: 'ended', endedAt: 3, done: { ...report, clearedAt: null } }),
      session('cleared', { state: 'ended', endedAt: 2, done: { ...report, clearedAt: 9 } }),
    ]);
    expect(grouped.done.map((item) => item.id)).toEqual(['newer', 'older']);
    expect(grouped.ended.map((item) => item.id)).toEqual(['stopped', 'cleared']);
  });

  it('lists an open idle session under done, the latest done first', () => {
    const report = { delivered: [], leftOut: [], summary: 'All done.', clearedAt: null };
    const grouped = groupSessions([
      session('first', { done: { ...report, at: 1 } }),
      session('ended', { state: 'ended', endedAt: 9, done: { ...report, at: 2 } }),
      session('latest', { done: { ...report, at: 3 } }),
      session('plain'),
    ]);
    expect(grouped.done.map((item) => item.id)).toEqual(['latest', 'ended', 'first']);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['plain']);
    expect(navigationOrder(grouped)).toEqual(['plain']);
  });

  it('keeps a done session under active while it works or needs the owner', () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const grouped = groupSessions([
      session('working', { state: 'working', done }),
      session('asking', { state: 'needs_you', done, createdAt: 1 }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['working', 'asking']);
    expect(grouped.done).toEqual([]);
  });

  it('stands the live children of a done session alone under active', () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    const grouped = groupSessions([
      session('parent', { done }),
      session('child', { parentId: 'parent', state: 'working', createdAt: 1 }),
    ]);
    expect(grouped.done.map((item) => item.id)).toEqual(['parent']);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['child']);
  });
});

describe('review sessions', () => {
  const review = { slug: 'o/r', number: 7, title: 'Fix the lease', author: 'sam' };

  it('lists a review session only under reviews, live or ended', () => {
    const grouped = groupSessions([
      session('plain'),
      session('live', { review, createdAt: 1 }),
      session('done', { review, state: 'ended', endedAt: 2, createdAt: 2 }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['plain']);
    expect(grouped.ended).toEqual([]);
    expect(grouped.reviews.map((item) => item.id)).toEqual(['live', 'done']);
  });

  it('keeps review sessions in the order they started, whatever their state', () => {
    const grouped = groupSessions([
      session('second', { review, createdAt: 2, state: 'needs_you' }),
      session('first', { review, createdAt: 1, state: 'ended', endedAt: 5 }),
    ]);
    expect(grouped.reviews.map((item) => item.id)).toEqual(['first', 'second']);
  });

  it('leaves archived review sessions out', () => {
    const grouped = groupSessions([session('gone', { review, state: 'archived' })]);
    expect(grouped.reviews).toEqual([]);
  });

  it('treats a session without a review, also null, as a plain session', () => {
    const grouped = groupSessions([session('old'), session('new', { review: null, createdAt: 1 })]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['old', 'new']);
    expect(grouped.reviews).toEqual([]);
  });

  it('stands a session that a review session started alone among the active sessions', () => {
    const grouped = groupSessions([
      session('review', { review }),
      session('child', { parentId: 'review', createdAt: 1 }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['child']);
    expect(grouped.reviews.map((item) => item.id)).toEqual(['review']);
  });

  it('visits the live review sessions after the active sessions', () => {
    const grouped = groupSessions([
      session('review', { review }),
      session('ended review', { review, state: 'ended', createdAt: 1 }),
      session('plain', { createdAt: 2 }),
    ]);
    expect(navigationOrder(grouped)).toEqual(['plain', 'review']);
  });
});

describe('navigationOrder', () => {
  it('visits a parent, then its children, then the next group', () => {
    const grouped = groupSessions([
      session('p'),
      session('c', { parentId: 'p' }),
      session('q', { createdAt: 1 }),
    ]);
    expect(navigationOrder(grouped)).toEqual(['p', 'c', 'q']);
  });
});

describe('descendants', () => {
  it('lists every live descendant under its top live ancestor, in tree order', () => {
    const grouped = groupSessions([
      session('top'),
      session('b', { parentId: 'top', createdAt: 2 }),
      session('a', { parentId: 'top', createdAt: 1 }),
      session('a1', { parentId: 'a', createdAt: 3, state: 'needs_you' }),
      session('a1x', { parentId: 'a1', createdAt: 4 }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['top']);
    expect(grouped.active[0]!.children.map((child) => child.id)).toEqual(['a', 'a1', 'a1x', 'b']);
    expect(navigationOrder(grouped)).toEqual(['top', 'a', 'a1', 'a1x', 'b']);
  });

  it('keeps a live grandchild under a live top when the child between them ended', () => {
    const grouped = groupSessions([
      session('top'),
      session('child', { parentId: 'top', state: 'ended' }),
      session('grandchild', { parentId: 'child' }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['top']);
    expect(grouped.active[0]!.children.map((child) => child.id)).toEqual(['grandchild']);
  });

  it('stands a live session alone when no ancestor is live', () => {
    const grouped = groupSessions([
      session('top', { state: 'ended' }),
      session('child', { parentId: 'top' }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['child']);
  });
});

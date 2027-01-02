import { describe, expect, it } from 'vitest';
import type { Project, Session } from '@sessionhub/protocol';
import { pendingQuestion } from '../../test/fixtures.ts';
import { groupSessions, navigationOrder, needsYouOrder } from './grouping.ts';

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
    const grouped = groupSessions(
      [
        session('gone', { state: 'archived' }),
        session('left', { state: 'archived', projectId: 'p1' }),
      ],
      [project('p1')],
    );
    expect(grouped).toEqual({
      projects: [{ project: project('p1'), active: [], done: [], stopped: [] }],
      active: [],
      done: [],
      ended: [],
      reviews: { active: [], done: [], stopped: [] },
    });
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

  describe('a done session below another session', () => {
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };

    it('stays in its place under its active parent, open or ended, and not under done', () => {
      const grouped = groupSessions([
        session('parent', { state: 'working' }),
        session('open', { parentId: 'parent', createdAt: 1, done }),
        session('busy', { parentId: 'parent', createdAt: 2, state: 'working' }),
        session('closed', { parentId: 'parent', createdAt: 3, state: 'ended', endedAt: 4, done }),
      ]);
      expect(grouped.active).toHaveLength(1);
      expect(grouped.active[0]!.children.map((child) => child.id)).toEqual([
        'open',
        'busy',
        'closed',
      ]);
      expect(grouped.done).toEqual([]);
      expect(grouped.ended).toEqual([]);
      expect(navigationOrder(grouped)).toEqual(['parent', 'open', 'busy', 'closed']);
    });

    it('moves to ended when the owner clears it', () => {
      const grouped = groupSessions([
        session('parent', { state: 'working' }),
        session('child', {
          parentId: 'parent',
          state: 'ended',
          endedAt: 2,
          done: { ...done, clearedAt: 2 },
        }),
      ]);
      expect(grouped.active[0]!.children).toEqual([]);
      expect(grouped.ended.map((item) => item.id)).toEqual(['child']);
    });

    it('moves to done when no session above it is active', () => {
      const grouped = groupSessions([
        session('parent', { done: { ...done, at: 2 } }),
        session('child', { parentId: 'parent', done }),
      ]);
      expect(grouped.active).toEqual([]);
      expect(grouped.done.map((item) => item.id)).toEqual(['parent', 'child']);
    });

    it('stays under an active session higher up when the session between them is done too', () => {
      const grouped = groupSessions([
        session('top'),
        session('between', { parentId: 'top', done }),
        session('leaf', { parentId: 'between', done }),
      ]);
      expect(grouped.active[0]!.children.map((child) => child.id)).toEqual(['between', 'leaf']);
      expect(grouped.done).toEqual([]);
    });
  });
});

describe('review sessions', () => {
  const review = { slug: 'o/r', number: 7, title: 'Fix the lease', author: 'sam' };

  const report = { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
  const reviewIds = (sessions: Session[]) => {
    const { active, done, stopped } = groupSessions(sessions).reviews;
    const ids = (group: Session[]) => group.map((item) => item.id);
    return { active: ids(active), done: ids(done), stopped: ids(stopped) };
  };

  it('lists a review session only under reviews, live or ended', () => {
    const grouped = groupSessions([
      session('plain'),
      session('live', { review, createdAt: 1 }),
      session('finished', { review, done: report, createdAt: 2 }),
      session('ended', { review, state: 'ended', endedAt: 2, createdAt: 3 }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['plain']);
    expect(grouped.done).toEqual([]);
    expect(grouped.ended).toEqual([]);
  });

  it('keeps active and done reviews in the order they started, whatever their state', () => {
    expect(
      reviewIds([
        session('second', { review, createdAt: 2, state: 'needs_you' }),
        session('first', { review, createdAt: 1 }),
        session('done second', { review, createdAt: 4, done: { ...report, at: 1 } }),
        session('done first', { review, createdAt: 3, done: { ...report, at: 9 } }),
      ]),
    ).toEqual({ active: ['first', 'second'], done: ['done first', 'done second'], stopped: [] });
  });

  it('lists stopped reviews with the latest ended first', () => {
    expect(
      reviewIds([
        session('earlier', { review, state: 'ended', endedAt: 1 }),
        session('later', { review, state: 'ended', endedAt: 2 }),
      ]).stopped,
    ).toEqual(['later', 'earlier']);
  });

  it('keeps a review that its agent reported done under done until the owner clears it', () => {
    expect(
      reviewIds([
        session('open', { review, done: report }),
        session('ended', { review, done: report, state: 'ended', createdAt: 1 }),
        session('cleared', { review, done: { ...report, clearedAt: 2 }, state: 'ended' }),
      ]),
    ).toEqual({ active: [], done: ['open', 'ended'], stopped: ['cleared'] });
  });

  it.each(['merged', 'closed'] as const)(
    'lists a review whose pull request is %s under done while it is open, then under stopped',
    (ended) => {
      const over = { ...review, ended };
      expect(
        reviewIds([
          session('open', { review: over }),
          session('stopped', { review: over, state: 'ended' }),
          session('reopened', {
            review: over,
            done: { ...report, clearedAt: 2 },
            createdAt: 1,
          }),
        ]),
      ).toEqual({ active: [], done: ['open', 'reopened'], stopped: ['stopped'] });
    },
  );

  it('keeps a review that works again under active after its pull request merged', () => {
    const merged = { ...review, ended: 'merged' } as const;
    expect(reviewIds([session('busy', { review: merged, state: 'working' })]).active).toEqual([
      'busy',
    ]);
  });

  it('leaves archived review sessions out', () => {
    expect(reviewIds([session('gone', { review, state: 'archived' })])).toEqual({
      active: [],
      done: [],
      stopped: [],
    });
  });

  it('treats a session without a review, also null, as a plain session', () => {
    const grouped = groupSessions([session('old'), session('new', { review: null, createdAt: 1 })]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['old', 'new']);
    expect(grouped.reviews).toEqual({ active: [], done: [], stopped: [] });
  });

  it('stands a session that a review session started alone among the active sessions', () => {
    const grouped = groupSessions([
      session('review', { review }),
      session('child', { parentId: 'review', createdAt: 1 }),
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['child']);
    expect(grouped.reviews.active.map((item) => item.id)).toEqual(['review']);
  });

  it('visits the active review sessions after the active sessions', () => {
    const grouped = groupSessions([
      session('review', { review }),
      session('ended review', { review, state: 'ended', createdAt: 1 }),
      session('done review', { review: { ...review, ended: 'merged' }, createdAt: 2 }),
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

const project = (id: string, createdAt = 0): Project => ({
  id,
  name: `Project ${id}`,
  summary: '',
  ownerId: 'owner',
  createdAt,
  updatedAt: createdAt,
});

describe('projects', () => {
  it('lists a session of a project only under that project', () => {
    const grouped = groupSessions(
      [session('plain'), session('member', { projectId: 'p1' })],
      [project('p1')],
    );
    expect(grouped.projects[0]!.active.map((group) => group.session.id)).toEqual(['member']);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['plain']);
  });

  it('lists the ended sessions of a project under its stopped sessions, the latest first', () => {
    const grouped = groupSessions(
      [
        session('old', { projectId: 'p1', state: 'ended', endedAt: 1 }),
        session('new', { projectId: 'p1', state: 'ended', endedAt: 2 }),
      ],
      [project('p1')],
    );
    expect(grouped.projects[0]!.stopped.map((s) => s.id)).toEqual(['new', 'old']);
    expect(grouped.projects[0]!.active).toEqual([]);
    expect(grouped.ended).toEqual([]);
    expect(grouped.done).toEqual([]);
  });

  it('lists the done sessions of a project, open or ended, only in its done group, the latest first', () => {
    const grouped = groupSessions(
      [
        session('ended', { projectId: 'p1', state: 'ended', endedAt: 9, done: doneReport() }),
        session('open', { projectId: 'p1', done: { ...doneReport(), at: 2 } }),
        session('elsewhere', { projectId: 'p2', done: doneReport() }),
      ],
      [project('p1', 1), project('p2', 2)],
    );
    expect(grouped.projects[0]).toMatchObject({ active: [], stopped: [] });
    expect(grouped.projects[0]!.done.map((s) => s.id)).toEqual(['open', 'ended']);
    expect(grouped.projects[1]!.done.map((s) => s.id)).toEqual(['elsewhere']);
    expect(grouped.done).toEqual([]);
    expect(navigationOrder(grouped)).toEqual([]);
  });

  it('stops a done session of a project once the owner cleared it', () => {
    const grouped = groupSessions(
      [
        session('cleared', {
          projectId: 'p1',
          state: 'ended',
          endedAt: 2,
          done: { ...doneReport(), clearedAt: 3 },
        }),
      ],
      [project('p1')],
    );
    expect(grouped.projects[0]!.done).toEqual([]);
    expect(grouped.projects[0]!.stopped.map((s) => s.id)).toEqual(['cleared']);
  });

  it('keeps a done session under an active session of the same project, and not of another', () => {
    const grouped = groupSessions(
      [
        session('parent', { projectId: 'p1' }),
        session('same', { projectId: 'p1', parentId: 'parent', done: doneReport() }),
        session('other', { projectId: 'p2', parentId: 'parent', done: doneReport() }),
      ],
      [project('p1', 1), project('p2', 2)],
    );
    expect(grouped.projects[0]!.active[0]!.children.map((s) => s.id)).toEqual(['same']);
    expect(grouped.projects[0]!.done).toEqual([]);
    expect(grouped.projects[1]!.done.map((s) => s.id)).toEqual(['other']);
  });

  it('keeps a session whose project is not known among the other sessions', () => {
    const grouped = groupSessions([session('lost', { projectId: 'gone' })], [project('p1')]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['lost']);
    expect(grouped.projects[0]!.active).toEqual([]);
  });

  it('keeps a review session with a project under reviews', () => {
    const grouped = groupSessions(
      [
        session('r', {
          projectId: 'p1',
          review: { slug: 'acme/api', number: 1, title: 'Fix', author: 'sam' },
        }),
      ],
      [project('p1')],
    );
    expect(grouped.reviews.active.map((s) => s.id)).toEqual(['r']);
    expect(grouped.projects[0]!.active).toEqual([]);
  });

  it('lists every project in the order it was made, also one without sessions', () => {
    const grouped = groupSessions([], [project('late', 2), project('early', 1)]);
    expect(grouped.projects.map((group) => group.project.id)).toEqual(['early', 'late']);
  });

  it('nests a child under its parent in the same project, and stands a child outside it alone', () => {
    const grouped = groupSessions(
      [
        session('parent', { projectId: 'p1' }),
        session('inside', { projectId: 'p1', parentId: 'parent' }),
        session('outside', { parentId: 'parent' }),
      ],
      [project('p1')],
    );
    expect(grouped.projects[0]!.active).toEqual([
      {
        session: expect.objectContaining({ id: 'parent' }),
        children: [expect.objectContaining({ id: 'inside' })],
      },
    ]);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['outside']);
  });

  it('treats a session without a project, null or missing, as a plain session', () => {
    const grouped = groupSessions([session('a', { projectId: null }), session('b')], []);
    expect(grouped.active.map((group) => group.session.id)).toEqual(['a', 'b']);
    expect(grouped.projects).toEqual([]);
  });

  it('visits the open projects first, then the other sessions, and skips a folded project', () => {
    const grouped = groupSessions(
      [
        session('plain', { createdAt: 0 }),
        session('a', { projectId: 'p1', createdAt: 1 }),
        session('b', { projectId: 'p2', createdAt: 2 }),
        session('stopped', { projectId: 'p1', state: 'ended', endedAt: 3 }),
      ],
      [project('p1', 1), project('p2', 2)],
    );
    expect(navigationOrder(grouped)).toEqual(['a', 'b', 'plain']);
    expect(navigationOrder(grouped, (projectId) => projectId === 'p1')).toEqual(['b', 'plain']);
  });
});

function doneReport() {
  return { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
}

describe('needsYouOrder', () => {
  it('visits each session with questions once, even while working or after a turn ends', () => {
    const pendingQuestions = [pendingQuestion(), pendingQuestion({ id: 'item:1' })];
    const grouped = groupSessions([
      session('a', { state: 'working', pendingQuestions }),
      session('b', { state: 'needs_you', pendingQuestions }),
      session('c', {
        state: 'idle',
        done: { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null },
        pendingQuestions,
      }),
    ]);
    expect(needsYouOrder(grouped)).toEqual(['a', 'b', 'c']);
  });

  const project = {
    id: 'p1',
    name: 'Export',
    summary: '',
    ownerId: 'owner',
    createdAt: 1,
    updatedAt: 1,
  };
  const review = { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' };

  it('lists the sessions that need the owner in the order of the sidebar', () => {
    const asks = { state: 'needs_you' } as const;
    const grouped = groupSessions(
      [
        session('review', { ...asks, review }),
        session('stopped review', {
          state: 'ended',
          createdAt: 1,
          review: { ...review, turn: 'stopped' },
        }),
        session('working', { state: 'working' }),
        session('parent', { createdAt: 1 }),
        session('child', { ...asks, parentId: 'parent' }),
        session('plain', { ...asks, createdAt: 2 }),
        session('in project', { ...asks, projectId: 'p1', createdAt: 9 }),
      ],
      [project],
    );
    expect(needsYouOrder(grouped)).toEqual([
      'in project',
      'child',
      'plain',
      'review',
      'stopped review',
    ]);
  });

  it('is empty when no session needs the owner', () => {
    expect(needsYouOrder(groupSessions([session('a'), session('b', { state: 'ended' })]))).toEqual(
      [],
    );
  });
});

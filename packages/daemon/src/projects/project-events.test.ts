import { describe, expect, it } from 'vitest';
import {
  applyEvent,
  type ProjectEvent,
  type ProjectEventBody,
  type ProjectState,
} from './project-events.ts';

let seq = 0;
/** The next event of project p1. Its time is 10 plus its seq unless `at` is given. */
function event(body: ProjectEventBody, at?: number): ProjectEvent {
  seq += 1;
  return { projectId: 'p1', seq, at: at ?? 10 + seq, memberId: 'm1', sessionId: null, body };
}

function fold(...bodies: ProjectEventBody[]): ProjectState | null {
  seq = 0;
  return bodies.reduce<ProjectState | null>((state, body) => applyEvent(state, event(body)), null);
}

const made: ProjectEventBody = { kind: 'project.made', name: 'Export', ownerId: 'm1' };

function add(id: string, after: string | null, sessionId: string | null = null): ProjectEventBody {
  return {
    kind: 'plan.changed',
    changes: [{ kind: 'add', id, title: id.toUpperCase(), after, sessionId }],
    reason: null,
    touches: [],
  };
}

function change(
  ...changes: Extract<ProjectEventBody, { kind: 'plan.changed' }>['changes']
): ProjectEventBody {
  return { kind: 'plan.changed', changes, reason: null, touches: [] };
}

const ids = (state: ProjectState | null) => state?.steps.map((step) => step.id);

describe('applyEvent', () => {
  it('makes a project with an empty plan from project.made', () => {
    expect(fold(made)).toEqual({
      project: {
        id: 'p1',
        name: 'Export',
        summary: '',
        ownerId: 'm1',
        createdAt: 11,
        updatedAt: 11,
      },
      steps: [],
      sessionIds: [],
      repositories: [],
    });
  });

  it('leaves the state null for any other event before project.made', () => {
    expect(fold({ kind: 'session.joined', sessionId: 'a' })).toBeNull();
  });

  it('keeps the first project.made', () => {
    const state = fold(made, { kind: 'project.made', name: 'Other', ownerId: 'm2' });
    expect(state?.project).toMatchObject({ name: 'Export', ownerId: 'm1', updatedAt: 11 });
  });

  it('gives the project its new name and keeps the rest', () => {
    const before = fold(made, add('a', null))!;
    const after = applyEvent(before, event({ kind: 'project.renamed', name: 'Backup' }, 50));
    expect(after).toEqual({
      ...before,
      project: { ...before.project, name: 'Backup', updatedAt: 50 },
    });
  });

  it('puts an added step after the step it names, or first for null', () => {
    expect(ids(fold(made, add('a', null), add('b', 'a'), add('c', null), add('d', 'a')))).toEqual([
      'c',
      'a',
      'd',
      'b',
    ]);
  });

  it('gives an added step the state next, its session and no links', () => {
    expect(fold(made, add('a', null, 's1'))?.steps).toEqual([
      { id: 'a', title: 'A', state: 'next', sessionId: 's1', links: [] },
    ]);
  });

  it('leaves the steps in the expected order after add, move and remove', () => {
    const state = fold(
      made,
      add('a', null),
      add('b', 'a'),
      add('c', 'b'),
      change({ kind: 'move', stepId: 'c', after: null }),
      change({ kind: 'move', stepId: 'a', after: 'b' }),
      change({ kind: 'remove', stepId: 'b' }),
    );
    expect(ids(state)).toEqual(['c', 'a']);
  });

  it('leaves a step that moves after itself where it is', () => {
    const state = fold(
      made,
      add('a', null),
      add('b', 'a'),
      change({ kind: 'move', stepId: 'a', after: 'a' }),
    );
    expect(ids(state)).toEqual(['a', 'b']);
  });

  it('applies the changes of one event in order', () => {
    const state = fold(
      made,
      change(
        { kind: 'summary', text: 'CSV export' },
        { kind: 'add', id: 'a', title: 'Parser', after: null, sessionId: null },
        { kind: 'rename', stepId: 'a', title: 'CSV parser' },
        { kind: 'assign', stepId: 'a', sessionId: 's1' },
      ),
    );
    expect(state?.project.summary).toBe('CSV export');
    expect(state?.steps).toEqual([
      { id: 'a', title: 'CSV parser', state: 'next', sessionId: 's1', links: [] },
    ]);
    expect(state?.project.updatedAt).toBe(12);
  });

  it('skips a change that names a missing step and applies the others', () => {
    const state = fold(
      made,
      add('a', null),
      change(
        { kind: 'rename', stepId: 'gone', title: 'X' },
        { kind: 'rename', stepId: 'a', title: 'Y' },
      ),
    );
    expect(state?.steps.map((step) => step.title)).toEqual(['Y']);
  });

  it('puts a step after a missing step last', () => {
    expect(ids(fold(made, add('a', null), add('b', 'gone')))).toEqual(['a', 'b']);
  });

  it('sets the state and links of a step from step.reported', () => {
    const links = [{ kind: 'pr' as const, url: 'https://github.com/acme/w/pull/3', number: 3 }];
    const state = fold(made, add('a', null, 's1'), {
      kind: 'step.reported',
      stepId: 'a',
      state: 'doing',
      links,
    });
    expect(state?.steps[0]).toMatchObject({ state: 'doing', links, sessionId: 's1' });
  });

  it('adds a session once, in join order', () => {
    const state = fold(
      made,
      { kind: 'session.joined', sessionId: 'b' },
      { kind: 'session.joined', sessionId: 'a' },
      { kind: 'session.joined', sessionId: 'b' },
    );
    expect(state?.sessionIds).toEqual(['b', 'a']);
  });

  it('frees the steps of a session that leaves, and keeps their state', () => {
    const state = fold(
      made,
      { kind: 'session.joined', sessionId: 'a' },
      add('x', null, 'a'),
      { kind: 'step.reported', stepId: 'x', state: 'doing', links: [] },
      { kind: 'session.left', sessionId: 'a' },
    );
    expect(state?.sessionIds).toEqual([]);
    expect(state?.steps[0]).toMatchObject({ state: 'doing', sessionId: null });
  });

  it('adds a repository once per path', () => {
    const state = fold(
      made,
      { kind: 'repository.added', name: 'widgets', path: '/src/widgets' },
      { kind: 'repository.added', name: 'widgets', path: '/src/widgets' },
    );
    expect(state?.repositories).toEqual([{ name: 'widgets', path: '/src/widgets' }]);
  });

  it('drops only the stale git folder when the checkout is already listed', () => {
    const state = fold(
      made,
      { kind: 'repository.added', name: 'app', path: '/app' },
      { kind: 'repository.added', name: 'old', path: '/app/.git/modules/old' },
      { kind: 'repository.added', name: 'lib', path: '/app/lib' },
      {
        kind: 'repository.added',
        name: 'lib',
        path: '/app/lib',
        replaces: '/app/.git/modules/old',
      },
    );
    expect(state?.repositories).toEqual([
      { name: 'app', path: '/app' },
      { name: 'lib', path: '/app/lib' },
    ]);
  });

  it('leaves the state unchanged for an event of a kind it does not know', () => {
    const before = fold(made, add('a', null));
    const unknown = { kind: 'decision.accepted', choice: 2 } as unknown as ProjectEventBody;
    expect(applyEvent(before, event(unknown, 99))).toEqual(before);
  });

  it('does not change the state it gets', () => {
    const before = fold(made, add('a', null));
    const copy = structuredClone(before);
    applyEvent(before, event(change({ kind: 'rename', stepId: 'a', title: 'Z' })));
    applyEvent(before, event({ kind: 'session.joined', sessionId: 'x' }));
    expect(before).toEqual(copy);
  });
});

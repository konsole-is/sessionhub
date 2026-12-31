import type { PlanChange } from '@sessionhub/protocol';
import { describe, expect, it } from 'vitest';
import type { ProjectState } from './project-events.ts';
import { decide, type Actor, type ProjectRequest } from './project-rules.ts';

/** Project p1 of member m1 with sessions a, b and c. Step x is held by b, step y is free. */
const state: ProjectState = {
  project: { id: 'p1', name: 'Export', summary: '', ownerId: 'm1', createdAt: 1, updatedAt: 1 },
  steps: [
    { id: 'x', title: 'Export command', state: 'doing', sessionId: 'b', links: [] },
    { id: 'y', title: 'Docs', state: 'next', sessionId: null, links: [] },
  ],
  sessionIds: ['a', 'b', 'c'],
  repositories: [],
};

function actor(sessionId: string | null, patch: Partial<Actor> = {}): Actor {
  return { memberId: 'm1', sessionId, confirmed: [], ...patch };
}

function plan(...changes: PlanChange[]): ProjectRequest {
  return { kind: 'changePlan', changes, reason: null, touches: [] };
}

const rename: PlanChange = { kind: 'rename', stepId: 'x', title: 'Export' };

describe('decide', () => {
  it('refuses a member that does not own the project', () => {
    expect(
      decide(state, plan({ kind: 'summary', text: 'S' }), actor(null, { memberId: 'm2' })),
    ).toMatchObject({ kind: 'refuse', code: 'not_owner' });
    expect(
      decide(state, { kind: 'joinSession', sessionId: 'd' }, actor(null, { memberId: 'm2' })),
    ).toMatchObject({ kind: 'refuse', code: 'not_owner' });
  });

  it.each<PlanChange>([
    { kind: 'rename', stepId: 'gone', title: 'T' },
    { kind: 'move', stepId: 'gone', after: null },
    { kind: 'move', stepId: 'y', after: 'gone' },
    { kind: 'assign', stepId: 'gone', sessionId: null },
    { kind: 'remove', stepId: 'gone' },
    { kind: 'add', title: 'T', after: 'gone', sessionId: null },
  ])('refuses a $kind that names a step that does not exist', (change) => {
    expect(decide(state, plan(change), actor(null))).toMatchObject({
      kind: 'refuse',
      code: 'unknown_step',
    });
  });

  it('refuses a change to a step that an earlier change of the request removed', () => {
    expect(
      decide(
        state,
        plan({ kind: 'remove', stepId: 'y' }, { kind: 'rename', stepId: 'y', title: 'T' }),
        actor(null),
      ),
    ).toMatchObject({ kind: 'refuse', code: 'unknown_step' });
  });

  it.each<PlanChange>([
    { kind: 'assign', stepId: 'y', sessionId: 'outside' },
    { kind: 'add', title: 'T', after: null, sessionId: 'outside' },
  ])('refuses a $kind to a session outside the project', (change) => {
    expect(decide(state, plan(change), actor(null))).toMatchObject({
      kind: 'refuse',
      code: 'not_in_project',
    });
  });

  it('stops a rename of a step held by b, asked by a', () => {
    expect(decide(state, plan(rename), actor('a'))).toEqual({ kind: 'stop', stepIds: ['x'] });
  });

  it('stops a change of a held step that the app asks', () => {
    expect(decide(state, plan(rename), actor(null))).toEqual({ kind: 'stop', stepIds: ['x'] });
  });

  it('allows the rename once the owner confirmed the step with b as its holder', () => {
    expect(
      decide(state, plan(rename), actor('a', { confirmed: [{ stepId: 'x', sessionId: 'b' }] })),
    ).toEqual({ kind: 'allow' });
  });

  it('stops the rename again when the owner confirmed the step with another holder', () => {
    expect(
      decide(state, plan(rename), actor('a', { confirmed: [{ stepId: 'x', sessionId: 'c' }] })),
    ).toEqual({ kind: 'stop', stepIds: ['x'] });
  });

  it('allows the rename asked by b, which holds the step', () => {
    expect(decide(state, plan(rename), actor('b'))).toEqual({ kind: 'allow' });
  });

  it.each<PlanChange>([
    { kind: 'move', stepId: 'x', after: 'y' },
    { kind: 'assign', stepId: 'x', sessionId: 'a' },
    { kind: 'remove', stepId: 'x' },
  ])('stops a $kind of a step held by another session', (change) => {
    expect(decide(state, plan(change), actor('a'))).toEqual({ kind: 'stop', stepIds: ['x'] });
  });

  it.each<PlanChange>([
    rename,
    { kind: 'assign', stepId: 'x', sessionId: 'a' },
    { kind: 'remove', stepId: 'x' },
  ])('allows a $kind of a step whose session is archived', (change) => {
    const archived = { ...state, sessionIds: ['a', 'c'], archivedSessionIds: ['b'] };
    expect(decide(archived, plan(change), actor('a'))).toEqual({ kind: 'allow' });
  });

  it('names each stopped step once', () => {
    expect(
      decide(state, plan(rename, { kind: 'move', stepId: 'x', after: 'y' }), actor('a')),
    ).toEqual({ kind: 'stop', stepIds: ['x'] });
  });

  it('refuses before it stops when one change of the request is refused', () => {
    expect(
      decide(state, plan(rename, { kind: 'remove', stepId: 'gone' }), actor('a')),
    ).toMatchObject({ kind: 'refuse', code: 'unknown_step' });
  });

  it.each<PlanChange>([
    { kind: 'move', stepId: 'y', after: null },
    { kind: 'move', stepId: 'y', after: 'x' },
    { kind: 'rename', stepId: 'y', title: 'Guide' },
    { kind: 'assign', stepId: 'y', sessionId: 'a' },
    { kind: 'remove', stepId: 'y' },
    { kind: 'add', title: 'Tests', after: 'x', sessionId: 'c' },
    { kind: 'add', title: 'Tests', after: null, sessionId: null },
    { kind: 'summary', text: 'CSV export' },
  ])('allows a $kind that touches no held step', (change) => {
    expect(decide(state, plan(change), actor('a'))).toEqual({ kind: 'allow' });
  });

  it('allows a session to report the step it holds', () => {
    const report: ProjectRequest = { kind: 'reportStep', stepId: 'x', state: 'done', links: [] };
    expect(decide(state, report, actor('b'))).toEqual({ kind: 'allow' });
  });

  it.each([
    ['another session', 'a', 'x'],
    ['the app', null, 'x'],
    ['a session, for a free step', 'a', 'y'],
  ])('refuses a step report from %s with held', (_name, sessionId, stepId) => {
    const report: ProjectRequest = { kind: 'reportStep', stepId, state: 'done', links: [] };
    expect(decide(state, report, actor(sessionId))).toMatchObject({ kind: 'refuse', code: 'held' });
  });

  it('refuses a report of a step that does not exist', () => {
    const report: ProjectRequest = { kind: 'reportStep', stepId: 'gone', state: 'done', links: [] };
    expect(decide(state, report, actor('b'))).toMatchObject({
      kind: 'refuse',
      code: 'unknown_step',
    });
  });

  it.each<ProjectRequest>([
    { kind: 'joinSession', sessionId: 'd' },
    { kind: 'leaveSession', sessionId: 'b' },
    { kind: 'addRepository', name: 'widgets', path: '/src/widgets' },
  ])('allows $kind', (request) => {
    expect(decide(state, request, actor(null))).toEqual({ kind: 'allow' });
  });
});

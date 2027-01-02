import { beforeEach, describe, expect, it } from 'vitest';
import type { Phase } from '@sessionhub/protocol';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { Store } from '../store/store.ts';
import type { Identity } from './identity.ts';
import { ProjectService } from './project-service.ts';
import { linkPhases } from './step-links.ts';

const identity: Identity = { memberId: 'm1', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' };
const app = { sessionId: null, confirmed: [] };
const pr = { kind: 'pr' as const, url: 'https://github.com/acme/app/pull/5', number: 5 };
const doc = { kind: 'file' as const, path: 'docs/export.md' };

describe('linkPhases', () => {
  let store: Store;
  let projects: ProjectService;
  let projectId: string;

  beforeEach(() => {
    store = memoryStore();
    projects = new ProjectService({
      store,
      identity,
      sessions: {} as SessionService,
      notify: () => {},
    });
    for (const [id, title] of [
      ['a', 'Plan (Ana)'],
      ['b', 'Export (Sam)'],
      ['x', 'Elsewhere'],
    ] as const)
      store.insertSession(sessionRecord({ id, title }));
    projectId = projects.create({ name: 'Export' }).id;
    for (const sessionId of ['a', 'b'])
      projects.request(projectId, { kind: 'joinSession', sessionId }, app);
  });

  function addStep(title: string, sessionId: string | null): string {
    projects.request(
      projectId,
      {
        kind: 'changePlan',
        changes: [{ kind: 'add', title, after: null, sessionId }],
        reason: null,
        touches: [],
      },
      app,
    );
    return step(title).id;
  }

  const step = (title: string) => projects.get(projectId).steps.find((s) => s.title === title)!;
  const link = (sessionId: string, phases: Phase[]) =>
    linkPhases(projects, store, store.getSession(sessionId)!, phases);
  const kinds = () => store.projectEvents(projectId).map((event) => event.body.kind);

  it('gives a free step to the session that links a doing phase to it', () => {
    const stepId = addStep('Parser', null);
    const result = link('a', [{ title: 'Write parser', state: 'doing', stepId, links: [pr] }]);
    expect(result.refused).toEqual([]);
    expect(result.phases[0]!.stepId).toBe(stepId);
    expect(step('Parser')).toMatchObject({ sessionId: 'a', state: 'doing', links: [pr] });
  });

  it('gives the done step of an archived session to the session that links it', async () => {
    const stepId = addStep('Parser', 'b');
    link('b', [{ title: 'Write parser', state: 'done', stepId }]);
    await projects.sessionArchived('b');
    expect(step('Parser')).toMatchObject({ sessionId: 'b', state: 'done' });
    const result = link('a', [{ title: 'Fix parser', state: 'doing', stepId }]);
    expect(result.refused).toEqual([]);
    expect(step('Parser')).toMatchObject({ sessionId: 'a', state: 'doing' });
  });

  it('keeps an archived session from changing or taking steps while still a project member', () => {
    const held = addStep('Parser', 'a');
    const free = addStep('Tests', null);
    link('a', [{ title: 'Parse', state: 'done', stepId: held, links: [pr] }]);
    store.updateSession('a', { state: 'archived' });
    const before = projects.get(projectId).steps;
    const result = link('a', [
      { title: 'Parse', state: 'doing', stepId: held },
      { title: 'Test', state: 'doing', stepId: free },
    ]);
    expect(projects.get(projectId).steps).toEqual(before);
    expect(result.phases.map(({ stepId }) => stepId)).toEqual([held, undefined]);
    expect(result.refused).toEqual([expect.stringContaining(free)]);
  });

  it("refuses a link to another session's step and leaves the step as it was", () => {
    const stepId = addStep('Export command', 'b');
    const before = step('Export command');
    const events = kinds();
    const result = link('a', [{ title: 'Help b', state: 'doing', stepId }]);
    expect(result.refused).toEqual([
      'Step "Export command" belongs to Export (Sam). Ask for it with propose_plan_change.',
    ]);
    expect(result.phases[0]!.stepId).toBeUndefined();
    expect(step('Export command')).toEqual(before);
    expect(kinds()).toEqual(events);
  });

  it('lets the first of two sessions take a free step, and refuses the second', () => {
    const stepId = addStep('Parser', null);
    expect(link('a', [{ title: 'Parse', state: 'doing', stepId }]).refused).toEqual([]);
    expect(link('b', [{ title: 'Parse too', state: 'doing', stepId }]).refused).toEqual([
      'Step "Parser" belongs to Plan (Ana). Ask for it with propose_plan_change.',
    ]);
    expect(step('Parser').sessionId).toBe('a');
    const assigns = store
      .projectEvents(projectId)
      .flatMap((event) => (event.body.kind === 'plan.changed' ? event.body.changes : []))
      .filter((change) => change.kind === 'assign');
    expect(assigns).toHaveLength(1);
  });

  it('keeps the step with the session when a later report leaves out its step id', () => {
    const stepId = addStep('Parser', null);
    link('a', [{ title: 'Parse', state: 'doing', stepId }]);
    const events = kinds();
    expect(link('a', [{ title: 'Parse', state: 'done' }]).refused).toEqual([]);
    expect(step('Parser')).toMatchObject({ sessionId: 'a', state: 'doing' });
    expect(kinds()).toEqual(events);
  });

  it('gives the step the state doing when one linked phase is done and one is doing', () => {
    const stepId = addStep('Parser', 'a');
    link('a', [
      { title: 'Lexer', state: 'done', stepId, links: [pr] },
      { title: 'Grammar', state: 'next', items: [{ title: 'Rules', state: 'doing', stepId }] },
    ]);
    expect(step('Parser')).toMatchObject({ state: 'doing', links: [pr] });
  });

  it('follows the linked phases from waiting to done, with the union of their links', () => {
    const stepId = addStep('Parser', 'a');
    link('a', [
      { title: 'Lexer', state: 'done', stepId, links: [pr] },
      { title: 'Grammar', state: 'waiting', stepId, links: [pr, doc] },
    ]);
    expect(step('Parser')).toMatchObject({ state: 'waiting', links: [pr, doc] });
    link('a', [
      { title: 'Lexer', state: 'done', stepId },
      { title: 'Grammar', state: 'done', stepId },
    ]);
    expect(step('Parser').state).toBe('done');
    link('a', [
      { title: 'Lexer', state: 'done', stepId },
      { title: 'Grammar', state: 'next', stepId },
    ]);
    expect(step('Parser').state).toBe('next');
  });

  it('appends no report when the state and the links of the step stay the same', () => {
    const stepId = addStep('Parser', 'a');
    link('a', [{ title: 'Parse', state: 'doing', stepId }]);
    const events = kinds();
    link('a', [{ title: 'Parse', state: 'doing', stepId, note: 'Halfway' }]);
    expect(kinds()).toEqual(events);
  });

  function publishParser() {
    const stepId = addStep('Parser', null);
    projects.review(projectId, {
      kind: 'publish',
      requestId: 'initial',
      summary: 'Export',
      steps: [],
      phases: [],
      sections: [{ id: 'api', title: 'API', body: 'Parse input', notes: '', global: true }],
      links: [],
    });
    expect(store.projectDesign(projectId)?.phases[0]?.stepIds).toEqual([stepId]);
    return stepId;
  }

  it('keeps the saved design untouched when a session claims a step and reports progress', () => {
    const stepId = publishParser();
    let writes = 0;
    store.db.function('record_design_write', () => ++writes);
    for (const action of ['INSERT', 'UPDATE'])
      store.db.exec(`CREATE TEMP TRIGGER count_design_${action} AFTER ${action} ON project_designs
        BEGIN SELECT record_design_write(); END`);

    link('a', [{ title: 'Parse', state: 'doing', stepId }]);
    link('a', [{ title: 'Parse', state: 'doing', stepId, links: [pr] }]);
    link('a', [{ title: 'Parse', state: 'done', stepId, links: [pr] }]);
    expect(step('Parser')).toMatchObject({ sessionId: 'a', state: 'done', links: [pr] });
    expect(writes).toBe(0);
  });

  it('lets two sessions hold steps of one phase, and leaves its other steps free', () => {
    const parser = publishParser();
    const tests = addStep('Tests', null);
    const docs = addStep('Docs', null);
    expect(store.projectDesign(projectId)?.phases[0]?.stepIds).toEqual([docs, tests, parser]);

    expect(link('a', [{ title: 'Parse', state: 'doing', stepId: parser }]).refused).toEqual([]);
    expect(link('b', [{ title: 'Test', state: 'doing', stepId: tests }]).refused).toEqual([]);

    expect(step('Parser').sessionId).toBe('a');
    expect(step('Tests').sessionId).toBe('b');
    expect(step('Docs')).toMatchObject({ sessionId: null, state: 'next' });
  });

  it('saves a change in phase membership and restores it from the log', () => {
    const parser = publishParser();
    const tests = addStep('Tests', 'b');
    const design = store.projectDesign(projectId);
    expect(design?.phases[0]?.stepIds).toEqual([tests, parser]);
    projects.rebuild(projectId);
    expect(store.projectDesign(projectId)).toEqual(design);
  });

  it('refuses a step id that the plan does not hold', () => {
    const result = link('a', [{ title: 'Parse', state: 'doing', stepId: 'gone' }]);
    expect(result.refused).toEqual([
      'The plan has no step gone. Call read_project for the step ids.',
    ]);
    expect(result.phases[0]!.stepId).toBeUndefined();
  });

  it('drops the step ids of a session outside a project, with one line', () => {
    const result = link('x', [
      {
        title: 'Parse',
        state: 'doing',
        stepId: 's1',
        items: [{ title: 'A', state: 'next', stepId: 's2' }],
      },
    ]);
    expect(result.refused).toEqual([
      'This session is not in a project, so sessionhub left out each step_id.',
    ]);
    expect(result.phases[0]).toEqual({
      title: 'Parse',
      state: 'doing',
      items: [{ title: 'A', state: 'next' }],
    });
  });

  it('changes nothing for phases without a step id', () => {
    const events = kinds();
    const phases: Phase[] = [{ title: 'Parse', state: 'doing' }];
    expect(link('x', phases)).toEqual({ phases, refused: [] });
    expect(link('a', phases)).toEqual({ phases, refused: [] });
    expect(kinds()).toEqual(events);
  });
});

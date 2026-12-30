import { beforeEach, describe, expect, it } from 'vitest';
import {
  autopilotRepository,
  isReadyForAutopilot,
  isReadyStep,
  openWaits,
  type PlanChange,
  type ProjectStep,
  type StepWait,
} from '@sessionhub/protocol';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { Store } from '../store/store.ts';
import type { Identity } from './identity.ts';
import { ProjectService } from './project-service.ts';

const identity: Identity = {
  memberId: 'm1',
  deviceSeed: Buffer.alloc(32),
  devicePublicKey: '00',
};

describe('waits and recommendations of a plan', () => {
  let store: Store;
  let service: ProjectService;
  let projectId: string;
  /** The ids of the free steps, by title. "Command" is the one that session b holds. */
  let ids: Record<'Parser' | 'Command' | 'Docs' | 'Tour', string>;

  beforeEach(() => {
    store = memoryStore();
    service = new ProjectService({
      store,
      identity,
      sessions: {
        sendToAgent: () => true,
        refreshAgents: async () => {},
      } as unknown as SessionService,
      notify: () => {},
    });
    projectId = service.create({ name: 'Export' }).id;
    for (const id of ['a', 'b']) {
      store.insertSession(sessionRecord({ id }));
      service.request(
        projectId,
        { kind: 'joinSession', sessionId: id },
        { sessionId: null, confirmed: [] },
      );
    }
    plan(
      ...['Tour', 'Docs', 'Command', 'Parser'].map((title): PlanChange => ({
        kind: 'add',
        title,
        after: null,
        sessionId: title === 'Command' ? 'b' : null,
      })),
    );
    ids = Object.fromEntries(
      service.get(projectId).steps.map((step) => [step.title, step.id]),
    ) as typeof ids;
  });

  function planBy(sessionId: string | undefined, ...changes: PlanChange[]) {
    return service.changePlan({ projectId, changes, ...(sessionId ? { sessionId } : {}) });
  }
  const plan = (...changes: PlanChange[]) => planBy(undefined, ...changes);
  const wait = (step: keyof typeof ids, on: keyof typeof ids, reason = 'It needs it') =>
    ({ kind: 'wait', stepId: ids[step], on: ids[on], reason }) as const;
  const unwait = (step: keyof typeof ids, on: keyof typeof ids) =>
    ({ kind: 'unwait', stepId: ids[step], on: ids[on] }) as const;
  const recommend = (...steps: (keyof typeof ids)[]) =>
    ({ kind: 'recommend', stepIds: steps.map((step) => ids[step]), reason: 'One change' }) as const;
  const stepOf = (title: keyof typeof ids): ProjectStep =>
    service.get(projectId).steps.find((step) => step.id === ids[title])!;
  const waitsOf = (title: keyof typeof ids): StepWait[] => stepOf(title).waits ?? [];
  const recommended = () => service.get(projectId).recommended!.map((one) => one.stepIds);

  const declaration = (
    step: keyof typeof ids,
    waitsFor: string[],
    repository: string | null = null,
  ) => ({ kind: 'declare', stepId: ids[step], waitsFor, repository }) as const;
  const addRepository = (path: string, replaces?: string) =>
    service.request(
      projectId,
      { kind: 'addRepository', name: 'export', path, replaces },
      { sessionId: null, confirmed: [] },
    );
  const ready = (step: keyof typeof ids) =>
    isReadyForAutopilot(stepOf(step), service.get(projectId).steps);
  const destination = () =>
    autopilotRepository(stepOf('Docs'), service.get(projectId).repositories)?.path;

  it('keeps undeclared steps available for manual starts and replays explicit independence', () => {
    expect(stepOf('Docs').dependenciesDeclared).toBeUndefined();
    expect(isReadyStep(stepOf('Docs'), service.get(projectId).steps)).toBe(true);
    expect(ready('Docs')).toBe(false);
    planBy('a', declaration('Docs', []));
    service.rebuild(projectId);
    expect(stepOf('Docs').dependenciesDeclared).toBe(true);
    expect(ready('Docs')).toBe(true);
    expect(ready('Parser')).toBe(false);
  });

  it('requires all declared waits to be done, even across phases', () => {
    publishPhases();
    planBy('b', declaration('Command', []));
    expect(ready('Command')).toBe(false);
    plan(wait('Tour', 'Command'), declaration('Tour', [ids.Command]));
    expect(ready('Tour')).toBe(false);
    expect(isReadyForAutopilot(stepOf('Tour'), [stepOf('Tour')])).toBe(false);
    service.request(
      projectId,
      { kind: 'reportStep', stepId: ids.Command, state: 'done', links: [] },
      { sessionId: 'b', confirmed: [] },
    );
    expect(ready('Tour')).toBe(true);
    expect(() => plan(declaration('Tour', []))).toThrow(/wait/i);
  });

  it('accepts the complete set in any order and keeps reasons and recommendations on replay', () => {
    addRepository('/a/export');
    planBy('a', wait('Tour', 'Docs'), wait('Tour', 'Parser'), recommend('Docs', 'Tour'));
    const waits = waitsOf('Tour');
    plan(declaration('Tour', [ids.Parser, ids.Docs], '/a/export'));
    service.rebuild(projectId);
    expect(stepOf('Tour')).toMatchObject({
      dependenciesDeclared: true,
      repository: '/a/export',
      waits,
    });
    expect(recommended()).toEqual([[ids.Docs, ids.Tour]]);
  });

  it('refuses incomplete, extra, duplicate or stale waits without changing the plan', () => {
    plan(wait('Docs', 'Parser'), wait('Docs', 'Tour'));
    const view = service.get(projectId);
    for (const waitsFor of [
      [ids.Parser],
      [ids.Parser, ids.Tour, ids.Command],
      [ids.Parser, ids.Parser],
      [ids.Parser, ids.Command],
      [ids.Parser, 'gone'],
    ]) {
      expect(() =>
        plan({ kind: 'summary', text: 'Changed' }, declaration('Docs', waitsFor)),
      ).toThrow(/wait|step/i);
      expect(service.get(projectId)).toEqual(view);
    }
  });

  it('rejects a malformed declaration at the project request boundary', () => {
    const change = declaration('Docs', []);
    for (const fields of [
      { stepId: undefined },
      { waitsFor: null },
      { waitsFor: '' },
      { repository: undefined },
    ]) {
      expect(() => plan({ ...change, ...fields } as unknown as PlanChange)).toThrow(
        expect.objectContaining({ code: 'invalid' }),
      );
    }
    expect(stepOf('Docs').dependenciesDeclared).toBeUndefined();
  });

  it('invalidates a declaration only when a wait changes the set', () => {
    addRepository('/a/export');
    plan(declaration('Docs', [], '/a/export'), wait('Docs', 'Parser'));
    expect(stepOf('Docs').dependenciesDeclared).toBeUndefined();
    expect(stepOf('Docs').repository).toBe('/a/export');
    plan(declaration('Docs', [ids.Parser], '/a/export'), wait('Docs', 'Parser', 'New reason'));
    expect(stepOf('Docs').dependenciesDeclared).toBe(true);
    plan(unwait('Docs', 'Parser'));
    service.rebuild(projectId);
    expect(stepOf('Docs').dependenciesDeclared).toBeUndefined();
    expect(ready('Docs')).toBe(false);
  });

  it('invalidates dependents when a prerequisite is removed and accepts the new set', () => {
    plan(wait('Docs', 'Parser'), declaration('Docs', [ids.Parser]));
    plan(wait('Tour', 'Parser'), declaration('Tour', [ids.Parser]));
    plan({ kind: 'remove', stepId: ids.Parser }, declaration('Tour', []));
    expect(stepOf('Docs').dependenciesDeclared).toBeUndefined();
    expect(ready('Tour')).toBe(true);
  });

  it('requires an exact path with several repositories and never substitutes a stale path', () => {
    plan(declaration('Docs', []));
    expect(destination()).toBeUndefined();
    addRepository('/a/export');
    expect(destination()).toBe('/a/export');
    addRepository('/b/export');
    plan(declaration('Docs', []));
    expect(destination()).toBeUndefined();
    expect(() => plan(declaration('Docs', [], 'export'))).toThrow(/repository/i);
    plan(declaration('Docs', [], '/a/export'));
    expect(destination()).toBe('/a/export');
    addRepository('/b/export', '/a/export');
    expect(destination()).toBeUndefined();
    plan(declaration('Docs', []));
    expect(stepOf('Docs').repository).toBeUndefined();
    expect(destination()).toBe('/b/export');
  });

  it('requires the owner to approve a new destination for another session', async () => {
    addRepository('/a/export');
    addRepository('/b/export');
    planBy('b', declaration('Command', [], '/a/export'));
    const result = planBy('a', declaration('Command', [], '/b/export'));
    if (result.applied) throw new Error('expected a stop');
    expect(result.pending.touches.map((touch) => touch.stepId)).toEqual([ids.Command]);
    expect(stepOf('Command').repository).toBe('/a/export');
    await service.confirmChange(result.pending.id, 'Use the other repository');
    expect(stepOf('Command').repository).toBe('/b/export');
  });

  it('skips a pending declaration when the step gained a wait before approval', async () => {
    const result = planBy('a', declaration('Command', []));
    if (result.applied) throw new Error('expected a stop');
    planBy('b', wait('Command', 'Parser'));
    expect(await service.confirmChange(result.pending.id, 'Approved')).toEqual({
      applied: true,
      skipped: [expect.stringMatching(/Command.*wait/i)],
    });
    expect(waitsOf('Command')).toMatchObject([{ on: ids.Parser }]);
    expect(stepOf('Command').dependenciesDeclared).toBeUndefined();
  });

  it('skips a stale repository at approval and still applies the rest of the change', async () => {
    addRepository('/a/export');
    const result = planBy('a', declaration('Command', [], '/a/export'), {
      kind: 'summary',
      text: 'New export',
    });
    if (result.applied) throw new Error('expected a stop');
    addRepository('/b/export', '/a/export');
    expect(await service.confirmChange(result.pending.id, 'Approved')).toEqual({
      applied: true,
      skipped: [expect.stringMatching(/Command.*repository/i)],
    });
    expect(service.get(projectId).project.summary).toBe('New export');
    expect(stepOf('Command').dependenciesDeclared).toBeUndefined();
  });

  it('lands a wait on a step of another session at once, with the session that recorded it', () => {
    expect(planBy('a', wait('Command', 'Parser', 'The command calls the parser'))).toEqual({
      applied: true,
      skipped: [],
    });
    expect(waitsOf('Command')).toEqual([
      { on: ids.Parser, reason: 'The command calls the parser', by: 'a' },
    ]);
    expect(stepOf('Command').sessionId).toBe('b');
  });

  it('removes one wait and keeps the others of the step', () => {
    plan(wait('Tour', 'Parser'), wait('Tour', 'Docs'));
    planBy('a', unwait('Tour', 'Parser'));
    expect(waitsOf('Tour').map((one) => one.on)).toEqual([ids.Docs]);
  });

  it('replaces the reason of a wait that exists', () => {
    planBy('a', wait('Tour', 'Docs', 'Old'));
    planBy('b', wait('Tour', 'Docs', 'New'));
    expect(waitsOf('Tour')).toEqual([{ on: ids.Docs, reason: 'New', by: 'b' }]);
  });

  it('ends a wait when the other step is done, and opens it again with that step', () => {
    plan(wait('Tour', 'Command'));
    const report = (state: 'done' | 'doing') =>
      service.request(
        projectId,
        { kind: 'reportStep', stepId: ids.Command, state, links: [] },
        { sessionId: 'b', confirmed: [] },
      );
    const ready = () => isReadyStep(stepOf('Tour'), service.get(projectId).steps);
    expect(ready()).toBe(false);
    report('done');
    expect(ready()).toBe(true);
    expect(openWaits(stepOf('Tour'), service.get(projectId).steps)).toEqual([]);
    report('doing');
    expect(ready()).toBe(false);
  });

  it('refuses a wait that closes a circle, and names its steps', () => {
    plan(wait('Docs', 'Command'), wait('Command', 'Parser'));
    expect(() => plan(wait('Parser', 'Docs'))).toThrow(
      '"Parser" waits for "Docs" waits for "Command" waits for "Parser"',
    );
    expect(waitsOf('Parser')).toEqual([]);
  });

  it('refuses a circle that the changes of one call close together', () => {
    expect(() => plan(wait('Docs', 'Tour'), wait('Tour', 'Docs'))).toThrow(/closes a circle/);
    expect(waitsOf('Docs')).toEqual([]);
  });

  it('allows a wait back when the same call removes the wait that would close the circle', () => {
    plan(wait('Docs', 'Tour'));
    plan(unwait('Docs', 'Tour'), wait('Tour', 'Docs'));
    expect(waitsOf('Tour').map((one) => one.on)).toEqual([ids.Docs]);
  });

  it('refuses a wait of a step on itself', () => {
    expect(() => plan(wait('Docs', 'Docs'))).toThrow(/closes a circle/);
  });

  it('refuses a wait on or of a step that the plan does not hold', () => {
    for (const change of [
      { ...wait('Docs', 'Tour'), on: 'gone' },
      { ...wait('Docs', 'Tour'), stepId: 'gone' },
      { ...recommend('Docs'), stepIds: [ids.Docs, 'gone'] },
    ])
      expect(() => plan(change)).toThrow(expect.objectContaining({ code: 'unknown_step' }));
  });

  it('refuses to remove a wait or a recommendation that is not there', () => {
    expect(() => plan(unwait('Docs', 'Tour'))).toThrow('Step "Docs" does not wait for "Tour".');
    expect(() => plan({ kind: 'unrecommend', stepId: ids.Docs })).toThrow(
      'Step "Docs" is in no recommendation.',
    );
  });

  it('drops the waits on a removed step and its place in a recommendation', () => {
    plan(wait('Tour', 'Docs'), wait('Tour', 'Parser'), recommend('Docs', 'Tour'));
    plan({ kind: 'remove', stepId: ids.Docs });
    expect(waitsOf('Tour').map((one) => one.on)).toEqual([ids.Parser]);
    expect(recommended()).toEqual([[ids.Tour]]);
    plan({ kind: 'remove', stepId: ids.Tour });
    expect(recommended()).toEqual([]);
  });

  it('keeps the waits of a step that moves', () => {
    plan(wait('Tour', 'Docs'));
    plan({ kind: 'move', stepId: ids.Tour, after: null });
    expect(waitsOf('Tour').map((one) => one.on)).toEqual([ids.Docs]);
  });

  it('replaces each recommendation that shares a step with a new one', () => {
    plan(recommend('Parser'));
    plan(recommend('Docs', 'Tour'));
    planBy('a', recommend('Tour', 'Command'));
    expect(recommended()).toEqual([[ids.Parser], [ids.Command, ids.Tour]]);
    expect(service.get(projectId).recommended!.at(-1)).toMatchObject({ by: 'a' });
  });

  /** Publishes the phases "Build" with Parser and Command, and "Explain" with Docs and Tour. */
  function publishPhases() {
    const links = { sectionIds: [], decisionIds: [], files: [] };
    service.review(projectId, {
      kind: 'publish',
      requestId: 'first',
      summary: '',
      steps: [],
      sections: [],
      links: [],
      phases: [
        { id: 'build', title: 'Build', stepIds: [ids.Parser, ids.Command], links },
        { id: 'explain', title: 'Explain', stepIds: [ids.Docs, ids.Tour], links },
      ],
    });
  }
  const move = (step: keyof typeof ids, after: keyof typeof ids) =>
    ({ kind: 'move', stepId: ids[step], after: ids[after] }) as const;

  it('refuses a recommendation over two phases', () => {
    publishPhases();
    expect(() => plan(recommend('Parser', 'Docs'))).toThrow(/are in one phase/);
    plan(recommend('Docs', 'Tour'));
    expect(recommended()).toEqual([[ids.Docs, ids.Tour]]);
  });

  it('tests a recommendation against the phases that the same call leaves', () => {
    publishPhases();
    expect(() => plan(move('Tour', 'Parser'), recommend('Docs', 'Tour'))).toThrow(
      /are in one phase/,
    );
    plan(move('Tour', 'Parser'), recommend('Parser', 'Tour'));
    expect(recommended()).toEqual([[ids.Parser, ids.Tour]]);
  });

  it('takes a step that moves to another phase out of its recommendation', () => {
    publishPhases();
    plan(move('Parser', 'Docs'), recommend('Docs', 'Parser', 'Tour'));
    plan(move('Docs', 'Command'));
    expect(recommended()).toEqual([[ids.Parser, ids.Tour]]);
  });

  it('keeps a recommendation in one phase when an accepted decision changes the phases', () => {
    publishPhases();
    plan(recommend('Docs', 'Tour'));
    const links = { sectionIds: [], decisionIds: [], files: [] };
    const decision = service.review(projectId, {
      kind: 'propose',
      proposal: {
        title: 'Explain late',
        reason: 'The tour needs the build',
        alternatives: 'None',
        consequences: 'None',
        sections: [],
        plan: [],
        links: [],
        phases: [
          { id: 'build', title: 'Build', stepIds: [ids.Parser, ids.Command, ids.Docs], links },
          { id: 'explain', title: 'Explain', stepIds: [ids.Tour], links },
        ],
      },
    });
    service.review(projectId, { kind: 'accept', decisionId: decision!.id, revision: 1 });
    expect(recommended()).toEqual([[ids.Docs]]);
  });

  it('skips at the confirm a recommendation whose steps are in two phases by then', async () => {
    publishPhases();
    const result = planBy('a', recommend('Docs', 'Tour'), {
      kind: 'rename',
      stepId: ids.Command,
      title: 'Export command',
    });
    if (result.applied) throw new Error('expected a stop');
    plan(move('Tour', 'Parser'));
    expect(await service.confirmChange(result.pending.id, 'Fine')).toEqual({
      applied: true,
      skipped: [expect.stringMatching(/^Recommend step "Docs": .*are in one phase/)],
    });
    expect(recommended()).toEqual([]);
  });

  it('removes at the confirm a recommendation whose step the same call moves away', async () => {
    publishPhases();
    plan(recommend('Docs', 'Tour'));
    const result = planBy(
      'a',
      move('Tour', 'Parser'),
      { kind: 'unrecommend', stepId: ids.Tour },
      { kind: 'rename', stepId: ids.Command, title: 'Export command' },
    );
    if (result.applied) throw new Error('expected a stop');
    expect(await service.confirmChange(result.pending.id, 'Fine')).toEqual({
      applied: true,
      skipped: [],
    });
    expect(recommended()).toEqual([]);
  });

  it('holds back a wait in a call whose other change stops for the owner', async () => {
    const result = planBy('a', wait('Tour', 'Docs'), {
      kind: 'rename',
      stepId: ids.Command,
      title: 'Export command',
    });
    if (result.applied) throw new Error('expected a stop');
    expect(result.pending.touches.map((touch) => touch.stepId)).toEqual([ids.Command]);
    expect(waitsOf('Tour')).toEqual([]);

    plan({ kind: 'remove', stepId: ids.Docs });
    expect(await service.confirmChange(result.pending.id, 'Fine')).toEqual({
      applied: true,
      skipped: ['Record a wait of step "Tour": step "Docs" is no longer in the plan.'],
    });
    expect(stepOf('Command').title).toBe('Export command');
  });

  it('skips at the confirm a wait that closes a circle by then', async () => {
    const result = planBy('a', wait('Tour', 'Docs'), {
      kind: 'rename',
      stepId: ids.Command,
      title: 'Export command',
    });
    if (result.applied) throw new Error('expected a stop');
    plan(wait('Docs', 'Tour'));
    const confirmed = await service.confirmChange(result.pending.id, 'Fine');
    expect(confirmed).toEqual({
      applied: true,
      skipped: [expect.stringMatching(/^Record a wait of step "Tour": .*closes a circle/)],
    });
    expect(waitsOf('Tour')).toEqual([]);
  });

  it('builds the same waits and recommendations again from the log', () => {
    planBy('a', wait('Tour', 'Docs'), recommend('Docs', 'Tour'));
    const view = service.get(projectId);
    service.rebuild(projectId);
    expect(service.get(projectId)).toEqual(view);
    expect(waitsOf('Tour')).toHaveLength(1);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Phase, PlanChange } from '@sessionhub/protocol';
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

const app = { sessionId: null, confirmed: [] };

describe('plan changes', () => {
  let store: Store;
  let service: ProjectService;
  let sendToAgent: ReturnType<typeof vi.fn>;
  let calls: string[];
  let topics: string[];
  let projectId: string;
  let clock: number;

  beforeEach(() => {
    store = memoryStore();
    calls = [];
    sendToAgent = vi.fn(() => (calls.push('send'), true));
    const refreshAgents = vi.fn(async () => {
      await Promise.resolve();
      calls.push('refresh');
    });
    topics = [];
    clock = 100;
    service = new ProjectService({
      store,
      identity,
      sessions: { sendToAgent, refreshAgents } as unknown as SessionService,
      notify: (topic) => topics.push(topic),
      now: () => clock++,
    });
    for (const [id, title] of [
      ['a', 'Plan (Ana)'],
      ['b', 'Export (Sam)'],
      ['c', 'Import (Kim)'],
    ] as const)
      store.insertSession(sessionRecord({ id, title }));
    projectId = service.create({ name: 'Export' }).id;
    for (const sessionId of ['a', 'b', 'c'])
      service.request(projectId, { kind: 'joinSession', sessionId }, app);
  });

  /** Adds a step through the log, and returns its id. */
  function addStep(title: string, sessionId: string | null): string {
    service.request(
      projectId,
      {
        kind: 'changePlan',
        changes: [{ kind: 'add', title, after: null, sessionId }],
        reason: null,
        touches: [],
      },
      app,
    );
    return service.get(projectId).steps.find((step) => step.title === title)!.id;
  }

  function plan(changes: PlanChange[], sessionId?: string) {
    return service.changePlan({ projectId, changes, reason: 'Scope', sessionId });
  }

  function planEvents() {
    return store.projectEvents(projectId).filter((event) => event.body.kind === 'plan.changed');
  }

  it('lands a rename of a free step at once', () => {
    const stepId = addStep('Parser', null);
    topics = [];
    expect(plan([{ kind: 'rename', stepId, title: 'CSV parser' }])).toEqual({
      applied: true,
      skipped: [],
    });
    expect(service.get(projectId).steps[0]!.title).toBe('CSV parser');
    expect(planEvents().at(-1)!.body).toMatchObject({ reason: 'Scope', touches: [] });
    expect(service.get(projectId).pending).toEqual([]);
    expect(topics).toEqual(['projects']);
  });

  it('lands a change to a step that the asking session holds', () => {
    const stepId = addStep('Export command', 'b');
    expect(plan([{ kind: 'remove', stepId }], 'b')).toEqual({ applied: true, skipped: [] });
    expect(service.get(projectId).steps).toEqual([]);
  });

  it('stops a remove of a step that another session holds, and keeps the plan', () => {
    const stepId = addStep('Export command', 'b');
    const phases: Phase[] = [
      { title: 'Parser', state: 'done', stepId },
      {
        title: 'Command',
        state: 'doing',
        items: [
          { title: 'Flags', state: 'done', stepId },
          { title: 'Help', state: 'next' },
        ],
      },
      { title: 'Docs', state: 'next', stepId },
    ];
    store.setStatus('b', 'Export', phases, null);
    const steps = service.get(projectId).steps;
    const events = store.projectEvents(projectId);
    topics = [];

    const result = service.changePlan({
      projectId,
      changes: [{ kind: 'remove', stepId }],
    });

    expect(result).toEqual({
      applied: false,
      pending: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        projectId,
        changes: [{ kind: 'remove', stepId }],
        reason: null,
        touches: [
          {
            stepId,
            stepTitle: 'Export command',
            sessionId: 'b',
            sessionTitle: 'Export (Sam)',
            state: 'next',
            phasesDone: 2,
            phasesTotal: 3,
          },
        ],
        requestedBy: null,
        at: expect.any(Number),
      },
    });
    const view = service.get(projectId);
    expect(view.steps).toEqual(steps);
    expect(view.pending).toEqual([result.applied ? null : result.pending]);
    expect(store.projectEvents(projectId)).toEqual(events);
    expect(topics).toEqual(['projects']);
  });

  it('counts no phases for a holder that reported none', () => {
    const stepId = addStep('Export command', 'b');
    const result = plan([{ kind: 'rename', stepId, title: 'Export' }], 'a');
    expect(result).toMatchObject({
      applied: false,
      pending: { requestedBy: 'a', touches: [{ phasesDone: 0, phasesTotal: 0 }] },
    });
  });

  it('refuses a change that names a missing step, and stores nothing', () => {
    expect(() => plan([{ kind: 'remove', stepId: 'gone' }])).toThrow(
      expect.objectContaining({ code: 'unknown_step' }),
    );
    expect(service.get(projectId).pending).toEqual([]);
  });

  it('answers not_found for an unknown project', () => {
    expect(() =>
      service.changePlan({ projectId: 'nope', changes: [{ kind: 'summary', text: 'x' }] }),
    ).toThrow(expect.objectContaining({ code: 'not_found' }));
  });

  it('lands a confirmed change with the reason of the owner and the touches', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }]);
    if (stopped.applied) throw new Error('expected a stop');
    const before = planEvents().length;

    expect(await service.confirmChange(stopped.pending.id, 'Scope cut')).toEqual({
      applied: true,
      skipped: [],
    });

    const events = planEvents();
    expect(events).toHaveLength(before + 1);
    expect(events.at(-1)!.body).toEqual({
      kind: 'plan.changed',
      changes: [{ kind: 'remove', stepId }],
      reason: 'Scope cut',
      touches: stopped.pending.touches,
    });
    expect(service.get(projectId).steps).toEqual([]);
    expect(service.get(projectId).pending).toEqual([]);
  });

  it('refuses a confirm without a reason, and keeps the change', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }]);
    if (stopped.applied) throw new Error('expected a stop');
    await expect(service.confirmChange(stopped.pending.id, '  ')).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(service.get(projectId).pending).toHaveLength(1);
  });

  it('answers not_found for a change that is not pending', async () => {
    await expect(service.confirmChange('nope', 'Fine')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(service.dropChange('nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('drops a change and leaves the log as it was', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }]);
    if (stopped.applied) throw new Error('expected a stop');
    const events = store.projectEvents(projectId);
    topics = [];

    await service.dropChange(stopped.pending.id);

    expect(store.projectEvents(projectId)).toEqual(events);
    expect(service.get(projectId).pending).toEqual([]);
    expect(service.get(projectId).steps).toHaveLength(1);
    expect(topics).toEqual(['projects']);
    expect(sendToAgent).not.toHaveBeenCalled();
  });

  it('skips at the confirm a change whose step another change removed, and names it', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }]);
    if (stopped.applied) throw new Error('expected a stop');
    expect(plan([{ kind: 'remove', stepId }], 'b')).toMatchObject({ applied: true });
    const before = planEvents().length;

    const result = await service.confirmChange(stopped.pending.id, 'Scope cut');

    expect(result).toEqual({
      applied: true,
      skipped: ['Remove step "Export command": the step is no longer in the plan.'],
    });
    expect(planEvents()).toHaveLength(before);
    expect(service.get(projectId).pending).toEqual([]);
  });

  it('applies the changes that still apply, and skips the others', async () => {
    const held = addStep('Export command', 'b');
    const free = addStep('Docs', null);
    const stopped = plan([
      { kind: 'rename', stepId: free, title: 'User docs' },
      { kind: 'assign', stepId: held, sessionId: 'c' },
    ]);
    if (stopped.applied) throw new Error('expected a stop');
    plan([{ kind: 'remove', stepId: free }], 'a');

    expect(await service.confirmChange(stopped.pending.id, 'Kim takes it')).toEqual({
      applied: true,
      skipped: ['Rename step "Docs": the step is no longer in the plan.'],
    });
    expect(planEvents().at(-1)!.body).toMatchObject({
      changes: [{ kind: 'assign', stepId: held, sessionId: 'c' }],
    });
    expect(service.get(projectId).steps).toEqual([
      expect.objectContaining({ id: held, sessionId: 'c' }),
    ]);
  });

  it('skips an assign to a session that left the project', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'assign', stepId, sessionId: 'c' }]);
    if (stopped.applied) throw new Error('expected a stop');
    service.request(projectId, { kind: 'leaveSession', sessionId: 'c' }, app);

    expect(await service.confirmChange(stopped.pending.id, 'Kim takes it')).toEqual({
      applied: true,
      skipped: ['Assign step "Export command": Import (Kim) is no longer in the project.'],
    });
    expect(service.get(projectId).steps[0]!.sessionId).toBe('b');
  });

  it('lands a confirmed change to a step that is free again', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }]);
    if (stopped.applied) throw new Error('expected a stop');
    plan([{ kind: 'assign', stepId, sessionId: null }], 'b');

    expect(await service.confirmChange(stopped.pending.id, 'Scope cut')).toEqual({
      applied: true,
      skipped: [],
    });
    expect(service.get(projectId).steps).toEqual([]);
  });

  it('stops a confirm again when the step got another holder, and lands at the second confirm', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }]);
    if (stopped.applied) throw new Error('expected a stop');
    plan([{ kind: 'assign', stepId, sessionId: 'c' }], 'b');
    const events = store.projectEvents(projectId);
    topics = [];

    const again = await service.confirmChange(stopped.pending.id, 'Scope cut');

    expect(again).toEqual({
      applied: false,
      pending: {
        ...stopped.pending,
        touches: [
          expect.objectContaining({ stepId, sessionId: 'c', sessionTitle: 'Import (Kim)' }),
        ],
      },
    });
    expect(store.projectEvents(projectId)).toEqual(events);
    expect(service.get(projectId).pending).toEqual([again.applied ? null : again.pending]);
    expect(topics).toEqual(['projects']);

    expect(await service.confirmChange(stopped.pending.id, 'Scope cut')).toEqual({
      applied: true,
      skipped: [],
    });
    expect(service.get(projectId).steps).toEqual([]);
  });

  it('reads which agents run before it tells the asking session', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }], 'a');
    if (stopped.applied) throw new Error('expected a stop');
    await service.confirmChange(stopped.pending.id, 'Scope cut');
    expect(calls).toEqual(['refresh', 'send']);
  });

  it('tells the asking session that the owner confirmed its change', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }], 'a');
    if (stopped.applied) throw new Error('expected a stop');
    await service.confirmChange(stopped.pending.id, 'Scope cut');
    expect(sendToAgent).toHaveBeenCalledTimes(1);
    expect(sendToAgent).toHaveBeenCalledWith(
      'a',
      expect.stringMatching(/^\[sessionhub project\]/),
      expect.objectContaining({ label: expect.objectContaining({ from: 'owner' }) }),
    );
    expect(sendToAgent.mock.calls[0]![1]).toContain('confirmed');
  });

  it('tells the asking session that the owner dropped its change', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }], 'a');
    if (stopped.applied) throw new Error('expected a stop');
    await service.dropChange(stopped.pending.id);
    expect(sendToAgent).toHaveBeenCalledWith(
      'a',
      expect.stringMatching(/^\[sessionhub project\]/),
      expect.objectContaining({ label: expect.objectContaining({ from: 'owner' }) }),
    );
    expect(sendToAgent.mock.calls[0]![1]).toContain('dropped');
  });

  it('sends no message when a confirm stops again', async () => {
    const stepId = addStep('Export command', 'b');
    const stopped = plan([{ kind: 'remove', stepId }], 'a');
    if (stopped.applied) throw new Error('expected a stop');
    plan([{ kind: 'assign', stepId, sessionId: 'c' }], 'b');
    await service.confirmChange(stopped.pending.id, 'Scope cut');
    expect(sendToAgent).not.toHaveBeenCalled();
  });

  it('marks every project session but the asking one as changed when a change lands', () => {
    addStep('Docs', null);
    for (const sessionId of ['a', 'b', 'c']) service.markRead(sessionId);
    plan([{ kind: 'summary', text: 'CSV export' }], 'a');
    expect(service.changedSince('a')).toBe(false);
    expect(service.changedSince('b')).toBe(true);
    expect(service.changedSince('c')).toBe(true);
    service.markRead('b');
    expect(service.changedSince('b')).toBe(false);
  });

  it('marks nothing for a change that stops, and marks the sessions when it is confirmed', async () => {
    const stepId = addStep('Export command', 'b');
    for (const sessionId of ['a', 'b', 'c']) service.markRead(sessionId);
    const stopped = plan([{ kind: 'remove', stepId }], 'a');
    if (stopped.applied) throw new Error('expected a stop');
    expect(['a', 'b', 'c'].map((id) => service.changedSince(id))).toEqual([false, false, false]);
    await service.confirmChange(stopped.pending.id, 'Scope cut');
    expect(['a', 'b', 'c'].map((id) => service.changedSince(id))).toEqual([false, true, true]);
  });

  it('marks no session outside the project', () => {
    store.insertSession(sessionRecord({ id: 'd' }));
    plan([{ kind: 'summary', text: 'CSV export' }]);
    expect(service.changedSince('d')).toBe(false);
  });
});

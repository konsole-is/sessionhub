import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, type Paths } from '@sessionhub/protocol/node';
import { memoryStore, sessionRecord, testDaemonPaths } from '../../test/helpers.ts';
import { Daemon } from '../daemon.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { Store } from '../store/store.ts';
import type { Identity } from './identity.ts';
import type { ProjectEvent } from './project-events.ts';
import { ProjectService } from './project-service.ts';

const identity: Identity = {
  memberId: 'm1',
  deviceSeed: Buffer.alloc(32),
  devicePublicKey: '00',
};

describe('ProjectService', () => {
  let store: Store;
  let service: ProjectService;
  let topics: string[];
  let clock: number;

  beforeEach(() => {
    store = memoryStore();
    topics = [];
    clock = 100;
    service = new ProjectService({
      store,
      identity,
      sessions: {} as SessionService,
      notify: (topic) => topics.push(topic),
      now: () => clock++,
    });
  });

  /** A project with sessions a and b, and step x held by b. */
  function projectWithHeldStep(): { projectId: string; stepId: string } {
    const { id: projectId } = service.create({ name: 'Export' });
    for (const sessionId of ['a', 'b'])
      service.request(projectId, { kind: 'joinSession', sessionId }, app);
    service.request(
      projectId,
      {
        kind: 'changePlan',
        changes: [{ kind: 'add', title: 'Export command', after: null, sessionId: 'b' }],
        reason: null,
        touches: [],
      },
      app,
    );
    return { projectId, stepId: service.get(projectId).steps[0]!.id };
  }

  it('deletes the log and pending changes while keeping the sessions and other projects', async () => {
    store.insertSession(sessionRecord({ id: 'b' }));
    const { projectId, stepId } = projectWithHeldStep();
    const other = service.create({ name: 'Other' });
    const result = service.changePlan({ projectId, changes: [{ kind: 'remove', stepId }] });
    expect(result.applied).toBe(false);
    topics.length = 0;
    await service.deleteProject(projectId);
    expect(store.getSession('b')).toMatchObject({ id: 'b', projectId: null });
    expect(service.list()).toEqual([other]);
    expect(store.projectEvents(projectId)).toEqual([]);
    expect(store.pendingChanges(projectId)).toEqual([]);
    expect(service.changedSessions()).toEqual([]);
    expect(topics).toEqual(['projects', 'sessions']);
    await expect(service.deleteProject(projectId)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('gives the newest shared documents only for a project with a published design', async () => {
    const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-shared-')));
    const local = new ProjectService({
      store,
      identity,
      sessions: {} as SessionService,
      notify: () => {},
      stateDir,
    });
    const { id: projectId } = local.create({ name: 'Cache' });
    local.request(projectId, { kind: 'joinSession', sessionId: 'a' }, app);
    const path = join(stateDir, 'design.md');
    writeFileSync(path, 'First');
    const file = await local.share({ projectId, path }, null);
    writeFileSync(path, 'Second');
    await local.share({ projectId, path, fileId: file.id, expectedVersion: 1 }, null);
    expect(local.sharedDocuments('a')).toBeNull();
    local.review(projectId, {
      kind: 'publish',
      requestId: 'first',
      summary: 'Cache',
      sections: [{ id: 'api', title: 'API', notes: '', body: 'Manual', global: true }],
      links: [],
      steps: [],
      phases: [],
    });
    expect(local.sharedDocuments('a')).toMatchObject([
      { id: file.id, name: 'design.md', version: 2 },
    ]);
    expect(local.sharedDocuments('outside')).toBeNull();
    await local.deleteProject(projectId);
    await local.stop();
    rmSync(stateDir, { recursive: true });
  });

  it('identifies the decision replacing a plan-only change without overlapping edits', () => {
    store.insertSession(sessionRecord({ id: 'b' }));
    const { projectId } = projectWithHeldStep();
    const message = { stepIds: ['x'], sections: [], steps: [], links: [], reason: 'Policy' };
    service.updates.add(projectId, { b: { ...message, changeId: '1', decisionId: '001' } });
    service.updates.add(projectId, {
      b: { ...message, changeId: '2', decisionId: '002', replaces: '001' },
    });
    expect(service.updates.read(projectId, 'b', '1').supersededBy).toMatchObject([
      { changeId: '2', replaces: '001' },
    ]);
  });

  it('locates the verified saved version for files that cannot be previewed', async () => {
    const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-share-')));
    const local = new ProjectService({
      store,
      identity,
      sessions: {} as SessionService,
      notify: () => {},
      stateDir,
    });
    const { id: projectId } = local.create({ name: 'Cache' });
    const path = join(stateDir, 'sketch.pdf');
    const bytes = Buffer.from([0, 255, 1]);
    writeFileSync(path, bytes);
    const file = await local.share({ projectId, path }, null);
    writeFileSync(path, 'x'.repeat(512001));
    await local.share({ projectId, path, fileId: file.id, expectedVersion: 1 }, null);
    const text = '緑'.repeat(200000);
    writeFileSync(path, text);
    await local.share({ projectId, path, fileId: file.id, expectedVersion: 2 }, null);
    rmSync(path);
    const saved = await local.readFile({ projectId, fileId: file.id, version: 1 });
    const large = await local.readFile({ projectId, fileId: file.id, version: 2 });
    expect(saved).toMatchObject({ reason: 'binary' });
    expect(large).toMatchObject({ reason: 'large' });
    const preview = await local.readFile({ projectId, fileId: file.id, version: 3 });
    expect('content' in preview && preview.content === text).toBe(true);
    if ('path' in saved && 'path' in large) {
      expect(readFileSync(saved.path)).toEqual(bytes);
      expect(readFileSync(large.path)).toHaveLength(512001);
    }
    await local.deleteProject(projectId);
    await local.stop();
    rmSync(stateDir, { recursive: true });
  });

  it('finishes deletion and retries failed file cleanup on restart', async () => {
    const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-cleanup-')));
    const create = () =>
      new ProjectService({
        store,
        identity,
        sessions: {} as SessionService,
        notify: (topic) => topics.push(topic),
        stateDir,
      });
    const first = create();
    const project = first.create({ name: 'Cache' });
    const root = join(stateDir, 'project-files');
    const folder = join(root, project.id);
    mkdirSync(folder, { recursive: true });
    renameSync(root, root + '-offline');
    writeFileSync(root, 'temporarily inaccessible');
    topics.length = 0;
    await first.deleteProject(project.id);
    expect(first.list()).toEqual([]);
    expect(topics).toEqual(['projects', 'sessions']);
    await first.stop();
    rmSync(root);
    renameSync(root + '-offline', root);
    const next = create();
    next.start();
    await next.stop();
    expect(existsSync(folder)).toBe(false);
    rmSync(stateDir, { recursive: true });
  });

  it('keeps the project when another member tries to delete it', async () => {
    const { projectId } = projectWithHeldStep();
    const other = new ProjectService({
      store,
      identity: { ...identity, memberId: 'other' },
      sessions: {} as SessionService,
      notify: () => {},
    });
    await expect(other.deleteProject(projectId)).rejects.toMatchObject({ code: 'not_owner' });
    expect(service.get(projectId).sessionIds).toEqual(['a', 'b']);
  });

  const app = { sessionId: null, confirmed: [] };

  it('creates a project owned by the member of this daemon, with project.made as seq 1', () => {
    const project = service.create({ name: '  Export  ' });
    expect(project).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: 'Export',
      summary: '',
      ownerId: 'm1',
      createdAt: 100,
      updatedAt: 100,
    });
    expect(store.projectEvents(project.id)).toEqual([
      {
        projectId: project.id,
        seq: 1,
        at: 100,
        memberId: 'm1',
        sessionId: null,
        body: { kind: 'project.made', name: 'Export', ownerId: 'm1' },
      },
    ]);
    expect(service.list()).toEqual([project]);
    expect(service.get(project.id)).toEqual({
      project,
      steps: [],
      sessionIds: [],
      archivedSessionIds: [],
      repositories: [],
      pending: [],
      recommended: [],
      autopilot: { enabled: false, limit: 2, prompt: null, failures: [] },
    });
    expect(topics).toEqual(['projects']);
  });

  it('refuses an agent that tries to enable autopilot', () => {
    const { projectId } = projectWithHeldStep();
    const before = service.get(projectId);
    expect(
      service.request(
        projectId,
        { kind: 'setAutopilot', enabled: true, limit: 3, prompt: 'Ship' },
        { sessionId: 'b', confirmed: [] },
      ),
    ).toMatchObject({ kind: 'refuse', code: 'not_owner' });
    expect(service.get(projectId)).toEqual(before);
  });

  it('refuses an agent that tries to record a failed automatic start', () => {
    const { projectId, stepId } = projectWithHeldStep();
    service.changePlan({
      projectId,
      sessionId: 'b',
      changes: [{ kind: 'assign', stepId, sessionId: null }],
    });
    const before = service.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
    expect(
      service.request(
        projectId,
        { kind: 'recordStartFailure', stepIds: [stepId], message: 'No terminal' },
        { sessionId: 'b', confirmed: [] },
      ),
    ).toMatchObject({ kind: 'refuse', code: 'not_owner' });
    expect(service.get(projectId)).toEqual(before);
  });

  it('ignores a late failure after the owner pauses autopilot', () => {
    const { projectId, stepId } = projectWithHeldStep();
    service.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
    const paused = service.setAutopilot({ projectId, enabled: false, limit: 1, prompt: null });
    expect(
      service.request(
        projectId,
        { kind: 'recordStartFailure', stepIds: [stepId], message: 'No terminal' },
        app,
      ),
    ).toMatchObject({ kind: 'refuse', code: 'invalid' });
    expect(service.get(projectId)).toEqual(paused);
  });

  it.each(['', '   ', 'x'.repeat(201)])('refuses the project name %j', (name) => {
    expect(() => service.create({ name })).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(service.list()).toEqual([]);
  });

  it('renames a project for its owner and tells the clients', () => {
    const { projectId } = projectWithHeldStep();
    const before = service.get(projectId);
    topics.length = 0;
    service.rename(projectId, '  Backup  ');
    const after = service.get(projectId);
    expect(after).toEqual({
      ...before,
      project: { ...before.project, name: 'Backup', updatedAt: after.project.updatedAt },
    });
    expect(service.list()).toEqual([after.project]);
    expect(topics).toEqual(['projects']);
  });

  it.each(['', '   ', 'x'.repeat(201)])('keeps the name when the new one is %j', (name) => {
    const { id } = service.create({ name: 'Export' });
    expect(() => service.rename(id, name)).toThrow(expect.objectContaining({ code: 'invalid' }));
    expect(service.get(id).project.name).toBe('Export');
  });

  it('refuses a rename from an agent session and from another member', () => {
    const { projectId } = projectWithHeldStep();
    expect(
      service.request(projectId, { kind: 'rename', name: 'Backup' }, { ...app, sessionId: 'b' }),
    ).toMatchObject({ kind: 'refuse', code: 'not_owner' });
    const other = new ProjectService({
      store,
      identity: { ...identity, memberId: 'other' },
      sessions: {} as SessionService,
      notify: () => {},
    });
    expect(() => other.rename(projectId, 'Backup')).toThrow(
      expect.objectContaining({ code: 'not_owner' }),
    );
    expect(service.get(projectId).project.name).toBe('Export');
  });

  it('answers not_found for a project that does not exist', () => {
    expect(() => service.rename('nope', 'Backup')).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
    expect(() => service.get('nope')).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(() => service.request('nope', { kind: 'joinSession', sessionId: 'a' }, app)).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
  });

  it('appends one event per allowed request, with the next seq and the asking session', () => {
    const { id } = service.create({ name: 'Export' });
    topics = [];
    expect(service.request(id, { kind: 'joinSession', sessionId: 'a' }, app)).toEqual({
      kind: 'allow',
    });
    expect(
      service.request(
        id,
        { kind: 'addRepository', name: 'widgets', path: '/src/widgets' },
        { sessionId: 'a', confirmed: [] },
      ),
    ).toEqual({ kind: 'allow' });
    expect(store.projectEvents(id, 1)).toEqual([
      {
        projectId: id,
        seq: 2,
        at: 101,
        memberId: 'm1',
        sessionId: null,
        body: { kind: 'session.joined', sessionId: 'a' },
      },
      {
        projectId: id,
        seq: 3,
        at: 102,
        memberId: 'm1',
        sessionId: 'a',
        body: { kind: 'repository.added', name: 'widgets', path: '/src/widgets' },
      },
    ]);
    expect(service.get(id)).toMatchObject({
      sessionIds: ['a'],
      repositories: [{ name: 'widgets', path: '/src/widgets' }],
    });
    expect(store.projectOfSession('a')).toBe(id);
    expect(topics).toEqual(['projects', 'sessions', 'projects']);
  });

  it('writes the reason and the touches of a plan change into its event, with an id for each add', () => {
    const { id } = service.create({ name: 'Export' });
    const touch = {
      stepId: 'x',
      stepTitle: 'Old',
      sessionId: 'b',
      sessionTitle: 'B',
      state: 'doing' as const,
      phasesDone: 0,
      phasesTotal: 1,
    };
    service.request(
      id,
      {
        kind: 'changePlan',
        changes: [
          { kind: 'add', title: 'Parser', after: null, sessionId: null },
          { kind: 'summary', text: 'CSV export' },
        ],
        reason: 'The plan needs a parser',
        touches: [touch],
      },
      app,
    );
    const [event] = store.projectEvents(id, 1);
    const stepId = service.get(id).steps[0]!.id;
    expect(stepId).toMatch(/^[0-9a-f-]{36}$/);
    expect(event!.body).toEqual({
      kind: 'plan.changed',
      changes: [
        { kind: 'add', id: stepId, title: 'Parser', after: null, sessionId: null },
        { kind: 'summary', text: 'CSV export' },
      ],
      reason: 'The plan needs a parser',
      touches: [touch],
    });
    expect(service.get(id).project).toMatchObject({ summary: 'CSV export', updatedAt: 101 });
  });

  it('appends nothing and notifies nothing for a refused or a stopped request', () => {
    const { projectId, stepId } = projectWithHeldStep();
    const before = store.projectEvents(projectId);
    topics = [];
    expect(
      service.request(
        projectId,
        { kind: 'reportStep', stepId, state: 'done', links: [] },
        { sessionId: 'a', confirmed: [] },
      ),
    ).toMatchObject({ kind: 'refuse', code: 'held' });
    expect(
      service.request(
        projectId,
        { kind: 'changePlan', changes: [{ kind: 'remove', stepId }], reason: null, touches: [] },
        { sessionId: 'a', confirmed: [] },
      ),
    ).toEqual({ kind: 'stop', stepIds: [stepId] });
    expect(store.projectEvents(projectId)).toEqual(before);
    expect(service.get(projectId).steps).toHaveLength(1);
    expect(topics).toEqual([]);
  });

  it('refuses a session that is in another project, and appends nothing', () => {
    const { projectId } = projectWithHeldStep();
    const other = service.create({ name: 'Import' });
    expect(service.request(other.id, { kind: 'joinSession', sessionId: 'a' }, app)).toMatchObject({
      kind: 'refuse',
      code: 'in_other_project',
    });
    expect(store.projectEvents(other.id)).toHaveLength(1);
    expect(store.projectOfSession('a')).toBe(projectId);
  });

  it('leaves archived sessions out of the view, and keeps them in the project', () => {
    store.insertSession(sessionRecord({ id: 'a', state: 'archived' }));
    store.insertSession(sessionRecord({ id: 'b' }));
    const { projectId } = projectWithHeldStep();
    expect(service.get(projectId).sessionIds).toEqual(['b']);
    expect(store.sessionsOfProject(projectId)).toEqual(['a', 'b']);
  });

  it('lets the holder report its step', () => {
    const { projectId, stepId } = projectWithHeldStep();
    const links = [{ kind: 'web' as const, url: 'https://example.com' }];
    expect(
      service.request(
        projectId,
        { kind: 'reportStep', stepId, state: 'doing', links },
        { sessionId: 'b', confirmed: [] },
      ),
    ).toEqual({ kind: 'allow' });
    expect(service.get(projectId).steps[0]).toMatchObject({ state: 'doing', links });
  });

  it('builds the same view again from the log alone', () => {
    const { projectId, stepId } = projectWithHeldStep();
    service.request(
      projectId,
      { kind: 'reportStep', stepId, state: 'doing', links: [] },
      { sessionId: 'b', confirmed: [] },
    );
    service.request(projectId, { kind: 'addRepository', name: 'w', path: '/w' }, app);
    const view = service.get(projectId);
    store.deleteProjectRows(projectId);
    service.rebuild(projectId);
    expect(service.get(projectId)).toEqual(view);
  });

  it('keeps an archived session on its done step, also when it builds again', async () => {
    const { projectId, stepId } = projectWithHeldStep();
    service.request(
      projectId,
      { kind: 'reportStep', stepId, state: 'done', links: [] },
      { sessionId: 'b', confirmed: [] },
    );
    await service.sessionArchived('b');
    const view = service.get(projectId);
    expect(view.steps[0]).toMatchObject({ state: 'done', sessionId: 'b' });
    expect(view).toMatchObject({ sessionIds: ['a'], archivedSessionIds: ['b'] });
    expect(store.projectOfSession('b')).toBeNull();
    store.deleteProjectRows(projectId);
    service.rebuild(projectId);
    expect(service.get(projectId)).toEqual(view);
  });

  it('takes a removed session off its done step', async () => {
    const { projectId, stepId } = projectWithHeldStep();
    service.request(
      projectId,
      { kind: 'reportStep', stepId, state: 'done', links: [] },
      { sessionId: 'b', confirmed: [] },
    );
    await service.removeSession('b');
    expect(service.get(projectId)).toMatchObject({
      steps: [{ state: 'done', sessionId: null }],
      sessionIds: ['a'],
      archivedSessionIds: [],
    });
  });

  it('skips an event of a kind it does not know when it builds again', () => {
    const { projectId } = projectWithHeldStep();
    const view = service.get(projectId);
    const unknown = {
      projectId,
      seq: store.lastProjectSeq(projectId) + 1,
      at: 1,
      memberId: 'm1',
      sessionId: null,
      body: { kind: 'decision.accepted', choice: 2 },
    } as unknown as ProjectEvent;
    store.insertProjectEvent(unknown);
    service.rebuild(projectId);
    expect(service.get(projectId)).toEqual(view);
    service.request(projectId, { kind: 'joinSession', sessionId: 'c' }, app);
    expect(store.lastProjectSeq(projectId)).toBe(unknown.seq + 1);
  });

  it('keeps the pending changes of a project when it builds again', () => {
    const { id } = service.create({ name: 'Export' });
    const pending = {
      id: 'c1',
      projectId: id,
      changes: [],
      reason: null,
      touches: [],
      requestedBy: null,
      at: 1,
    };
    store.insertPendingChange(pending);
    service.rebuild(id);
    expect(service.get(id).pending).toEqual([pending]);
  });
});

describe('projects requests through the daemon', () => {
  let home: string;
  let paths: Paths;
  let daemon: Daemon;
  let client: RpcClient;

  async function start(): Promise<void> {
    daemon = new Daemon({ paths, env: { PATH: process.env.PATH, HOME: home }, pollHosts: false });
    await daemon.start();
    client = await connectToDaemon(paths, 2000);
  }

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-projects-'));
    paths = testDaemonPaths(home);
    await start();
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
    rmSync(paths.runtimeDir, { recursive: true, force: true });
  });

  it('keeps the owner’s autopilot settings on replay and distinguishes a blank prompt from inheritance', async () => {
    const { id: projectId } = await client.request('projects.create', { name: 'Export' });
    const hello = await client.request('hello', { client: 'test' });
    expect(hello.features).toContain('project-autopilot');
    const config = await client.request('config.get', {});
    expect(config.autopilotPrompt).toBe('');
    for (const prompt of ['Run tests', '', null]) {
      const settings = { enabled: true, limit: 1, prompt };
      const view = await client.request('projects.setAutopilot', { projectId, ...settings });
      expect(view.autopilot).toEqual({ ...settings, failures: [] });
      daemon.projects.rebuild(projectId);
      expect(daemon.projects.get(projectId).autopilot).toEqual(view.autopilot);
    }
  });

  it('rejects invalid autopilot settings without enabling the project', async () => {
    const { id: projectId } = await client.request('projects.create', { name: 'Export' });
    for (const change of [{ limit: 0 }, { limit: 1.5 }, { enabled: 'yes' }, { prompt: false }]) {
      await expect(
        client.request('projects.setAutopilot', {
          projectId,
          enabled: true,
          limit: 1,
          prompt: null,
          ...(change as object),
        }),
      ).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(daemon.projects.get(projectId).autopilot?.enabled).toBe(false);
  });

  it('keeps a new name across a restart and a rebuild from the log', async () => {
    const { id: projectId } = await client.request('projects.create', { name: 'Export' });
    await client.request('projects.rename', { projectId, name: 'Backup' });
    client.close();
    await daemon.stop();
    await start();
    expect(await client.request('projects.list', {})).toMatchObject([{ name: 'Backup' }]);
    daemon.projects.rebuild(projectId);
    expect(await client.request('projects.list', {})).toMatchObject([{ name: 'Backup' }]);
  });

  it('keeps a project, its log and its owner across a restart', async () => {
    const project = await client.request('projects.create', { name: 'Export' });
    expect(await client.request('projects.list', {})).toEqual([project]);
    daemon.projects.request(
      project.id,
      { kind: 'joinSession', sessionId: 's1' },
      {
        sessionId: null,
        confirmed: [],
      },
    );
    const view = await client.request('projects.get', { projectId: project.id });
    client.close();
    await daemon.stop();
    await start();
    expect(await client.request('projects.list', {})).toEqual([view.project]);
    expect(await client.request('projects.get', { projectId: project.id })).toEqual(view);
    expect(daemon.store.projectEvents(project.id)).toHaveLength(2);
    expect(project.ownerId).toBe(daemon.store.value('member_id'));
  });

  it('changes the plan, and confirms and drops a pending change', async () => {
    const project = await client.request('projects.create', { name: 'Export' });
    for (const sessionId of ['s1', 's2'])
      daemon.projects.request(project.id, { kind: 'joinSession', sessionId }, app);
    expect(
      await client.request('projects.changePlan', {
        projectId: project.id,
        changes: [{ kind: 'add', title: 'Docs', after: null, sessionId: 's2' }],
        reason: 'The docs need a step',
        sessionId: 's2',
      }),
    ).toEqual({ applied: true, skipped: [] });
    const [step] = (await client.request('projects.get', { projectId: project.id })).steps;
    const remove = {
      projectId: project.id,
      changes: [{ kind: 'remove' as const, stepId: step!.id }],
    };
    const first = await client.request('projects.changePlan', remove);
    const second = await client.request('projects.changePlan', remove);
    if (first.applied || second.applied) throw new Error('expected two stops');
    expect(await client.request('projects.dropChange', { changeId: second.pending.id })).toBeNull();
    expect(
      await client.request('projects.confirmChange', {
        changeId: first.pending.id,
        reason: 'Scope cut',
      }),
    ).toEqual({ applied: true, skipped: [] });
    expect(await client.request('projects.get', { projectId: project.id })).toMatchObject({
      steps: [],
      pending: [],
    });
  });

  const app = { sessionId: null, confirmed: [] };
});

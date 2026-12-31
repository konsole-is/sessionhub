import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingPlanChange, Phase, RpcClient, Session } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths, type Paths } from '@sessionhub/protocol/node';
import { Daemon } from '../daemon.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { FakeCodeHost, issueRead } from '../../test/fake-code-host.ts';
import { fakeAgentCommand } from '../../test/helpers.ts';
import { waitFor } from '../../test/review-daemon.ts';

function gitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'export.go'), 'package app\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
}

describe('sessions in a project', () => {
  let home: string;
  let repo: string;
  let paths: Paths;
  let daemon: Daemon;
  let client: RpcClient;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-psess-'));
    // The daemon stores real paths, and tmpdir is a symlink on macOS.
    repo = join(realpathSync(home), 'widgets');
    gitRepo(repo);
    paths = resolvePaths({ HOME: realpathSync(home), SESSIONHUB_RUNTIME_DIR: join(home, 'run') });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.config,
      JSON.stringify({
        agents: { fake: { command: fakeAgentCommand, resume: null } },
        defaultAgent: 'fake',
        hosts: { github: { enabled: false } },
        worktrees: { startSessionsInWorktree: false },
      }),
    );
    daemon = new Daemon({
      paths,
      env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
      pollHosts: false,
      hosts: new HostRegistry([new FakeCodeHost()]),
    });
    await daemon.start();
    client = await connectToDaemon(paths, 2000);
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
    // On macOS a process of the stopped daemon can still write into the folder while it goes.
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const listed = async (id: string): Promise<Session> =>
    (await client.request('sessions.list', {})).find((session) => session.id === id)!;

  const kinds = (projectId: string) =>
    daemon.store.projectEvents(projectId).map((event) => event.body.kind);

  function submodule() {
    const checkout = join(repo, 'vendor', 'gadgets');
    execFileSync(
      'git',
      [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '-q',
        '--name',
        'parts',
        repo,
        'vendor/gadgets',
      ],
      { cwd: repo },
    );
    const cwd = join(checkout, 'src');
    mkdirSync(cwd);
    return { checkout, cwd, gitDir: join(repo, '.git', 'modules', 'parts') };
  }

  const phases: Phase[] = [
    {
      title: 'A',
      state: 'done',
      links: [{ kind: 'pr', url: 'https://github.com/acme/widgets/pull/7', number: 7 }],
    },
    { title: 'B', state: 'doing', items: [{ title: 'Parser', state: 'doing' }] },
  ];

  it('shows the project of a session that was created in it', async () => {
    const project = await client.request('projects.create', { name: 'Export' });
    const session = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    expect(session.projectId).toBe(project.id);
    expect((await listed(session.id)).projectId).toBe(project.id);
    const outside = await client.request('sessions.create', { cwd: repo });
    expect((await listed(outside.id)).projectId).toBeNull();
  });

  /** Starts a session, and gives the `startId` of each listed session at each change of the list. */
  async function startWith(startId: string) {
    const project = daemon.projects.create({ name: 'Export' });
    const seen: unknown[] = [];
    const changed = daemon.notifier.changed.bind(daemon.notifier);
    // The event itself comes later, and a fast launch can answer before it.
    vi.spyOn(daemon.notifier, 'changed').mockImplementation((topic, ...rest) => {
      if (topic === 'sessions') seen.push(...daemon.sessions.list().map(({ startId }) => startId));
      changed(topic, ...rest);
    });
    const session = await daemon.sessions.create({ cwd: repo, projectId: project.id, startId });
    return { session, seen };
  }

  it('names the start on its session in the list until the create request answers', async () => {
    const { session, seen } = await startWith('start:a');
    expect(seen[0]).toBe('start:a');
    expect(await listed(session.id)).not.toHaveProperty('startId');
  });

  it('starts a session whose start id is not a string, and leaves the id out of the list', async () => {
    const { session, seen } = await startWith(5 as unknown as string);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((startId) => startId === undefined)).toBe(true);
    expect((await listed(session.id)).id).toBe(session.id);
  });

  it('refuses a session for a project that does not exist, and stores no session', async () => {
    await expect(
      client.request('sessions.create', { cwd: repo, projectId: 'nope' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('stores no session when the project is deleted during startup', async () => {
    const project = daemon.projects.create({ name: 'Export' });
    const starting = daemon.sessions.create({ cwd: repo, projectId: project.id });
    await Promise.all([
      expect(starting).rejects.toMatchObject({ code: 'not_found' }),
      daemon.projects.deleteProject(project.id),
    ]);
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('puts a child that a project session starts with spawn_session into the same project', async () => {
    const project = await client.request('projects.create', { name: 'Export' });
    const parent = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    const answer = await daemon.mcp.call({ sessionEnv: parent.id, parentPid: 0 }, 'spawn_session', {
      cwd: repo,
      prompt: 'Write the parser',
    });
    const childId = /Started session (\S+) /.exec(answer)![1]!;
    expect((await listed(childId)).projectId).toBe(project.id);
    expect((await client.request('projects.get', { projectId: project.id })).sessionIds).toEqual([
      parent.id,
      childId,
    ]);
  });

  it('starts an independent session without the parent and the project of a nested caller', async () => {
    const project = daemon.projects.create({ name: 'Export' });
    const parent = await daemon.sessions.create({ cwd: repo, projectId: project.id });
    const cwd = join(repo, 'parser');
    mkdirSync(cwd);
    const child = await daemon.sessions.create({
      cwd,
      parentId: parent.id,
      projectId: project.id,
    });
    const caller = { sessionEnv: child.id, parentPid: 0 };
    const reply = await daemon.mcp.call(caller, 'spawn_independent_session', {
      cwd: '.',
      prompt: 'Improve keyboard shortcuts',
      title: 'Keyboard shortcuts',
    });
    const independent = await listed(/Started session (\S+) /.exec(reply)![1]!);
    expect(independent).toMatchObject({
      parentId: null,
      projectId: null,
      cwd,
      title: 'Keyboard shortcuts',
    });
    await expect(
      daemon.mcp.call(caller, 'send_to_session', { session_id: independent.id, text: 'Hello' }),
    ).rejects.toThrow(/not your parent/);
    await expect(
      daemon.mcp.call({ sessionEnv: independent.id, parentPid: 0 }, 'send_to_session', {
        session_id: child.id,
        text: 'Done.',
      }),
    ).rejects.toThrow(/not your parent/);
  });

  it('adds a session to a project, and refuses one that is in another project', async () => {
    const first = await client.request('projects.create', { name: 'Export' });
    const second = await client.request('projects.create', { name: 'Import' });
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('projects.addSession', { projectId: first.id, sessionId: session.id });
    expect((await listed(session.id)).projectId).toBe(first.id);
    await expect(
      client.request('projects.addSession', { projectId: second.id, sessionId: session.id }),
    ).rejects.toMatchObject({ code: 'in_other_project' });
    await expect(
      client.request('projects.addSession', { projectId: first.id, sessionId: 'nope' }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('removes a session from its project and keeps its status report and activity', async () => {
    const project = await client.request('projects.create', { name: 'Export' });
    const session = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    daemon.store.setStatus(session.id, 'Parser half done', phases, null);
    const activity = daemon.store.activityOf([session.id], 500).length;
    await client.request('projects.removeSession', { sessionId: session.id });
    expect((await listed(session.id)).projectId).toBeNull();
    expect(daemon.store.getStatus(session.id)).toMatchObject({
      summary: 'Parser half done',
      phases,
    });
    expect(daemon.store.activityOf([session.id], 500).length).toBeGreaterThanOrEqual(activity);
    expect(kinds(project.id)).toContain('session.left');
    await expect(
      client.request('projects.removeSession', { sessionId: session.id }),
    ).rejects.toMatchObject({ code: 'not_in_project' });
  });

  it('adds the repository of its sessions to the project once', async () => {
    const project = await client.request('projects.create', { name: 'Export' });
    const first = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    await waitFor(() => kinds(project.id).includes('repository.added'));
    const second = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    await listed(second.id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(kinds(project.id).filter((kind) => kind === 'repository.added')).toHaveLength(1);
    expect((await client.request('projects.get', { projectId: project.id })).repositories).toEqual([
      { name: 'widgets', path: repo },
    ]);
    expect(first.cwd).toBe(repo);
  });

  it('keeps a session inside a submodule and shows its checkout in the sidebar and project', async () => {
    const { checkout, cwd } = submodule();
    const config = await client.request('config.get', {});
    config.worktrees.startSessionsInWorktree = true;
    await client.request('config.set', { config });
    const session = await client.request('sessions.create', { cwd });
    expect(session.cwd).toBe(cwd);
    await waitFor(() => daemon.sessions.list()[0]?.repository !== undefined);
    expect((await listed(session.id)).repository).toEqual({
      name: 'gadgets',
      path: checkout,
      worktree: null,
    });
    const project = await client.request('projects.create', { name: 'Export' });
    await client.request('projects.addSession', { projectId: project.id, sessionId: session.id });
    expect((await client.request('projects.get', { projectId: project.id })).repositories).toEqual([
      { name: 'gadgets', path: checkout },
    ]);
  });

  it('repairs a saved submodule git folder and keeps the repair when the project is rebuilt', async () => {
    const { checkout, cwd, gitDir } = submodule();
    const project = daemon.projects.create({ name: 'Export' });
    daemon.projects.request(
      project.id,
      { kind: 'addRepository', name: 'parts', path: gitDir },
      { sessionId: null, confirmed: [] },
    );
    await client.request('sessions.create', { cwd, projectId: project.id });
    await waitFor(() => daemon.sessions.list()[0]?.repository !== undefined);
    const expected = [{ name: 'gadgets', path: checkout }];
    expect(daemon.projects.get(project.id).repositories).toEqual(expected);
    daemon.projects.rebuild(project.id);
    expect(daemon.projects.get(project.id).repositories).toEqual(expected);
  });

  it('groups a linked worktree under its main checkout and keeps the worktree name', async () => {
    const cwd = join(realpathSync(home), 'linked');
    execFileSync('git', ['worktree', 'add', '-q', '--detach', cwd], { cwd: repo });
    const project = daemon.projects.create({ name: 'Export' });
    const session = await client.request('sessions.create', { cwd, projectId: project.id });
    await waitFor(() => kinds(project.id).includes('repository.added'));
    expect((await listed(session.id)).repository).toEqual({
      name: 'widgets',
      path: repo,
      worktree: 'linked',
    });
    expect(daemon.projects.get(project.id).repositories).toEqual([{ name: 'widgets', path: repo }]);
  });

  it('keeps the submodule checkout when a linked worktree joins its project', async () => {
    const { checkout, cwd } = submodule();
    const linked = join(realpathSync(home), 'linked');
    execFileSync('git', ['worktree', 'add', '-q', '--detach', linked], { cwd: checkout });
    const project = daemon.projects.create({ name: 'Export' });
    await client.request('sessions.create', { cwd, projectId: project.id });
    await waitFor(() => kinds(project.id).includes('repository.added'));
    const session = await client.request('sessions.create', { cwd: linked, projectId: project.id });
    await waitFor(
      () => daemon.sessions.list().find((s) => s.id === session.id)?.repository !== undefined,
    );
    expect(daemon.projects.get(project.id).repositories).toEqual([
      { name: 'gadgets', path: checkout },
    ]);
    expect((await listed(session.id)).repository).toEqual({
      name: 'gadgets',
      path: checkout,
      worktree: 'linked',
    });
  });

  it('keeps a real checkout when a submodule points to its .git directory', async () => {
    const other = join(realpathSync(home), 'other');
    gitRepo(other);
    const cwd = join(repo, 'alias');
    mkdirSync(cwd);
    writeFileSync(join(cwd, '.git'), `gitdir: ${join(other, '.git')}\n`);
    execFileSync('git', ['add', 'alias'], { cwd: repo, stdio: 'ignore' });
    const project = daemon.projects.create({ name: 'Export' });
    await client.request('sessions.create', { cwd: other, projectId: project.id });
    await waitFor(() => kinds(project.id).includes('repository.added'));
    await client.request('sessions.create', { cwd, projectId: project.id });
    await waitFor(() => daemon.sessions.list().every((s) => s.repository !== undefined));
    expect(daemon.projects.get(project.id).repositories).toEqual([
      { name: 'other', path: other },
      { name: 'alias', path: cwd },
    ]);
  });

  it('adds the checkout, not its git folder, for a checkout whose git folder is elsewhere', async () => {
    const checkout = join(realpathSync(home), 'gadgets');
    mkdirSync(checkout);
    execFileSync(
      'git',
      ['init', '-q', '-b', 'main', '--separate-git-dir', join(home, 'gadgets.git')],
      {
        cwd: checkout,
        stdio: 'ignore',
      },
    );
    const project = await client.request('projects.create', { name: 'Export' });
    await client.request('sessions.create', { cwd: checkout, projectId: project.id });
    await waitFor(() => kinds(project.id).includes('repository.added'));
    expect((await client.request('projects.get', { projectId: project.id })).repositories).toEqual([
      { name: 'gadgets', path: checkout },
    ]);
  });

  it('looks the folder up again when a session joins, after git init made it a repository', async () => {
    const folder = join(realpathSync(home), 'later');
    mkdirSync(folder);
    const session = await client.request('sessions.create', { cwd: folder });
    // The list looks the folder up, and git finds no repository yet.
    await waitFor(() => daemon.sessions.list()[0]?.repository === null);
    gitRepo(folder);
    const project = await client.request('projects.create', { name: 'Export' });
    await client.request('projects.addSession', { projectId: project.id, sessionId: session.id });
    await waitFor(() => kinds(project.id).includes('repository.added'));
    expect((await client.request('projects.get', { projectId: project.id })).repositories).toEqual([
      { name: 'later', path: folder },
    ]);
  });

  it('adds the repository of a session that joins after the daemon knew it', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    // The list looks the repository up.
    await waitFor(() => daemon.sessions.list()[0]?.repository !== undefined);
    const project = await client.request('projects.create', { name: 'Export' });
    await client.request('projects.addSession', { projectId: project.id, sessionId: session.id });
    expect(kinds(project.id)).toContain('repository.added');
  });

  it('makes a project from a session: a step per phase, held by it, in its state', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    daemon.store.setStatus(session.id, 'Export work', phases, 'graph TD; a-->b');
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: session.id,
    });
    const view = await client.request('projects.get', { projectId: project.id });
    expect(view.sessionIds).toEqual([session.id]);
    expect(view.steps).toEqual([
      {
        id: expect.any(String),
        title: 'A',
        state: 'done',
        sessionId: session.id,
        links: phases[0]!.links,
      },
      { id: expect.any(String), title: 'B', state: 'doing', sessionId: session.id, links: [] },
    ]);
    expect(kinds(project.id).slice(0, 5)).toEqual([
      'project.made',
      'session.joined',
      'plan.changed',
      'step.reported',
      'step.reported',
    ]);
    expect((await listed(session.id)).projectId).toBe(project.id);

    const [a, b] = view.steps;
    const stored = daemon.store.getStatus(session.id)!;
    expect(stored.phases.map((phase) => phase.stepId)).toEqual([a!.id, b!.id]);
    expect(stored.summary).toBe('Export work');
    expect(stored.diagram).toBe('graph TD; a-->b');
    expect(stored.phases[1]!.items).toEqual(phases[1]!.items);

    daemon.projects.rebuild(project.id);
    expect((await client.request('projects.get', { projectId: project.id })).steps).toEqual(
      view.steps,
    );
    expect(
      daemon.projects.request(
        project.id,
        { kind: 'reportStep', stepId: b!.id, state: 'done', links: [] },
        { sessionId: session.id, confirmed: [] },
      ),
    ).toEqual({ kind: 'allow' });
  });

  it('makes an empty plan from a session without a status report', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: session.id,
    });
    expect((await client.request('projects.get', { projectId: project.id })).steps).toEqual([]);
    expect(kinds(project.id)).not.toContain('plan.changed');
  });

  it('makes no project from a session that is in another project, or that does not exist', async () => {
    const other = await client.request('projects.create', { name: 'Import' });
    const session = await client.request('sessions.create', { cwd: repo, projectId: other.id });
    await expect(
      client.request('projects.create', { name: 'Export', fromSessionId: session.id }),
    ).rejects.toMatchObject({ code: 'in_other_project' });
    await expect(
      client.request('projects.create', { name: 'Export', fromSessionId: 'nope' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect((await client.request('projects.list', {})).map(({ id }) => id)).toEqual([other.id]);
  });

  it('keeps an archived session on its done steps, frees the others and drops the pending changes that named only it', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    daemon.store.setStatus(session.id, 'Export work', phases, null);
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: session.id,
    });
    const other = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    const [a, b] = (await client.request('projects.get', { projectId: project.id })).steps;
    const touch = (stepId: string, sessionId: string) => ({
      stepId,
      stepTitle: 'B',
      sessionId,
      sessionTitle: 'Export',
      state: 'doing' as const,
      phasesDone: 0,
      phasesTotal: 1,
    });
    const pending = (id: string, touches: PendingPlanChange['touches']): PendingPlanChange => ({
      id,
      projectId: project.id,
      changes: [{ kind: 'remove', stepId: b!.id }],
      reason: null,
      touches,
      requestedBy: null,
      at: 1,
    });
    daemon.store.insertPendingChange(pending('only', [touch(b!.id, session.id)]));
    daemon.store.insertPendingChange(
      pending('shared', [touch(b!.id, session.id), touch(a!.id, other.id)]),
    );

    await client.request('sessions.archive', { sessionId: session.id, running: 'archive' });

    const view = await client.request('projects.get', { projectId: project.id });
    expect(view.steps.map(({ title, state, sessionId }) => ({ title, state, sessionId }))).toEqual([
      { title: 'A', state: 'done', sessionId: session.id },
      { title: 'B', state: 'doing', sessionId: null },
    ]);
    expect(view.sessionIds).toEqual([other.id]);
    expect(view.archivedSessionIds).toEqual([session.id]);
    expect(kinds(project.id).at(-1)).toBe('session.left');
    expect(view.pending.map((change) => change.id)).toEqual(['shared']);
  });

  it.each(['sessions.archive', 'sessions.archiveEnded'] as const)(
    'forgets the feedback of the items of a session at %s, and keeps their read',
    async (method) => {
      const project = await client.request('projects.create', { name: 'Export' });
      const { id } = await client.request('sessions.create', { cwd: repo, projectId: project.id });
      const key = 'github:acme/widgets#12';
      const url = 'https://github.com/acme/widgets/issues/12';
      daemon.store.addArtifact(id, { kind: 'issue', title: '#12', url });
      daemon.store.saveHostItem(key, { ...issueRead(), fetchedAt: 1, final: false });
      daemon.store.baselineHostItem(key, ['IC_1'], 1);
      if (method === 'sessions.archive')
        await client.request(method, { sessionId: id, running: 'archive' });
      else {
        await client.request('sessions.stop', { sessionId: id });
        await client.request(method, { sessionIds: [id] });
      }
      expect(daemon.store.hostItems().get(key)).toMatchObject({ fetchedAt: 1, baselined: false });
      expect(daemon.store.hostItemMarks().get(key)).toBeUndefined();
    },
  );

  it('tells the session that asked for a change when the removal of the holder drops it', async () => {
    const project = await client.request('projects.create', { name: 'Export' });
    const asker = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    const holder = await client.request('sessions.create', { cwd: repo, projectId: project.id });
    await client.request('projects.changePlan', {
      projectId: project.id,
      changes: [{ kind: 'add', title: 'Parser', after: null, sessionId: holder.id }],
    });
    const [step] = (await client.request('projects.get', { projectId: project.id })).steps;
    const stopped = await client.request('projects.changePlan', {
      projectId: project.id,
      changes: [{ kind: 'remove', stepId: step!.id }],
      reason: 'Scope cut',
      sessionId: asker.id,
    });
    expect(stopped.applied).toBe(false);
    const sent = vi.spyOn(daemon.sessions, 'sendToAgent');

    await client.request('projects.removeSession', { sessionId: holder.id });

    expect((await client.request('projects.get', { projectId: project.id })).pending).toEqual([]);
    expect(sent).toHaveBeenCalledWith(
      asker.id,
      expect.stringContaining(
        '[sessionhub project] The owner dropped your plan change "Scope cut".',
      ),
      { label: expect.objectContaining({ from: 'owner' }) as unknown },
    );
  });
});

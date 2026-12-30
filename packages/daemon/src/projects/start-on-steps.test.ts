import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateSessionParams, RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { Daemon } from '../daemon.ts';
import { fakeAgentCommand } from '../../test/helpers.ts';
import { waitFor } from '../../test/review-daemon.ts';

describe('a session that starts on steps of a project', () => {
  let home: string;
  let folder: string;
  let daemon: Daemon;
  let client: RpcClient;
  let projectId: string;
  let parser: string;
  let docs: string;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-steps-'));
    folder = join(realpathSync(home), 'widgets');
    mkdirSync(folder);
    const paths = resolvePaths({
      HOME: realpathSync(home),
      SESSIONHUB_RUNTIME_DIR: join(home, 'run'),
    });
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
    });
    await daemon.start();
    client = await connectToDaemon(paths, 2000);
    projectId = (await client.request('projects.create', { name: 'Export' })).id;
    await client.request('projects.changePlan', {
      projectId,
      changes: ['Docs', 'Parser'].map((title) => ({
        kind: 'add' as const,
        title,
        after: null,
        sessionId: null,
      })),
    });
    const id = (title: string) => steps().find((step) => step.title === title)!.id;
    [parser, docs] = [id('Parser'), id('Docs')];
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const view = () => daemon.projects.get(projectId);
  const steps = () => view().steps;
  const holders = () => Object.fromEntries(steps().map((step) => [step.title, step.sessionId]));
  const start = (stepIds: string[], more: Partial<CreateSessionParams> = {}) =>
    client.request('sessions.create', { cwd: folder, projectId, stepIds, ...more });
  const docsWaits = () =>
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'wait', stepId: docs, on: parser, reason: 'Names the formats' }],
    });

  it('gives the steps to the session, with a title and a prompt that names them', async () => {
    const session = await start([parser]);
    expect(session).toMatchObject({ projectId, title: 'Parser' });
    expect(holders()).toEqual({ Parser: session.id, Docs: null });
    expect(view().starting).toBeUndefined();
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).replaceAll(/\s/g, '').includes(parser));
  });

  it('keeps a title that the owner gives', async () => {
    expect((await start([parser], { title: 'My parser' })).title).toBe('My parser');
  });

  it('lets one of two starts at the same moment take a step', async () => {
    const both = await Promise.allSettled([start([parser]), start([docs, parser])]);
    const won = both.filter((one) => one.status === 'fulfilled');
    expect(won).toHaveLength(1);
    expect(both.find((one) => one.status === 'rejected')?.reason).toMatchObject({
      code: 'step_taken',
    });
    expect(steps().find((step) => step.id === parser)?.sessionId).toBe(won[0]!.value.id);
    expect(await client.request('sessions.list', {})).toHaveLength(1);
  });

  it('lets two sessions start at the same moment in one phase', async () => {
    const [a, b] = await Promise.all([start([parser]), start([docs])]);
    expect(holders()).toEqual({ Parser: a.id, Docs: b.id });
  });

  it('holds the steps from the request on, also against another session', async () => {
    const member = await client.request('sessions.create', { cwd: folder, projectId });
    const other = daemon.projects.reserveSteps(projectId, [parser], false);
    expect(view().starting).toEqual([parser]);
    expect(() =>
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'assign', stepId: parser, sessionId: member.id }],
      }),
    ).toThrow(expect.objectContaining({ code: 'held' }));
    expect(holders()).toEqual({ Parser: null, Docs: null });
    other.cancel();
    expect(view().starting).toBeUndefined();
  });

  it('refuses a step that waits, and starts on it when the owner says so', async () => {
    docsWaits();
    await expect(start([docs])).rejects.toMatchObject({ code: 'step_waits' });
    expect(view().starting).toBeUndefined();
    expect(await client.request('sessions.list', {})).toEqual([]);
    const session = await start([docs], { ignoreWaits: true });
    expect(holders()).toEqual({ Parser: null, Docs: session.id });
    expect(steps().find((step) => step.id === docs)?.waits).toHaveLength(1);
  });

  it('frees the steps and stores no session when the folder is gone', async () => {
    await expect(start([parser], { cwd: join(folder, 'gone') })).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(view().starting).toBeUndefined();
    expect(holders()).toEqual({ Parser: null, Docs: null });
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('stores no session when a step leaves the plan during the start', async () => {
    const starting = daemon.sessions.create({ cwd: folder, projectId, stepIds: [parser, docs] });
    daemon.projects.changePlan({ projectId, changes: [{ kind: 'remove', stepId: docs }] });
    await expect(starting).rejects.toMatchObject({ code: 'unknown_step' });
    expect(view().starting).toBeUndefined();
    expect(holders()).toEqual({ Parser: null });
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('starts on no step that began to wait during the start, unless the owner knew the wait', async () => {
    const starting = daemon.sessions.create({ cwd: folder, projectId, stepIds: [docs] });
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'add', title: 'Tour', after: docs, sessionId: null }],
    });
    docsWaits();
    await expect(starting).rejects.toMatchObject({
      code: 'step_waits',
      message: '"Docs" waits for "Parser".',
    });
    expect(view().starting).toBeUndefined();
    expect(await client.request('sessions.list', {})).toEqual([]);

    // The wait is in the plan now, so the owner can skip it, but not one that comes later.
    const again = { cwd: folder, projectId, stepIds: [docs], ignoreWaits: true };
    const [tour] = steps().filter((step) => step.title === 'Tour');
    const second = daemon.sessions.create(again);
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'wait', stepId: docs, on: tour!.id, reason: 'Links to it' }],
    });
    await expect(second).rejects.toMatchObject({ message: '"Docs" waits for "Tour".' });
    expect((await daemon.sessions.create(again)).projectId).toBe(projectId);
  });

  it('frees the steps when the agent cannot start, so that the next start takes them', async () => {
    vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
      throw new Error('no terminal');
    });
    await expect(start([parser])).rejects.toThrow('no terminal');
    expect(holders()).toEqual({ Parser: null, Docs: null });
    const session = await start([parser]);
    expect(holders()).toEqual({ Parser: session.id, Docs: null });
  });

  it('frees the steps when the shell ends before the agent starts', async () => {
    vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async (id) => {
      daemon.host.kill(id);
      await daemon.host.waitForExit(id, 5000);
    });
    await expect(start([parser])).rejects.toThrow('The session ended before its agent started.');
    expect(holders()).toEqual({ Parser: null, Docs: null });
    const session = await start([parser]);
    expect(holders()).toEqual({ Parser: session.id, Docs: null });
  });

  it('needs a project, and no prompt', async () => {
    await expect(
      client.request('sessions.create', { cwd: folder, stepIds: [parser] }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(start([parser], { prompt: 'Do it.' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(start([])).rejects.toMatchObject({ code: 'invalid' });
    expect(holders()).toEqual({ Parser: null, Docs: null });
  });
});

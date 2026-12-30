import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PROJECT_CHANGED_NOTE,
  type Project,
  type ProjectAlert,
  type Session,
} from '@sessionhub/protocol';
import {
  agentScript,
  gitRepo,
  saveLogOnFailure,
  startScriptSession,
  startTestDaemon,
  waitFor,
  type AgentScript,
  type TestDaemon,
} from './harness.ts';

interface ReadProject {
  steps: { id: string; title: string; state: string; session: string | null; mine: boolean }[];
}

describe('the plan of a project, with script agents', () => {
  let daemon: TestDaemon;
  let project: Project;
  let a: Session;
  let b: Session;
  let agentA: AgentScript;
  let agentB: AgentScript;
  /** What afterEach stops: only what this test started, also when its beforeEach failed. */
  let started: { daemon?: TestDaemon; agents: AgentScript[] } = { agents: [] };

  beforeEach(async () => {
    started = { agents: [] };
    // The hook must run under the session's terminal shell to reach the hosted agent.
    daemon = await startTestDaemon(fileURLToPath(new URL('./project-agent.mjs', import.meta.url)));
    started.daemon = daemon;
    const repo = gitRepo(daemon, 'widgets');
    project = await daemon.client.request('projects.create', { name: 'Export' });
    a = await startScriptSession(daemon, { cwd: repo, projectId: project.id, title: 'Parser (a)' });
    b = await startScriptSession(daemon, { cwd: repo, projectId: project.id, title: 'Docs (b)' });
    agentA = await agentScript(daemon, a.id);
    started.agents.push(agentA);
    agentB = await agentScript(daemon, b.id);
    started.agents.push(agentB);
  });

  afterEach(async (context) => {
    saveLogOnFailure(started.daemon, context.task);
    try {
      for (const agent of started.agents) await agent.close();
    } finally {
      await started.daemon?.stop();
    }
  });

  const view = () => daemon.client.request('projects.get', { projectId: project.id });

  /** Session `a` takes the free step "Parser" with a doing phase, and returns its id. */
  async function takeParserStep(): Promise<string> {
    const added = await daemon.client.request('projects.changePlan', {
      projectId: project.id,
      changes: [{ kind: 'add', title: 'Parser', after: null, sessionId: null }],
    });
    expect(added).toEqual({ applied: true, skipped: [] });
    const read = JSON.parse(await agentA.call('read_project', {})) as ReadProject;
    const step = read.steps.find((candidate) => candidate.title === 'Parser')!;
    expect(step).toMatchObject({ state: 'next', session: null, mine: false });
    await agentA.call('report_status', {
      summary: 'Writing the parser.',
      phases: [{ title: 'Write the parser', state: 'doing', step_id: step.id }],
    });
    return step.id;
  }

  it('lets a session take a free step: the step shows doing, held by that session', async () => {
    const stepId = await takeParserStep();

    expect((await view()).steps).toEqual([
      { id: stepId, title: 'Parser', state: 'doing', sessionId: a.id, links: [] },
    ]);
  });

  it('stops a change to a step that another session holds, and lands it after the confirm', async () => {
    const stepId = await takeParserStep();

    const answer = await agentB.call('propose_plan_change', {
      changes: [{ kind: 'remove', step_id: stepId }],
      reason: 'The docs cover the parser.',
    });
    expect(answer).toContain('Step "Parser" is held by Parser (a).');
    const stopped = await view();
    expect(stopped.steps.map((step) => step.id)).toEqual([stepId]);
    expect(stopped.pending).toHaveLength(1);
    expect(await agentA.toolUsed('Bash')).not.toContain(PROJECT_CHANGED_NOTE);

    const confirmed = await daemon.client.request('projects.confirmChange', {
      changeId: stopped.pending[0]!.id,
      reason: 'The parser moves to the next release.',
    });
    expect(confirmed).toEqual({ applied: true, skipped: [] });
    const after = await view();
    expect(after.steps).toEqual([]);
    expect(after.pending).toEqual([]);

    // A tool call of the holder tells its agent to read the project again. Off Linux the
    // daemon learns that the agent runs from a read of the terminal once a second, and it
    // keeps the note for a later call until then.
    await waitFor(
      async () => (await agentA.toolUsed('Bash')).includes(PROJECT_CHANGED_NOTE),
      'no tool call of the holder got the change note',
    );
  });

  it('starts one session on two steps, and the agent of a second one sees that they are taken', async () => {
    await daemon.client.request('projects.changePlan', {
      projectId: project.id,
      changes: ['Command', 'Parser'].map((title) => ({
        kind: 'add' as const,
        title,
        after: null,
        sessionId: null,
      })),
    });
    const { steps } = await view();
    const session = await daemon.client.request('sessions.create', {
      cwd: a.cwd,
      projectId: project.id,
      stepIds: steps.map((step) => step.id),
    });
    const own = await agentScript(daemon, session.id);
    started.agents.push(own);

    const mine = JSON.parse(await own.call('read_project', {})) as ReadProject;
    expect(mine.steps.map(({ title, mine }) => ({ title, mine }))).toEqual([
      { title: 'Parser', mine: true },
      { title: 'Command', mine: true },
    ]);
    const answer = await agentB.call('report_status', {
      summary: 'Writing the parser too.',
      phases: [{ title: 'Write the parser', state: 'doing', step_id: steps[0]!.id }],
    });
    expect(answer).toContain('Parser');
    expect((await view()).steps.map((step) => step.sessionId)).toEqual([session.id, session.id]);
  });

  it('alerts the apps about a change that stopped, until the owner drops it', async () => {
    const alerts: ProjectAlert[] = [];
    daemon.client.on('project.alert', (alert) => alerts.push(alert));
    const waiting = async () =>
      (await daemon.client.request('projects.waiting', { projectIds: [project.id] }))[0]!.waiting;
    const stepId = await takeParserStep();
    const change = {
      changes: [{ kind: 'remove', step_id: stepId }],
      reason: 'The docs cover the parser.',
    };

    await agentB.call('propose_plan_change', change);
    await waitFor(() => alerts.length > 0, 'the stopped change sent no alert');
    const changeId = (await view()).pending[0]!.id;
    const item = { kind: 'planChange', changeId };
    expect(alerts).toEqual([
      {
        projectId: project.id,
        item,
        title: 'Export: a plan change waits for you',
        body: 'The docs cover the parser.',
      },
    ]);
    expect(await waiting()).toEqual([item]);

    await daemon.client.request('projects.dropChange', { changeId });
    expect(await waiting()).toEqual([]);

    const config = await daemon.client.request('config.get', {});
    const { notifications } = config.reviews;
    const reviews = { ...config.reviews, notifications: { ...notifications, enabled: false } };
    await daemon.client.request('config.set', { config: { ...config, reviews } });
    await agentB.call('propose_plan_change', change);
    // An alert would arrive on this connection before the answer to this request.
    expect(await waiting()).toHaveLength(1);
    expect(alerts).toHaveLength(1);
  });
});

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PROJECT_CHANGED_NOTE,
  type Project,
  type ProjectAlert,
  type ProjectStep,
  type Session,
} from '@sessionhub/protocol';
import {
  agentScript,
  gitRepo,
  saveLogOnFailure,
  scriptAgentStatus,
  startScriptSession,
  startTestDaemon,
  waitFor,
  type AgentScript,
  type TestDaemon,
} from './harness.ts';

const projectAgent = fileURLToPath(new URL('./project-agent.mjs', import.meta.url));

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
    daemon = await startTestDaemon(projectAgent);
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

  it.each(['accept', 'reject'])(
    'resumes the proposer after the reviewer returns %s with one slot, then lets it decide directly',
    async (verdict) => {
      const projectId = project.id;
      const mode = (decisionMode: 'delegated' | 'autonomous') =>
        daemon.client.request('projects.setAutopilot', {
          projectId,
          enabled: true,
          limit: 1,
          prompt: null,
          decisionMode,
        });
      try {
        const { client } = daemon;
        for (const sessionId of [a.id, b.id])
          await client.request('projects.removeSession', { sessionId });
        const state = async (sessionId: string) =>
          (await client.request('overview.get', { sessionId })).session.state;
        const finish = async (sessionId: string) => {
          const terminals = await client.request('terminals.list', { sessionId });
          const terminalId = terminals.find((t) => t.kind === 'agent')!.id;
          await client.request('terminals.write', { terminalId, data: 'stop\r' });
        };
        const writer = await client.request('sessions.create', {
          cwd: a.cwd,
          projectId,
          prompt: 'Plan the export.',
        });
        await waitFor(
          async () => (await state(writer.id)) === 'working',
          'the author did not start',
        );
        const author = await agentScript(daemon, writer.id);
        started.agents.push(author);
        await author.call('publish_project', {
          request_id: 'first',
          summary: 'Export files',
          sections: [{ id: 'format', title: 'Format', body: 'Text' }],
        });
        const section_id = (await view()).design!.sections[0]!.id;
        const change = (body: string, base_revision: number) =>
          author.call('propose_decision', {
            title: 'Export ' + body,
            reason: 'Support readers',
            alternatives: 'Plain text',
            consequences: 'Update the guide',
            sections: [{ section_id, base_revision, title: 'Format', body }],
          });
        await mode('delegated');
        const { decision_id, revision } = JSON.parse(await change('JSON', 1));
        expect((await view()).design!.sections[0]!.body).toBe('Text');
        await author.call('end_turn', {
          waiting_for: 'external',
          waiting_on: 'Format review',
          delegated_decision_id: decision_id,
        });
        await finish(writer.id);
        await waitFor(
          async () => (await state(writer.id)) === 'waiting',
          'the author did not free its slot',
        );
        const reviewer = async () =>
          (await daemon.client.request('sessions.list', {})).find(
            (s) => s.id !== writer.id && s.id !== a.id && s.id !== b.id && s.state === 'working',
          );
        await waitFor(async () => !!(await reviewer()), 'the decision reviewer did not start');
        const session = (await reviewer())!;
        const agent = await agentScript(daemon, session.id);
        started.agents.push(agent);
        const target = { decision_id, revision };
        expect(JSON.parse(await agent.call('read_decision', target)).proposal.title).toBe(
          'Export JSON',
        );
        await agent.call('review_decision', {
          ...target,
          verdict,
          reason: verdict === 'accept' ? 'The reader supports JSON.' : 'The reader requires text.',
        });
        const reviewed = (await view()).design!;
        expect(reviewed.sections[0]!.body).toBe(verdict === 'accept' ? 'JSON' : 'Text');
        expect(reviewed.decisions[0]!.outcome?.sessionId).toBe(session.id);

        await agent.call('end_turn', { waiting_for: 'nothing' });
        await finish(session.id);
        await waitFor(
          async () => (await state(writer.id)) === 'working',
          'the author did not resume',
        );
        await waitFor(
          async () => (await state(session.id)) === 'archived',
          'the reviewer did not retire',
        );
        await mode('autonomous');
        expect(JSON.parse(await change('CSV', reviewed.sections[0]!.revision)).status).toBe(
          'accepted',
        );
        const immediate = (await view()).design!;
        expect(immediate.sections[0]!.body).toBe('CSV');
        expect(immediate.decisions[1]!.outcome?.sessionId).toBe(writer.id);
        expect(
          (await client.request('sessions.list', {})).filter((s) => s.state !== 'archived'),
        ).toHaveLength(3);
      } finally {
        await daemon.client.request('projects.delete', { projectId });
      }
    },
  );

  it('keeps returned reviews out of the bell when notifications are off', async () => {
    const { client } = daemon;
    const projectId = project.id;
    const config = await client.request('config.get', {});
    const { reviews } = config;
    await client.request('config.set', {
      config: {
        ...config,
        reviews: { ...reviews, notifications: { ...reviews.notifications, enabled: false } },
      },
    });
    await agentA.call('publish_project', {
      request_id: 'first',
      summary: 'Export files',
      sections: [{ id: 'format', title: 'Format', body: 'Text' }],
    });
    const section_id = (await view()).design!.sections[0]!.id;
    const settings = { projectId, limit: 1, prompt: null, decisionMode: 'delegated' as const };
    try {
      await client.request('projects.setAutopilot', { ...settings, enabled: true });
      await agentA.call('propose_decision', {
        title: 'Export JSON',
        reason: 'Support readers',
        alternatives: 'Plain text',
        consequences: 'Update the guide',
        sections: [{ section_id, base_revision: 1, title: 'Format', body: 'JSON' }],
      });
      await client.request('projects.setAutopilot', { ...settings, enabled: false });
      const [result] = await client.request('projects.waiting', {
        projectIds: [projectId],
        recoverReviews: true,
      });
      expect(result?.waiting).toHaveLength(1);
      expect(result?.returnedReviews).toBeUndefined();
    } finally {
      await client.request('projects.delete', { projectId });
    }
  });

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

it('starts independent steps and resumes only the session waiting for a prerequisite', async ({
  task,
}) => {
  const daemon = await startTestDaemon(projectAgent);
  const { client } = daemon;
  const agents: AgentScript[] = [];
  const open = async (id: string) => {
    const agent = await agentScript(daemon, id);
    agents.push(agent);
    await agent.call('read_project', {});
    return agent;
  };
  const session = async (sessionId: string) =>
    (await client.request('overview.get', { sessionId })).session;
  const prompts = (id: string) =>
    JSON.parse(readFileSync(join(daemon.stateDir, id + '.prompts'), 'utf8')) as string[];
  const stop = async (sessionId: string, state: 'needs_you' | 'waiting') => {
    const terminals = await client.request('terminals.list', { sessionId });
    const terminalId = terminals.find((t) => t.kind === 'agent')!.id;
    await client.request('terminals.write', { terminalId, data: 'stop\r' });
    // The session state changes before the Stop process exits. Its exit during a
    // resume would change the terminal job and cancel submission.
    await waitFor(
      () => existsSync(join(daemon.stateDir, sessionId + '.stopped')),
      'the Stop hook did not finish',
    );
    expect((await session(sessionId)).state).toBe(state);
  };
  const report = (agent: AgentScript, step: ProjectStep, state: 'doing' | 'waiting' | 'done') =>
    agent.call('report_status', {
      summary: 'Building the export.',
      phases: [{ title: step.title, step_id: step.id, state }],
    });

  try {
    const cwd = gitRepo(daemon, 'widgets');
    const { id: projectId } = await client.request('projects.create', { name: 'Export' });
    const view = () => client.request('projects.get', { projectId });
    const autopilot = (enabled: boolean, prompt: string | null = null) =>
      client.request('projects.setAutopilot', { projectId, enabled, limit: 2, prompt });
    const config = await client.request('config.get', {});
    const instructions = 'Use the existing test fixtures.';
    await client.request('config.set', { config: { ...config, autopilotPrompt: instructions } });
    const plannerSession = await client.request('sessions.create', {
      cwd,
      projectId,
      prompt: 'Plan the export.',
    });
    await waitFor(
      async () => (await session(plannerSession.id)).state === 'working',
      'planner did not start',
    );
    const planner = await open(plannerSession.id);
    const question = 'Which branch should I use?';
    await planner.call('end_turn', { waiting_for: 'answer', question });
    await stop(plannerSession.id, 'needs_you');

    await client.request('projects.changePlan', {
      projectId,
      changes: ['Guide', 'Parser'].map((title) => ({
        kind: 'add' as const,
        title,
        after: null,
        sessionId: null,
      })),
    });
    await client.request('projects.changePlan', {
      projectId,
      changes: (await view()).steps.map(({ id }) => ({
        kind: 'declare' as const,
        stepId: id,
        waitsFor: [],
        repository: null,
      })),
    });
    await autopilot(true);
    await waitFor(
      async () => (await view()).steps.every((step) => step.sessionId),
      'missing assignments',
    );
    const { steps } = await view();
    const parser = steps.find((step) => step.title === 'Parser')!;
    const guide = steps.find((step) => step.title === 'Guide')!;
    const parserId = parser.sessionId!;
    const guideId = guide.sessionId!;
    let workers: Session[] = [];
    const startup = async ({ id, state, hooksSeen }: Session) => {
      const step = id === parserId ? parser : guide;
      const prompt = existsSync(join(daemon.stateDir, id + '.prompts'));
      const agent = await scriptAgentStatus(daemon, id, 'diagnose').catch(
        () => 'terminal status unavailable',
      );
      return [
        `${step.title} (${id}) state=${state}`,
        `agent=${agent}`,
        `promptReceived=${prompt}`,
        `hooksSeen=${hooksSeen}`,
      ].join(', ');
    };
    await waitFor(
      async () => {
        workers = await Promise.all([session(parserId), session(guideId)]);
        return workers.every((s) => s.state === 'working');
      },
      async () => {
        const details = await Promise.all(workers.map(startup));
        return ['steps did not start in parallel', ...details].join('\n');
      },
    );
    expect(new Set([cwd, ...workers.map((s) => s.cwd)]).size).toBe(3);
    for (const id of [parserId, guideId])
      expect(prompts(id)).toEqual([expect.stringContaining(instructions)]);

    const writer = await open(guideId);
    const developer = await open(parserId);
    await report(developer, parser, 'doing');
    await report(writer, guide, 'doing');
    await writer.call('propose_plan_change', {
      reason: 'The guide needs the parser flag names.',
      changes: [
        { kind: 'wait', step_id: guide.id, on: parser.id },
        { kind: 'declare', step_id: guide.id, waits_for: [parser.id], repository: null },
      ],
    });
    await report(writer, guide, 'waiting');
    await writer.call('end_turn', {
      waiting_for: 'external',
      waiting_on: 'Parser flags',
      dependency_step_id: guide.id,
    });
    await stop(guideId, 'waiting');
    const override = 'Check the release notes.';
    await autopilot(false, override);
    await report(developer, parser, 'done');
    expect((await view()).steps.find((step) => step.id === parser.id)?.state).toBe('done');
    expect((await session(guideId)).state).toBe('waiting');
    await autopilot(true, override);
    await waitFor(async () => (await session(guideId)).state === 'working', 'guide did not resume');
    await report(writer, guide, 'done');
    const finished = await view();
    expect(finished.steps.map((step) => step.state)).toEqual(['done', 'done']);
    expect(finished.sessionIds).toHaveLength(3);
    const turns = prompts(guideId);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toContain(guide.id);
    expect(turns[1]).not.toContain(instructions);
    expect(turns[1]).not.toContain(override);
    expect(await session(plannerSession.id)).toMatchObject({
      state: 'needs_you',
      attention: question,
    });
  } catch (error) {
    saveLogOnFailure(daemon, { name: task.name, result: { state: 'fail' } });
    throw error;
  } finally {
    try {
      await Promise.all(agents.map((agent) => agent.close()));
    } finally {
      await daemon.stop();
    }
  }
});

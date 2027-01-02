import { writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../test/timeouts.ts';
import {
  client,
  daemon,
  home,
  hookEvent,
  paths,
  restartDaemon,
  setConfig,
  startSession,
  useDaemon,
} from './daemon-suite.ts';
import { fakeClaude, fakeCodexAgent, waitFor, waitForAgentOutput } from './review-daemon.ts';

describe('decision approval', manyGitCommands, () => {
  useDaemon();

  async function waitForReopen(id: string) {
    await waitFor(() => !daemon.sessions.get(id).needsReopen && daemon.sessions.agentRunning(id));
    const terminal = daemon.sessions.agentTerminal(id)!;
    await waitForAgentOutput(() => daemon.host.buffer(terminal.id), 'fake agent ready');
  }

  async function propose(agent: 'codex' | 'claude' = 'codex') {
    const command = agent === 'claude' ? fakeClaude(home) : fakeCodexAgent(home);
    await setConfig({ agents: { fake: { command, resume: command + ' --resume {id}' } } });
    const { session } = await startSession();
    const { id: projectId } = await client.request('projects.create', { name: 'Export' });
    daemon.projects.addSession(projectId, session.id);
    const hook = (event: string, payload = {}) =>
      client.request(
        'hooks.event',
        hookEvent(event, { session_id: 'main', ...payload }, { sessionEnv: session.id, agent }),
      );
    const call = async (tool: string, args: object) =>
      (
        await client.request('mcp.call', {
          caller: { sessionEnv: session.id, parentPid: 0 },
          tool,
          args,
        })
      ).text;
    if (agent === 'codex') {
      await hook('SessionStart');
      await hook('UserPromptSubmit', { prompt: 'Export' });
    }

    await call('publish_project', {
      request_id: 'first',
      summary: 'Export',
      sections: [{ id: 'format', title: 'File format', body: 'CSV' }],
    });
    for (const change_id of daemon.projects.updates.unread(session.id))
      await call('read_change', { change_id });
    const { decision_id } = JSON.parse(
      await call('propose_decision', {
        title: 'Export JSON',
        reason: 'Nested data',
        alternatives: 'CSV',
        consequences: 'A new reader',
        plan: [{ kind: 'summary', text: 'Export JSON' }],
      }),
    );

    const proposeOther = async () =>
      JSON.parse(
        await call('propose_decision', {
          title: 'Quote fields',
          reason: 'Protect spaces',
          alternatives: 'Escape',
          consequences: 'Longer files',
          global: true,
          sections: [
            { section_id: 'quoting', base_revision: 0, title: 'Quoting', body: 'Always quote' },
          ],
        }),
      ).decision_id;
    const accept = (decisionId = decision_id) =>
      client.request('projects.review', {
        projectId,
        command: { kind: 'accept', decisionId, revision: 1 },
      });
    const ask = () =>
      call('end_turn', {
        waiting_for: 'answer',
        question: 'Approve the new format?',
        options: ['Approve', 'Wait'],
        decision_id,
      });
    const stop = () => hook('Stop', { stop_hook_active: true });
    const current = () => daemon.sessions.get(session.id);
    const received = async () => {
      const change_id = daemon.projects
        .get(projectId)
        .design!.decisions.find((d) => d.id === decision_id)!.outcome!.changeId;
      await waitForAgentOutput(
        () => daemon.host.buffer(daemon.sessions.agentTerminal(session.id)!.id),
        `got: Decision ${decision_id} affects your work. Call read_change({change_id: "${change_id}"})`,
      );
      expect(JSON.parse(await call('read_change', { change_id }))).toMatchObject({
        decision_id,
        summary: { after: 'Export JSON' },
      });
    };
    return { projectId, current, hook, call, ask, stop, accept, received, proposeOther };
  }

  it.each(['before first hook', 'after restart', 'after spooled Stop'])(
    'delivers a decision linked before Claude reports its conversation (%s)',
    async (when) => {
      const { projectId, current, ask, hook, stop, accept, received, proposeOther } =
        await propose('claude');
      try {
        daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
        expect(current().agentSessionId).toBeNull();
        const other = await proposeOther();
        await ask();
        await accept(other);
        if (when === 'before first hook') {
          await accept();
          await stop();
        } else {
          const event = hookEvent('Stop', { session_id: 'main' }, { sessionEnv: current().id });
          if (when === 'after restart') await stop();
          await restartDaemon(() => {
            if (when === 'after spooled Stop')
              writeFileSync(paths.spool, JSON.stringify(event) + '\n');
          });
          await waitForReopen(current().id);
          await hook('SessionStart');
          expect(current().attentionKind).toBe('question');
          await accept();
        }
        expect(current().attention).toBeNull();
        await received();
        expect(daemon.projects.updates.unread(current().id)).toHaveLength(1);
      } finally {
        await client.request('projects.delete', { projectId });
      }
    },
  );

  it.each(['before', 'after'])(
    'does not bind a decision to a new Claude launch when approved %s replacement',
    async (when) => {
      const { projectId, current, ask, hook, accept } = await propose('claude');
      try {
        daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
        const { id } = current();
        const original = daemon.sessions.agentTerminal(id)!.id;
        await ask();
        if (when === 'before') await accept();
        await restartDaemon();
        await waitForReopen(id);
        expect(daemon.sessions.agentTerminal(id)!.id).not.toBe(original);
        await hook('SessionStart', { session_id: 'replacement' });
        expect(current().agentSessionId).toBe('replacement');
        if (when === 'after') await accept();
        expect(daemon.projects.updates.isAnswer(id, projectId)).toBe(false);
      } finally {
        await client.request('projects.delete', { projectId });
      }
    },
  );

  it.each(['before Stop', 'after Stop', 'with autopilot'])(
    'delivers the accepted change to Codex when approval answers its question %s',
    async (when) => {
      const { projectId, ask, stop, current, accept, received } = await propose();
      try {
        if (when === 'with autopilot')
          daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
        await ask();
        if (when !== 'before Stop') {
          await stop();
          expect(current()).toMatchObject({ state: 'needs_you', attentionKind: 'question' });
        }
        await accept();
        if (when === 'before Stop') await stop();
        expect(current()).toMatchObject({
          attention: null,
          attentionKind: null,
          attentionOptions: null,
        });
        await received();
      } finally {
        await client.request('projects.delete', { projectId });
      }
    },
  );

  it.each(['before', 'after'])(
    'keeps the approval link when a spooled Stop arrives %s restart',
    async (when) => {
      await restartDaemon(undefined, { spoolDrainMs: 100 });
      const { projectId, ask, hook, current, accept, received } = await propose();
      try {
        daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
        await ask();
        const event = hookEvent(
          'Stop',
          { session_id: 'main' },
          { sessionEnv: current().id, agent: 'codex' },
        );
        const spool = () => writeFileSync(paths.spool, JSON.stringify(event) + '\n');
        if (when === 'before') {
          spool();
          await waitFor(() => current().attentionKind === 'question');
          await restartDaemon();
        } else await restartDaemon(spool);
        await waitForReopen(current().id);
        await hook('SessionStart');
        await accept();
        await received();
      } finally {
        await client.request('projects.delete', { projectId });
      }
    },
  );

  it.each(['live', 'restarted'])(
    'keeps the question for a different decision and sends the answer first (%s)',
    async (mode) => {
      const { projectId, proposeOther, ask, stop, current, accept, received } = await propose();
      try {
        const other = await proposeOther();
        await ask();
        await stop();
        const send = vi.fn(async (_text: string) => true).mockResolvedValueOnce(false);
        if (mode === 'restarted') {
          await restartDaemon();
          await waitForReopen(current().id);
          daemon.sessions.setInbox(current().id, { open: async () => ({ send, close: () => {} }) });
        }
        await accept(other);
        expect(current()).toMatchObject({
          state: 'needs_you',
          attention: 'Approve the new format?',
        });
        await accept();
        if (mode === 'restarted') {
          await waitFor(() => send.mock.calls.length === 2);
          const [changeId] = daemon.projects.updates.unread(current().id).slice(-1);
          for (const [text] of send.mock.calls)
            expect(text).toContain(`read_change({change_id: "${changeId}"})`);
          return;
        }
        await received();
        expect(daemon.projects.updates.unread(current().id)).toHaveLength(1);
      } finally {
        await client.request('projects.delete', { projectId });
      }
    },
  );

  it.each(['question', 'permission'])('leaves a later %s open', async (kind) => {
    const { projectId, ask, call, stop, current, hook, accept } = await propose();
    try {
      await ask();
      if (kind === 'permission') {
        await hook('PermissionRequest', { tool_name: 'Bash', tool_use_id: 'cmd' });
      } else {
        await call('end_turn', { waiting_for: 'answer', question: 'Approve the new format?' });
        await stop();
      }
      const { attention } = current();
      await accept();
      expect(current()).toMatchObject({ state: 'needs_you', attentionKind: kind, attention });
    } finally {
      await client.request('projects.delete', { projectId });
    }
  });

  it.each(['before', 'after'])(
    'does not wake a replacement conversation started %s approval',
    async (when) => {
      const { projectId, ask, stop, current, accept } = await propose();
      try {
        daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
        await ask();
        await stop();
        const { id } = current();
        vi.spyOn(daemon.sessions, 'takesMessage').mockReturnValue(false);
        if (when === 'after') await accept();
        daemon.store.updateSession(id, { agentSessionId: 'other', state: 'idle', attention: null });
        if (when === 'before') await accept();
        expect(daemon.projects.updates.unread(id)).toHaveLength(1);
        expect(daemon.projects.updates.isAnswer(id, projectId)).toBe(false);
      } finally {
        await client.request('projects.delete', { projectId });
      }
    },
  );

  it('keeps the decision pending if the daemon cannot clear its question', async () => {
    const { projectId, ask, stop, current, accept, received } = await propose();
    try {
      await ask();
      await stop();
      const update = daemon.store.updateSession.bind(daemon.store);
      const patch = vi.spyOn(daemon.store, 'updateSession').mockImplementation((id, change) => {
        if (id === current().id && change.attention === null) throw new Error('Write failed');
        update(id, change);
      });
      await expect(accept()).rejects.toThrow('Write failed');
      patch.mockRestore();
      expect(daemon.projects.get(projectId).design!.decisions[0]?.status).toBe('pending');
      expect(current().attentionKind).toBe('question');
      await accept();
      await received();
    } finally {
      await client.request('projects.delete', { projectId });
    }
  });

  it('delivers an approval that was still queued when a different turn started', async () => {
    const { projectId, ask, hook, accept, call, stop, received } = await propose();
    try {
      daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
      await ask();
      await stop();
      const interval = vi.spyOn(daemon.projects, 'noteDueAt').mockReturnValue(Date.now() + 60_000);
      await accept();
      await hook('UserPromptSubmit', { prompt: 'Check the CI result' });
      await call('end_turn', { waiting_for: 'nothing' });
      interval.mockRestore();
      await stop();
      await received();
    } finally {
      await client.request('projects.delete', { projectId });
    }
  });

  it.each(['accepted', 'refused', 'unconfirmed'])(
    'keeps the result of a Codex approval send during shutdown (%s)',
    async (result) => {
      const { projectId, ask, stop, current, accept } = await propose();
      const receipt = Promise.withResolvers<boolean>();
      const { id } = current();
      try {
        await ask();
        await stop();
        const send = vi.fn(() => receipt.promise);
        daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
        await accept();
        await waitFor(() => send.mock.calls.length > 0);
        const restarting = restartDaemon();
        if (result === 'unconfirmed') receipt.reject(new Error('Lost receipt'));
        else receipt.resolve(result === 'accepted');
        await restarting;
        if (result === 'refused')
          expect(daemon.projects.updates.isAnswer(id, projectId)).toBe(true);
        else expect(daemon.projects.updates.next(id)).toBeUndefined();
      } finally {
        receipt.resolve(false);
        await client.request('projects.delete', { projectId });
      }
    },
  );

  it.each(['refused', 'unconfirmed'])(
    'retries only a refused Codex approval before the first hook (%s)',
    async (result) => {
      const { projectId, ask, stop, current, accept } = await propose();
      try {
        daemon.projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
        await ask();
        await stop();
        await restartDaemon();
        const { id } = current();
        await waitForReopen(id);
        const send = vi.fn(async (_text: string) => true);
        if (result === 'refused') send.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
        else send.mockRejectedValueOnce(new Error('Lost receipt'));
        daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
        expect(daemon.sessions.queueOpen(id)).toBe(true);
        const delivery = vi.spyOn(daemon.sessions, 'deliverToAgent');
        await accept();
        const attempts = result === 'refused' ? 3 : 1;
        await waitFor(() => send.mock.calls.length >= attempts);
        expect(await delivery.mock.results.at(-1)!.value).toBe(result === 'refused');
        expect(send).toHaveBeenCalledTimes(attempts);
        const [changeId] = daemon.projects.updates.unread(id);
        expect(send.mock.calls.at(-1)![0]).toContain(`read_change({change_id: "${changeId}"})`);
      } finally {
        await client.request('projects.delete', { projectId });
      }
    },
  );
});

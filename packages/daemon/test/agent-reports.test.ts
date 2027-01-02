import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PROJECT_CHANGED_NOTE, proposalNote, type SessionAlert } from '@sessionhub/protocol';
import { FIRST_SNAPSHOT_WAIT_MS } from '../src/daemon.ts';
import * as transcripts from '../src/agents/transcript.ts';
import { HostRegistry } from '../src/hosts/registry.ts';
import { MARKER_FILE } from '../src/worktrees/hooks.ts';
import { readMainCheckout } from '../src/worktrees/main-checkout-watch.ts';
import { slashed, windowsLacks } from '../../../test/platform.ts';
import { manyGitCommands, waitTimeout } from '../../../test/timeouts.ts';
import { gitTestEnv } from '../src/worktrees/test-repo.ts';
import { FakeCodeHost, prRead } from './fake-code-host.ts';
import { fakeAgentCommand, oneLine, sessionRecord } from './helpers.ts';
import { fakeClaude, fakeCodexAgent, waitFor, waitForAgentArgs } from './review-daemon.ts';
import { START_REPORT_MS } from '../src/sessions/session-service.ts';
import {
  client,
  daemon,
  daemonEnv,
  home,
  hookEvent,
  linkedWorktree,
  repo,
  restartDaemon,
  setConfig,
  snapshotTime,
  startDaemon,
  startSession,
  useDaemon,
} from './daemon-suite.ts';

/** No test runs this long, so a slow Git cannot make the daemon answer without the warning. */
const waitForGit = { reminderTimeoutMs: 600_000 };

describe('hooks and reports of agents', manyGitCommands, () => {
  useDaemon();

  it('starts working when the first Claude hook is a prompt and the cached job is stale', async () => {
    const { session } = await startSession();
    const job = vi.spyOn(daemon.host, 'runsJob').mockReturnValue(false);
    const refresh = vi.spyOn(daemon.host, 'refreshForeground').mockImplementation(async () => {
      job.mockReturnValue(true);
    });
    try {
      await client.request(
        'hooks.event',
        hookEvent(
          'UserPromptSubmit',
          { session_id: 'guide', prompt: 'Write the guide' },
          { sessionEnv: session.id },
        ),
      );
      expect(daemon.sessions.get(session.id)).toMatchObject({ hooksSeen: true, state: 'working' });
    } finally {
      refresh.mockRestore();
      job.mockRestore();
    }
  });

  it('alerts the desktop when a turn ends with a question even without a code host', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Ship' }, env));
    await client.request('mcp.call', {
      caller: { ...env, parentPid: 0 },
      tool: 'end_turn',
      args: { waiting_for: 'answer', question: 'Which branch?' },
    });
    await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
    const [waiting] = await client.request('sessions.list', {});
    expect(waiting).toMatchObject({ state: 'needs_you', attention: 'Which branch?' });
    await vi.waitFor(() =>
      expect(alerts).toEqual([
        {
          sessionId: session.id,
          title: expect.stringContaining(waiting!.title),
          body: 'Which branch?',
          prompt: true,
        },
      ]),
    );
  });

  it('gives a private message back to the owner when the turn ends without a reply', async () => {
    await daemon.stop();
    await startDaemon({ hosts: new HostRegistry([new FakeCodeHost()]) });
    const { session } = await startSession();
    const url = 'https://github.com/acme/widgets/pull/2';
    const key = 'github:acme/widgets#2';
    const read = prRead();
    const id = read.detail.comments.at(-1)!.id;
    daemon.store.addArtifact(session.id, { kind: 'pr', title: '#2', url });
    daemon.store.saveHostItem(key, {
      kind: 'pr',
      title: read.title,
      detail: read.detail,
      fetchedAt: Date.now(),
      final: false,
    });
    const env = { sessionEnv: session.id };
    const hook = (event: string, payload = {}) =>
      client.request('hooks.event', hookEvent(event, payload, env));
    const turn = async () => {
      const item = (await client.request('git.get', { sessionId: session.id })).items[0]!;
      const has = (entries: Array<{ id: string }> = []) => entries.some((e) => e.id === id);
      return { owner: has(item.waiting), agent: has(item.withAgent) };
    };
    await hook('UserPromptSubmit', { prompt: 'Ship' });
    const thread = await client.request('git.ask', {
      key,
      sessionId: session.id,
      entry: { kind: 'comment', id },
      body: 'Merge it.',
      fix: false,
    });
    expect(await turn()).toEqual({ owner: false, agent: true });
    await hook('Stop', { stop_hook_active: true });
    expect(await turn()).toEqual({ owner: true, agent: false });
    const prompt = `[sessionhub comment -${thread.messages.at(-1)!.id} · ${url} comment]\nMerge it.`;
    await hook('UserPromptSubmit', { prompt });
    expect(await turn()).toEqual({ owner: false, agent: true });
    await hook('Interrupt');
    expect(await turn()).toEqual({ owner: true, agent: false });
  });

  it('keeps command arguments out of permission alerts and sends one per pending call', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const env = { sessionEnv: session.id };
    const request = (id: string) =>
      client.request(
        'hooks.event',
        hookEvent(
          'PermissionRequest',
          {
            tool_name: 'Bash',
            tool_use_id: id,
            tool_input: { command: 'print private-value' },
          },
          env,
        ),
      );
    await request('one');
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    expect(alerts[0]!.body).toMatch(/permission/i);
    expect(JSON.stringify(alerts)).not.toContain('private-value');
    await client.request(
      'hooks.event',
      hookEvent(
        'Notification',
        {
          notification_type: 'permission_prompt',
          tool_use_id: 'one',
          message: 'Please grant permission',
        },
        env,
      ),
    );
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await request('two');
    await request('three');
    await vi.waitFor(() => expect(alerts).toHaveLength(3));
    await client.request('hooks.event', hookEvent('PostToolUse', { tool_use_id: 'three' }, env));
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(3);
    daemon.claude.recordPermissionAnswer(daemon.sessions.get(session.id), true);
    await client.request('hooks.event', hookEvent('PostToolUse', { tool_use_id: 'two' }, env));
    await client.request('sessions.list', {});
    expect(JSON.stringify(alerts)).not.toContain('private-value');
    expect(alerts).toHaveLength(3);
  });

  it.each([true, false])(
    'alerts for both permissions in one tick (tool IDs: %s)',
    async (identified) => {
      const { session } = await startSession();
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const at = Date.now();
      for (const index of [0, 1]) {
        daemon.claude.handle(
          hookEvent(
            'PermissionRequest',
            { tool_name: 'Edit', tool_use_id: identified ? String(index) : undefined },
            { sessionEnv: session.id, at: at + index },
          ),
        );
      }
      await vi.waitFor(() => expect(alerts).toHaveLength(2));
    },
  );

  it.each([
    { events: ['PreToolUse', 'PermissionRequest', 'PreToolUse', 'PermissionRequest'] },
    { events: ['PreToolUse', 'PreToolUse', 'PermissionRequest', 'PermissionRequest'] },
  ])('alerts for both anonymous questions once with $events', async ({ events }) => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const question = { tool_name: 'AskUserQuestion' };
    let at = Date.now();
    for (const event of events) {
      daemon.claude.handle(hookEvent(event, question, { sessionEnv: session.id, at: at++ }));
    }
    await vi.waitFor(() => expect(alerts).toHaveLength(2));
  });

  it('keeps the text of each dialog when two arrive in one tick', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    for (const message of ['Choose setup', 'Choose scope']) {
      daemon.claude.handle(
        hookEvent(
          'Notification',
          { notification_type: 'elicitation_dialog', message },
          { sessionEnv: session.id },
        ),
      );
    }
    await vi.waitFor(() => expect(prompts).toEqual(['Choose setup', 'Choose scope']));
  });

  it('keeps the original question alert when a permission temporarily covers it', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    const env = { sessionEnv: session.id };
    const question = {
      tool_name: 'AskUserQuestion',
      tool_use_id: 'question',
      tool_input: { questions: [{ question: 'Where next?' }] },
    };
    const edit = { tool_name: 'Edit', tool_use_id: 'edit' };
    await client.request('hooks.event', hookEvent('PreToolUse', question, env));
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    await client.request('hooks.event', hookEvent('PermissionRequest', edit, env));
    await vi.waitFor(() => expect(prompts).toHaveLength(2));
    await client.request('hooks.event', hookEvent('PostToolUse', edit, env));
    await client.request('sessions.list', {});
    expect(prompts).toEqual([
      expect.stringContaining('Where next?'),
      expect.stringMatching(/permission/i),
    ]);
  });

  it('ends a permission request that the owner allows in the terminal while the command runs', async () => {
    const { session } = await startSession();
    const env = { sessionEnv: session.id };
    const transcript = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
    writeFileSync(transcript, '');
    const request = { tool_name: 'Bash', tool_input: { command: 'sleep 60' } };
    const call = { ...request, tool_use_id: 'sleep', transcript_path: transcript };
    await client.request('hooks.event', hookEvent('PreToolUse', call, env));
    await client.request('hooks.event', hookEvent('PermissionRequest', request, env));
    expect(daemon.sessions.get(session.id).state).toBe('needs_you');
    writeFileSync(transcript, '{"type":"call-started","toolUseId":"sleep"}\n');
    await vi.waitFor(
      () =>
        expect(daemon.sessions.get(session.id)).toMatchObject({
          state: 'working',
          attention: null,
        }),
      { timeout: 5000 },
    );
  });

  it('does not alert for a question when a reminder keeps the agent working', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Ship' }, env));
    await client.request('mcp.call', {
      caller: { ...env, parentPid: 0 },
      tool: 'end_turn',
      args: { waiting_for: 'answer', question: 'Which branch?' },
    });
    const check = Promise.withResolvers<string>();
    vi.spyOn(daemon['checkoutWatch'], 'check').mockReturnValueOnce(check.promise);
    const answer = client.request('hooks.event', hookEvent('Stop', {}, env));
    await waitFor(() => daemon.sessions.get(session.id).state === 'needs_you');
    daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
    check.resolve('The main checkout changed.');
    expect((await answer)?.stdout).toContain('block');
    expect(prompts).toEqual([]);
  });

  it('alerts once per prompt and again after the session resumes, leaving reviews to Git', async () => {
    const { session } = await startSession();
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    const change = async (patch: Partial<ReturnType<typeof sessionRecord>>) => {
      daemon.store.updateSession(session.id, patch);
      daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
      await client.request('sessions.list', {});
    };
    await change({ state: 'needs_you', attentionKind: 'review', attention: 'New comment' });
    await change({ attentionKind: 'question', attention: 'Push?' });
    await change({ title: 'Renamed' });
    await change({ state: 'working', attention: null });
    await change({ state: 'needs_you', attentionKind: 'question', attention: 'Push?' });
    expect(prompts).toEqual(['Push?', 'Push?']);
  });

  it('does not replay a prompt that arrived with notifications disabled', async () => {
    const { session } = await startSession();
    const { reviews } = await client.request('config.get', {});
    const prompts: string[] = [];
    client.on('session.alert', ({ body }) => prompts.push(body));
    await setConfig({
      reviews: { ...reviews, notifications: { ...reviews.notifications, enabled: false } },
    });
    daemon.store.updateSession(session.id, { state: 'needs_you', attention: 'Continue?' });
    daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
    await setConfig({ reviews });
    daemon.notifier.emit('changed', { topic: 'sessions', sessionId: null });
    await client.request('sessions.list', {});
    expect(prompts).toEqual([]);
  });

  it('does not repeat an alert when a pending permission is redisplayed', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const tool = { tool_name: 'Edit', tool_use_id: 'edit' };
    const hook = (event: string) =>
      client.request('hooks.event', hookEvent(event, tool, { sessionEnv: session.id }));
    await hook('PermissionRequest');
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    await hook('PermissionRequest');
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await hook('PostToolUse');
    await hook('PermissionRequest');
    await vi.waitFor(() => expect(alerts).toHaveLength(2));
  });

  it('does not replay an outside permission reminder after a daemon restart', async () => {
    const alerts: SessionAlert[] = [];
    const listen = () => client.on('session.alert', (alert) => alerts.push(alert));
    listen();
    const tool = { session_id: 'outside', cwd: repo, tool_name: 'Edit', tool_use_id: 'edit' };
    const reminder = () =>
      client.request(
        'hooks.event',
        hookEvent('Notification', {
          ...tool,
          notification_type: 'permission_prompt',
          message: 'Allow editing?',
        }),
      );
    await client.request('hooks.event', hookEvent('PermissionRequest', tool));
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    await reminder();
    await restartDaemon();
    listen();
    await reminder();
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await client.request(
      'hooks.event',
      hookEvent('PermissionRequest', { ...tool, tool_use_id: 'other' }),
    );
    await vi.waitFor(() => expect(alerts).toHaveLength(2));
  });

  it('alerts once for a redisplayed question and again for changed text or a new call', async () => {
    const { session } = await startSession();
    const alerts: SessionAlert[] = [];
    client.on('session.alert', (alert) => alerts.push(alert));
    const ask = (event: string, id: string, question: string) =>
      client.request(
        'hooks.event',
        hookEvent(
          event,
          {
            tool_name: 'AskUserQuestion',
            tool_use_id: id,
            tool_input: { questions: [{ question }] },
          },
          { sessionEnv: session.id },
        ),
      );
    await ask('PreToolUse', 'first', 'Deploy?');
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    await ask('PermissionRequest', 'first', 'Deploy?');
    await ask('PermissionRequest', 'first', 'Deploy?');
    await client.request('sessions.list', {});
    expect(alerts).toHaveLength(1);
    await ask('PermissionRequest', 'first', 'Retry?');
    await ask('PermissionRequest', 'second', 'Retry?');
    await vi.waitFor(() =>
      expect(alerts.map(({ body }) => body)).toEqual([
        'Asks: Deploy?',
        'Asks: Retry?',
        'Asks: Retry?',
      ]),
    );
  });

  it.each([false, true])(
    'alerts with the revised question when the hooks differ (first alert delivered: %s)',
    async (delivered) => {
      const { session } = await startSession();
      const prompts: string[] = [];
      client.on('session.alert', ({ body }) => prompts.push(body));
      const ask = (event: string, question: string) =>
        daemon.claude.handle(
          hookEvent(
            event,
            {
              tool_name: 'AskUserQuestion',
              tool_use_id: 'first',
              tool_input: { questions: [{ question }] },
            },
            { sessionEnv: session.id },
          ),
        );
      ask('PreToolUse', 'Deploy?');
      if (delivered) await vi.waitFor(() => expect(prompts).toEqual(['Asks: Deploy?']));
      ask('PermissionRequest', 'Retry?');
      const expected = delivered ? ['Asks: Deploy?', 'Asks: Retry?'] : ['Asks: Retry?'];
      await vi.waitFor(() => expect(prompts).toEqual(expected));
      ask('PermissionRequest', 'Retry?');
      await client.request('sessions.list', {});
      expect(prompts).toEqual(expected);
    },
  );

  it('shows a waiting session with a failed check as needing the owner in the list and the overview', async () => {
    client.close();
    await daemon.stop();
    await startDaemon({ hosts: new HostRegistry([new FakeCodeHost()]) });
    const { session } = await startSession();
    const oid = '3f2a9c1d0e';
    const check = { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED' };
    const nodes = [{ ...check, conclusion: 'FAILURE', detailsUrl: null, databaseId: 1 }];
    const read = prRead({
      headRefOid: oid,
      commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: { nodes } } } }] },
    } as never);
    const url = 'https://github.com/acme/widgets/pull/5';
    daemon.store.addArtifact(session.id, { kind: 'pr', title: '#5', url });
    daemon.store.saveHostItem('github:acme/widgets#5', {
      ...read,
      fetchedAt: Date.now(),
      final: false,
    });
    const wait = { state: 'waiting', attention: 'a review', waitingSince: 1 } as const;
    daemon.store.updateSession(session.id, wait);
    const shown = { state: 'needs_you', attention: 'widgets #5: lint failed' };
    expect(await client.request('sessions.list', {})).toMatchObject([shown]);
    const overview = await client.request('overview.get', { sessionId: session.id });
    expect(overview.session).toMatchObject(shown);
    // The restart check still sees the wait that a restart would cut off.
    expect((await client.request('restart.status', {})).midTurn).toMatchObject([wait]);
  });

  it('keeps the current question and latest message in the overview without sending activity', async () => {
    const sessionId = 'parent';
    const attention = 'Continue?';
    daemon.store.insertSession(
      sessionRecord({ id: sessionId, state: 'needs_you', attentionKind: 'question', attention }),
    );
    daemon.store.insertSession(sessionRecord({ id: 'child', parentId: sessionId }));
    daemon.store.addActivity(sessionId, attention, 'attention', 3);
    daemon.store.addActivity(sessionId, attention, 'attention', 4);
    daemon.store.addOwnerMessage(sessionId, 'older message', 5);
    const [message] = daemon.store.activityOf([sessionId]);
    for (let i = 0; i < 50; i++) daemon.store.addActivity(sessionId, 'event', 'info', 6);
    daemon.store.addOwnerMessage('child', 'to the child', 7);
    daemon.store.addActivity('child', attention, 'attention', 8);

    const overview = await client.request('overview.get', { sessionId, pagedActivity: true });
    expect(overview).toMatchObject({
      activity: [],
      activitySummary: {
        attentionAt: 4,
        latestOwnerMessageId: message!.id,
        ownerMessageMaxId: message!.id,
      },
    });
    const all = await client.request('activity.list', { sessionId, filter: 'all' });
    expect(all.entries).toHaveLength(50);
    expect(all.entries[0]!.sessionId).toBe('child');
    const { at, id } = all.entries.at(-1)!;
    const older = await client.request('activity.list', {
      sessionId,
      filter: 'all',
      before: { at, id },
    });
    expect(older.entries).toContainEqual(message);
    expect(await client.request('activity.list', { sessionId, filter: 'mine' })).toEqual({
      entries: [message],
      hasOlder: false,
      ownerMessageMaxId: message!.id,
    });
    const legacy = await client.request('overview.get', { sessionId });
    expect(legacy.activity).toContainEqual(message);
    expect(legacy.activitySummary).toBeUndefined();
  });

  it('types a comment into the agent with a reference it can answer', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    let output = '';
    client.on('terminal.data', ({ data }) => (output += data));
    await client.request('terminals.attach', { terminalId: terminal!.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const thread = await client.request('threads.create', {
      sessionId: session.id,
      root: repo,
      path: 'restore.go',
      fromLine: 3,
      toLine: 4,
      body: 'Return the error here.',
    });
    expect(thread.messages).toMatchObject([{ author: 'you', body: 'Return the error here.' }]);
    await waitFor(() =>
      output.includes(`got: [sessionhub comment ${thread.id} · restore.go lines 3-4]`),
    );
  });

  it('answers the Stop of a turn that changed files without reports with one reminder', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('backup.sh');
    // The reminder keeps the turn going.
    expect(daemon.sessions.get(session.id).state).toBe('working');
  });

  describe('artifact reminders at Stop', () => {
    const saved = 'http://localhost:6006/?path=/story/list--full';
    const missing = 'http://localhost:6006/?path=/story/list--empty';

    async function preview(url = saved) {
      const { session } = await startSession();
      const sessionId = session.id;
      const hook = (event: string, payload: Record<string, unknown>) =>
        client.request('hooks.event', hookEvent(event, payload, { sessionEnv: sessionId }));
      const call = (tool: string, args: Record<string, unknown>) =>
        client.request('mcp.call', { caller: { sessionEnv: sessionId, parentPid: 0 }, tool, args });
      await hook('UserPromptSubmit', { prompt: 'Compare the previews' });
      await call('add_artifact', { kind: 'other', title: 'Full list', url });
      await call('end_turn', { waiting_for: 'nothing' });
      return { sessionId, stop: (payload: Record<string, unknown>) => hook('Stop', payload) };
    }

    it('asks once about a missing preview even after the agent saved another and called end_turn', async () => {
      const { sessionId, stop } = await preview();
      const reply = { last_assistant_message: `Compare [full](${saved}) and [empty](${missing}).` };
      const answer = await stop(reply);
      expect(answer).not.toBeNull();
      const { decision, reason } = JSON.parse(answer!.stdout);
      expect(decision).toBe('block');
      expect(reason).toContain('add_artifact');
      expect(reason).toContain('show_artifacts');
      expect(reason).toContain('up to ten');
      expect(reason).not.toContain(missing);
      const overview = await client.request('overview.get', { sessionId });
      expect(overview.artifacts.map((item) => item.url)).toEqual([saved]);
      expect(overview.artifactRequest).toBeNull();
      expect(await stop({ ...reply, stop_hook_active: true })).toBeNull();
    });

    it('recognizes saved links from the session and its children and skips code blocks', async () => {
      const { sessionId, stop } = await preview();
      daemon.store.insertSession(sessionRecord({ id: 'child', parentId: sessionId }));
      const child = 'https://example.org/preview(v2)';
      daemon.store.addArtifact('child', { kind: 'other', title: 'Preview', url: child });
      const reply = `[Full](${saved}) or (${child}).\n\n~~~\n${missing}\n~~~`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('checks a referenced preview and ignores an unused link definition', async () => {
      const { stop } = await preview();
      const reply = `Try [the list][full] or \`${saved}\`.\n\n[full]: ${saved}\n[unused]: ${missing}`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each([
      `See the list[^demo].\n\n[^demo]: [Preview](${missing})`,
      `See the list[^demo].\n\n[^demo]: More details.\n\n    Try ${missing}.`,
      `See the list[^DEMO].\n\n[^demo]: [Preview](${missing})`,
      `See the list[^first].\n\n[^first]: See [^second].\n\n[^second]: [Preview](${missing})`,
    ])('checks previews in a referenced footnote (%s)', async (reply) => {
      const { stop } = await preview();
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each([
      `See the list[^demo].\n\n[^demo]: [Preview](${saved})\n[^unused]: Try ${missing}.`,
      `See the list.\n\n[^unused]: See [^second].\n\n[^second]: Try ${missing}.`,
      `See the list[^demo].\n\n[^demo]:\n    ~~~\n    ${missing}\n    ~~~`,
      `Example \`[^demo]\`.\n\n[^demo]: Try ${missing}.`,
    ])('skips unused footnotes and examples in a footnote (%s)', async (reply) => {
      const { stop } = await preview();
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['a}b', 'a}', '{draft}', 'a}b{c}'])(
      'matches braces in a bare URL against the saved encoded path %s',
      async (part) => {
        const base = 'https://example.org/items/';
        const { stop } = await preview(base + encodeURIComponent(part));
        expect(await stop({ last_assistant_message: `Try ${base}${part}.` })).toBeNull();
      },
    );

    it('checks the rest of the URL when only the prefix before a brace is saved', async () => {
      const { stop } = await preview();
      const reply = `Try ${saved}}draft.`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('recognizes saved URLs surrounded by quotes, brackets and table cells', async () => {
      const { stop } = await preview();
      const reply = `Try '${saved}' or [${saved}]. (See ${saved}.)\n\n|Page|URL|\n|---|---|\n|Full|${saved}|`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['|', '%7c'])('matches a pipe in a bare URL to a saved %s', async (pipe) => {
      const { stop } = await preview(`${saved}${pipe}draft&amp;tab=*full*view`);
      const reply = `Try ${saved}|draft&amp;tab=*full*view.`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['*', '__', '___', '_**'])(
      'matches the rendered link when a pipe is followed by paired %s markers',
      async (mark) => {
        const { stop } = await preview(`${saved}%7C${mark}draft`);
        const reply = `Try ${saved}|${mark}draft${[...mark].reverse().join('')}.`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('asks about a bare URL when only the prefix before a pipe is saved', async () => {
      const { stop } = await preview();
      const reply = `Try ${saved}|draft.`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('keeps a trailing pipe in a bare URL outside a table', async () => {
      const { stop } = await preview('https://example.org/items/draft%7C');
      const reply = 'Try https://example.org/items/draft|.';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['|', '%5C%7C'])(
      'recognizes an escaped pipe saved as %s in prose and a table cell',
      async (pipe) => {
        const { stop } = await preview(`${saved}${pipe}draft`);
        const url = `${saved}\\|draft`;
        const reply = `Try ${url}.\n\n|URL|Page|\n|---|---|\n|${url}|Full|`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('distinguishes an ordinary pipe from an encoded backslash and pipe', async () => {
      const { stop } = await preview(`${saved}%5C%7Cdraft`);
      const reply = `Try ${saved}|draft.`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('checks the links on both sides of a table separator', async () => {
      const { stop } = await preview();
      const reply = `Full|Empty\n---|---\n${saved}|${missing}`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('checks a bare www link when the reply contains no scheme', async () => {
      const { stop } = await preview();
      const reply = 'Try **www.example.org/preview**.';
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each([
      'Try www\\.example.org/preview.',
      'Try `www.example.org/preview`.',
      'Try `WWW.example.org/preview`.',
    ])('checks the HTTP destination of %s', async (reply) => {
      const { stop } = await preview();
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      const registered = await preview('http://www.example.org/preview');
      expect(await registered.stop({ last_assistant_message: reply })).toBeNull();
    });

    it('skips email addresses and commands with www in code spans', async () => {
      const { stop } = await preview();
      const reply = '`www.team@example.org` or `me@www.example.org` or `curl www.example.org`';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('keeps literal punctuation and an @ sign in a www code span', async () => {
      const { stop } = await preview('http://www.example.org/@team');
      const reply = 'Try `www.example.org/@team!`.';
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      const registered = await preview('http://www.example.org/@team!');
      expect(await registered.stop({ last_assistant_message: reply })).toBeNull();
    });

    it('matches a www link to its HTTP destination and skips addresses in email and code', async () => {
      const { stop } = await preview('http://www.example.org/list?q=1&amp;tab=edit');
      const reply =
        'Try WWW.example.org/list?q=1&amp;tab=edit. Send to me@www.other.org.\n\n~~~\nwww.other.org\n~~~';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each([
      'www.team@example.org',
      'WWW.Name+notifications@example.org',
      'team+www.preview@example.org',
      'team@sub.www.example.org',
      'team@dept-www.example.org',
      'mailto:www.team@example.org',
    ])('ignores www inside the email address %s', async (address) => {
      const { stop } = await preview();
      expect(await stop({ last_assistant_message: `Contact ${address}.` })).toBeNull();
    });

    it('skips an email address at the end of an emphasized sentence', async () => {
      const { stop } = await preview();
      const reply = '_Contact www.team@example.org_';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('checks a www preview immediately after an email address', async () => {
      const reply = 'Contact www.team@example.org,www.example.org/preview';
      const savedPreview = await preview('http://www.example.org/preview');
      expect(await savedPreview.stop({ last_assistant_message: reply })).toBeNull();
      const { stop } = await preview();
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each([
      'www.example.org/@team',
      'www.example.org/?contact=user@example.org',
      'https://www.name@example.org/preview',
    ])('still checks a web address containing an @ sign (%s)', async (url) => {
      const { stop } = await preview();
      expect((await stop({ last_assistant_message: `Try ${url}.` }))?.stdout).toContain(
        'add_artifact',
      );
    });

    it('distinguishes www links with different paths', async () => {
      const { stop } = await preview('http://www.example.org/items');
      const reply = 'Compare www.example.org/items and www.example.org/items/new.';
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('keeps a closing bracket inside a URL when more path text follows', async () => {
      const { stop } = await preview('https://example.org/items/a%5Db');
      expect(
        await stop({ last_assistant_message: 'Try https://example.org/items/a]b.' }),
      ).toBeNull();
    });

    it('does not match only the prefix before an internal bracket', async () => {
      const { stop } = await preview('https://example.org/items/a');
      const reply = 'Try https://example.org/items/a]b.';
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('accepts the destination the desktop renders for a bare URL ending in a bracket', async () => {
      const { stop } = await preview('https://example.org/items/%5Bdraft');
      const reply = 'Try https://example.org/items/[draft].';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['[draft](v2)', '[draft][ref]'])(
      'recognizes both the typed and rendered bracketed path %s',
      async (path) => {
        const base = 'https://example.org/items/';
        const reply = `Try ${base}${path}.`;
        for (const url of [base + path, base + '%5Bdraft']) {
          const { stop } = await preview(url);
          expect(await stop({ last_assistant_message: reply })).toBeNull();
        }
      },
    );

    it.each([
      ['[team]/[draft](v2)', '%5Bteam%5D/%5Bdraft'],
      ['[team][draft](v2)', '%5Bteam'],
      ['[team]/[project]/[draft](v2)', '%5Bteam%5D/%5Bproject%5D/%5Bdraft'],
    ])(
      'recognizes the typed and rendered paths with multiple brackets in %s',
      async (path, rendered) => {
        const base = 'https://example.org/items/';
        for (const suffix of [path, rendered]) {
          const { stop } = await preview(base + suffix);
          expect(await stop({ last_assistant_message: `Try ${base}${path}.` })).toBeNull();
        }
      },
    );

    it('still checks the segment after a saved bracketed prefix', async () => {
      const { stop } = await preview('https://example.org/items/[team]/');
      const reply = 'Try https://example.org/items/[team]/[draft](v2).';
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('checks a second destination after multiple bracketed segments', async () => {
      const { stop } = await preview('https://example.org/items/[team]/[draft');
      const reply = `Try https://example.org/items/[team]/[draft](${missing})`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('still finds a second web link immediately after a bracketed path', async () => {
      const { stop } = await preview('https://example.org/items/%5Bdraft');
      const reply = `Try https://example.org/items/[draft](${missing})`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('preserves the final bracket in an explicit Markdown destination', async () => {
      const { stop } = await preview('https://example.org/items/%5Bdraft');
      const reply = '[Try](https://example.org/items/[draft])';
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each(['[::1]', '[2001:db8::]'])(
      'keeps the closing bracket on bare IPv6 host %s',
      async (host) => {
        const { stop } = await preview();
        expect((await stop({ last_assistant_message: `Try http://${host}.` }))?.stdout).toContain(
          'add_artifact',
        );
      },
    );

    it.each(['https://example.org/items/[draft]', 'http://[::1]:6006/?item[]=1#view[2]'])(
      'recognizes a saved bracketed URL in Markdown and prose (%s)',
      async (url) => {
        const { stop } = await preview(url);
        const reply = `[Preview](${url}) or ${url}.`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('matches a saved bracketed URL with lowercase escapes to a plain URL', async () => {
      const { stop } = await preview('https://example.org/items/%5bdraft%5d!');
      const reply = 'Try https://example.org/items/[draft]!.';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('distinguishes different bracketed URLs', async () => {
      const { stop } = await preview('https://example.org/items/[draft]');
      const reply = '[Preview](https://example.org/items/[final])';
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each([
      'Try <a href="http://localhost:6006/">preview</a>.',
      'Try <a href="https&#58;//example.org/preview">preview</a>.',
      `Open <A title="List > preview" HREF='${missing}'>the list</A>.`,
      '<details>\n<a href=https://example.org/preview>preview</a>\n</details>',
      `Try <a href="${saved}">the list</a> or ${missing}.`,
    ])('asks for an unsaved preview in a reply with HTML (%s)', async (reply) => {
      const { stop } = await preview();
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('checks the decoded HTML destination and skips the label and other attributes', async () => {
      const { stop } = await preview(`${saved}&view=full`);
      const reply = `Try <a data-href="${missing}" href="${saved}&amp;view=full">${missing}</a>.`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['Try ', '', '<div>'])(
      'keeps a code span in an HTML anchor label across paragraphs after %j',
      async (prefix) => {
        const { stop } = await preview();
        const reply = `${prefix}<a href="${saved}">\n\n\`${missing}\`\n\n</a>`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it.each([
      `Try <a href="${saved}">the list\n\n${missing}</a>`,
      `<a href="${saved}">\n\n[Preview](${missing})\n\n</a>`,
      `<a href="${saved}">\n\nthe list\n\n</a>\n\n\`${missing}\``,
      `Try <a href="${saved}">the list\n\nmore</a> or \`${missing}\``,
    ])('checks a separate destination across HTML anchor blocks (%s)', async (reply) => {
      const { stop } = await preview();
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('ignores HTML examples, comments and non-web destinations', async () => {
      const { stop } = await preview();
      const link = `<a href="${missing}">preview</a>`;
      const reply = `Example: \`${link}\` <!-- ${link} --> <a href="#section">Section</a>\n\n~~~html\n${link}\n~~~`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each([
      '[Preview](https&#58;//example.org/draft)',
      '[Preview](https&colon;&sol;&sol;example.org/draft)',
      '[Preview][draft]\n\n[draft]: &#104;ttps://example.org/draft',
      'Try https\\://example.org/draft.',
      'Try http&colon;//localhost:6006/preview.',
      '[Preview](https:\\/\\/example.org/draft)',
    ])('finds a missing preview when Markdown encodes the URL scheme (%s)', async (reply) => {
      const { stop } = await preview();
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('skips saved encoded destinations and examples with encoded schemes', async () => {
      const { stop } = await preview('https://example.org/draft');
      const reply =
        '[Preview](https&#58;//example.org/draft) or `[example](https&colon;//example.org/other)`';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('decodes query entities when the scheme is escaped', async () => {
      const { stop } = await preview('https://example.org/draft?a=1&b=2');
      const reply = 'Try https\\://example.org/draft?a=1&amp;b=2.';
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('keeps literal entities inside a saved bare URL', async () => {
      const url = `${saved}&amp;view=edit`;
      const { stop } = await preview(url);
      expect(await stop({ last_assistant_message: `Try ${url}.` })).toBeNull();
    });

    it('distinguishes a bare URL from an encoded Markdown destination', async () => {
      const { stop } = await preview(`${saved}&view=edit`);
      const url = `${saved}&amp;view=edit`;
      const reply = `[Saved](${url}) or ${url}.`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each(['&amp;', '&copy;', '&gt;'])(
      'asks about a terminal entity %s when only the base URL is saved',
      async (entity) => {
        const base = 'https://example.org/preview';
        const { stop } = await preview(base);
        const reply = `Try ${base}${entity} now.`;
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      },
    );

    it.each(['&amp;', '&frac12;', '&#38;', '&#x26;'])(
      'keeps the semicolon of a terminal entity %s',
      async (entity) => {
        const { stop } = await preview(saved + entity.slice(0, -1));
        const reply = `Try ${saved}${entity}.`;
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      },
    );

    it('recognizes a saved terminal entity before sentence punctuation', async () => {
      const url = `${saved}&amp;`;
      const { stop } = await preview(url);
      expect(await stop({ last_assistant_message: `Try ${url}.` })).toBeNull();
    });

    it('ignores a closing entity after a saved bare link', async () => {
      const { stop } = await preview();
      const reply = `Try &lt;${saved}&gt;.`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['~', '~~'])('recognizes saved previews inside %s strikethrough', async (mark) => {
      const { stop } = await preview();
      const reply = `See ${mark}old preview ${saved}${mark}.`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('preserves a literal tilde in a Markdown destination', async () => {
      const { stop } = await preview();
      const reply = `[Preview](${saved}~)`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('preserves punctuation in saved Markdown destinations in long replies', async () => {
      const url = `${saved}?!`;
      const { stop } = await preview(url);
      const reply = `${'report\n'.repeat(6000)}[Full](${url}), <${url}> or \`${url}\`.`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each([`[Full](${saved}!)`, `<${saved}?>`, `\`${saved}.\``])(
      'distinguishes an unsaved destination from a saved one without punctuation in %s',
      async (link) => {
        const { stop } = await preview();
        const reply = `${'report\n'.repeat(6000)}${link}`;
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      },
    );

    it.each(['short', 'long'])(
      'keeps URL punctuation before a sentence ends in a %s reply',
      async (size) => {
        const url = `${saved}?!`;
        const { stop } = await preview(url);
        const prefix = size === 'long' ? 'report\n'.repeat(6000) : '';
        const reply = `${prefix}Try ${url} now. See **${url}.** Or ${url}.`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('still finds a preview next to a long report', async () => {
      const { stop } = await preview();
      const reply = `[Preview](${missing})\n\n~~~\n${'report\n'.repeat(6000)}~~~`;
      const answer = await stop({ last_assistant_message: reply });
      expect(answer?.stdout).toContain('add_artifact');
    });

    it.each(['long', 'dense', 'repeated'])(
      'recognizes escaped URLs and emphasis around saved previews in a %s reply',
      async (kind) => {
        const prefix = kind === 'long' ? 'report\n'.repeat(6000) : '*'.repeat(600) + ' ';
        const url = `${saved}(v2)_full`;
        const { stop } = await preview(url);
        const escaped = `${saved}\\(v2\\)\\_full`;
        const links = `[Full](${escaped}) or **Preview: ${url}**. Try **_${escaped}_**.`;
        const reply = kind === 'repeated' ? (links + '\n').repeat(100) : prefix + links;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('keeps literal Markdown characters in saved destinations and code spans', async () => {
      const url = `${saved}*_&amp;`;
      const { stop } = await preview(url);
      const reply = `${'x'.repeat(33000)} [Preview](${saved}*_&amp;amp;) or \`${url}\`.`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('still detects a missing escaped preview next to a saved link in a long line', async () => {
      const { stop } = await preview();
      const reply = `${'x'.repeat(33000)} **Preview: ${saved}** or [Other](${saved}\\)).`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each(['*item*', '**item**', '_item_', '__item__'])(
      'recognizes a saved URL containing %s inside outer emphasis',
      async (part) => {
        const url = `${saved}/${part}/preview`;
        const { stop } = await preview(url);
        const reply = `**Try ${url}** or ${url}.`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('finds a missing URL when only the prefix before emphasis markers is saved', async () => {
      const { stop } = await preview();
      const reply = `Try ${saved}*draft*view.`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('does not drop a literal suffix after earlier emphasis closes', async () => {
      const { stop } = await preview();
      const reply = `${'x'.repeat(33000)} **Preview**: ${saved}*`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each(['foo_bar_', 'foo__bar__', '_draft_/foo_', 'foo_bar\\_'])(
      'preserves literal trailing underscores in %s',
      async (path) => {
        const url = 'https://example.org/' + path.replace('\\', '');
        const reply = `Try https://example.org/${path} now.`;
        const { stop } = await preview(url.replace(/_+$/, ''));
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
        const registered = await preview(url);
        expect(await registered.stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('decodes an escaped parenthesis in a destination wrapped in angle brackets', async () => {
      const { stop } = await preview(`${saved})`);
      const reply = `${'x'.repeat(33000)} [Preview](<${saved}\\)>) or <${saved})>.`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each([
      `**Try\n${saved}**`,
      `> **Try\r\n> ${saved}**`,
      `- *Try\n  ${saved}*`,
      `[Compare with\n${missing}](\n${saved}\n)`,
      `Try [the list][full].\n\n[full]:\n  ${saved}\n[unused]: ${missing}`,
      `Example: \`curl\n${missing}\`. Try ${saved}.`,
    ])('skips saved links and examples in multiline Markdown (%s)', async (sample) => {
      const { stop } = await preview();
      const reply = `${'report\n'.repeat(6000)}\n${sample}`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each([
      `[Try](\n  ${saved}!\n)`,
      `[Try][preview]\n\n[preview]:\n  ${saved}!`,
      `\`\n${saved}!\n\``,
    ])('keeps punctuation in a missing multiline destination (%s)', async (sample) => {
      const { stop } = await preview();
      const reply = `${'report\n'.repeat(6000)}\n${sample}`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each(['a)b', 'a))b', 'a)/preview', 'a).html', 'a)?tab=full', 'a)#view', 'a(v2))b'])(
      'keeps an internal closing parenthesis in a saved bare link (%s)',
      async (part) => {
        const url = `https://example.org/items/${part}`;
        const { stop } = await preview(url);
        const reply = `Try ${url}. See (${url}) or **${url}**.`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it.each(['a)b', 'a%5C)b'])(
      'recognizes an escaped internal parenthesis saved as %s',
      async (part) => {
        const { stop } = await preview(`https://example.org/items/${part}`);
        const reply = 'Try https://example.org/items/a\\)b.';
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it('checks the part after a closing parenthesis when only the prefix is saved', async () => {
      const { stop } = await preview();
      const reply = `Try ${saved})draft.`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('keeps balanced parentheses and excludes outer punctuation', async () => {
      const url = 'https://example.org/items/a(v2)';
      const { stop } = await preview(url);
      expect(await stop({ last_assistant_message: `See ((${url})).` })).toBeNull();
    });

    it('recognizes two saved links in a compact comparison', async () => {
      const { stop } = await preview();
      expect(await stop({ last_assistant_message: `(${saved})/(${saved})` })).toBeNull();
    });

    it('checks both links in a compact comparison', async () => {
      const { stop } = await preview();
      const answer = await stop({ last_assistant_message: `(${saved})/(${missing})` });
      expect(answer?.stdout).toContain('add_artifact');
    });

    it.each([`![Preview](${missing})`, '![Preview][image]'])(
      'checks a preview inside a saved link (%s)',
      async (image) => {
        const { stop } = await preview();
        const reply = `[${image}](${saved})\n\n[image]: ${missing}`;
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      },
    );

    it('skips links inside the code block of a long reply', async () => {
      const { stop } = await preview();
      const reply = `~~~text\n${'report\n'.repeat(6000)}${missing}\n~~~\n**${saved}**`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('finds a preview after a long code block in a list', async () => {
      const { stop } = await preview();
      const reply = `- ~~~text\n${'  report\n'.repeat(4000)}  ~~~\n\n[Preview](${missing})`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it.each([
      ['', ''],
      ['- ', '  '],
      ['10. ', '    '],
      ['-\t', '\t'],
      ['> - ', '>   '],
    ])('keeps a four-space marker inside a fence following %j', async (list, indent) => {
      const { stop } = await preview();
      const sample = `${list}~~~text\n${indent}    ~~~\n${indent}${missing}\n${indent}~~~`;
      const reply = `${'report\n'.repeat(6000)}\n${sample}`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each([
      ['10. Example', '    '],
      ['- Example\n  - Sample', '    '],
      ['> 10. Example', '>     '],
    ])('ignores code-only URLs in a list continuation after %j', async (opening, indent) => {
      const { stop } = await preview();
      const sample = `${opening}\n${indent}~~~text\n${indent.trimEnd()}\n${indent}${missing}\n${indent}~~~`;
      const reply = `${'report\n'.repeat(6000)}\n${sample}`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['Try ', '- Try ', '  ~~~\n  Try ', '     ~~~\n  Try '])(
      'finds a preview when a list fence ends before %j',
      async (boundary) => {
        const { stop } = await preview();
        const reply = `${'report\n'.repeat(6000)}\n- ~~~text\n  example\n\n${boundary}${missing}`;
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      },
    );

    it('ignores code-only URLs in a blockquote in a long reply', async () => {
      const { stop } = await preview();
      const reply = `${'report\n'.repeat(6000)}> ~~~text\n> ${missing}\n> ~~~\n${saved}`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('keeps a deeper quote marker inside a quoted code block', async () => {
      const { stop } = await preview();
      const reply = `> ~~~\r\n> > ~~~\r\n> ${missing}\r\n> ~~~\r\n${'report\n'.repeat(6000)}`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['> > ~~~\n> > ', '> ', '', '\n> > '])(
      'finds a preview after a quoted code block ends with %j',
      async (boundary) => {
        const { stop } = await preview();
        const reply = `${'report\n'.repeat(6000)}> > ~~~text\n> > example\n${boundary}${missing}`;
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      },
    );

    it('keeps the end_turn reminder when a reply exceeds the Markdown size limit', async () => {
      const { session } = await startSession();
      const env = { sessionEnv: session.id };
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Try it' }, env));
      const reply = { last_assistant_message: `${missing}\n${'x'.repeat(512_000)}` };
      const answer = await client.request('hooks.event', hookEvent('Stop', reply, env));
      expect(answer?.stdout).toContain('end_turn');
      expect(answer?.stdout).not.toContain('add_artifact');
    });

    it.each(['> ', '- ', '1. ', '> - '])(
      'skips fenced code and unused definitions past the nesting limit (%s)',
      async (marker) => {
        const { stop } = await preview();
        const prefix = marker.repeat(80);
        const indent = prefix.replace(/[-1.]/g, ' ');
        const fence = `${prefix}~~~text\n${indent}${missing}\n${indent}~~~`;
        const reply = `${fence}\n\n${prefix}[unused]: ${missing}\n\n${saved}`;
        expect(await stop({ last_assistant_message: reply })).toBeNull();
      },
    );

    it.each(['1. ', '* ', '> '])(
      'finds a missing link in a different deep container after a list (%j)',
      async (marker) => {
        const { stop } = await preview();
        const reply = `${'- '.repeat(80)}First\n\n${marker.repeat(80)}${missing}`;
        expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
      },
    );

    it('keeps links when nested quotes change spacing or depth', async () => {
      const { stop } = await preview();
      const reply = `${'> '.repeat(80)}First\n${'>'.repeat(160)} ${missing}`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('checks a list nested across lines beyond the parser limit', async () => {
      const { stop } = await preview();
      const reply = Array.from(
        { length: 200 },
        (_, i) => `${'  '.repeat(i)}- ${i === 199 ? missing : 'Next'}`,
      ).join('\n');
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('keeps a deep reference available after a list with different markers', async () => {
      const { stop } = await preview();
      const reply = `${'- '.repeat(80)}First\n\n${'1. '.repeat(80)}[ref]: ${missing}\n\nSee [preview][ref].`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('finds a link back in a parent list item after a deeply nested fence', async () => {
      const { stop } = await preview();
      const reply = `${'- '.repeat(80)}~~~\n${'  '.repeat(60)}${missing}`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('keeps deeply nested markers inside fenced and indented code', async () => {
      const { stop } = await preview();
      const list = '- '.repeat(80);
      const indent = '  '.repeat(80);
      const fence = `${list}~~~\n${indent}${list}~~~\n${indent}${missing}\n${indent}~~~`;
      const reply = `${fence}\n\n${indent}    ${list}${missing}`;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it('checks a deeply nested reference when the reply uses it', async () => {
      const { stop } = await preview();
      const reply = `Try [the list][deep].\n\n${'>'.repeat(100)} [deep]: ${missing}`;
      expect((await stop({ last_assistant_message: reply }))?.stdout).toContain('add_artifact');
    });

    it('ignores a deeply nested unused definition and inline code example', async () => {
      const { stop } = await preview();
      const quote = '>'.repeat(8000);
      const reply = `${quote} [unused]: ${missing}\n\n${quote} \`curl ${missing}\``;
      expect(await stop({ last_assistant_message: reply })).toBeNull();
    });

    it.each(['>', '- ', '1. '])(
      'keeps the end_turn reminder alongside a deeply nested link (%s)',
      async (marker) => {
        const { session } = await startSession();
        const env = { sessionEnv: session.id };
        await client.request(
          'hooks.event',
          hookEvent('UserPromptSubmit', { prompt: 'Try it' }, env),
        );
        const reply = { last_assistant_message: marker.repeat(8000) + missing };
        const answer = await client.request('hooks.event', hookEvent('Stop', reply, env));
        expect(answer?.stdout).toContain('end_turn');
        expect(answer?.stdout).toContain('add_artifact');
      },
    );

    it('respects the setting that turns off reporting reminders', async () => {
      await setConfig({ remindToReport: false });
      const { stop } = await preview();
      expect(await stop({ last_assistant_message: missing })).toBeNull();
    });

    function transcript(...messages: unknown[]) {
      const file = join(home, 'preview.jsonl');
      writeFileSync(file, messages.map((message) => JSON.stringify(message)).join('\n'));
      return file;
    }

    const row = (role: string, content: unknown, timestamp = new Date()) => ({
      type: role,
      timestamp,
      message: { role, content },
    });

    it('uses the last reply of this turn if the Stop has no reply text', async () => {
      const { stop } = await preview();
      const file = transcript(row('assistant', `Try ${missing}.`));
      const answer = await stop({ transcript_path: file });
      expect(answer).not.toBeNull();
      expect(JSON.parse(answer!.stdout).reason).toContain('add_artifact');
    });

    it('finds a missing preview in a large UTF-8 transcript record within the reply limit', async () => {
      const { stop } = await preview();
      const file = transcript(
        row('user', 'Compare'),
        row('assistant', `${'界'.repeat(510_000)} ${missing}`),
      );
      expect((await stop({ transcript_path: file }))?.stdout).toContain('add_artifact');
    });

    it('still skips an oversized reply read from a UTF-8 transcript', async () => {
      const { stop } = await preview();
      const file = transcript(row('assistant', `${'界'.repeat(512_000)} ${missing}`));
      expect(await stop({ transcript_path: file })).toBeNull();
    });

    it('prefers the Stop reply over an earlier message in this turn', async () => {
      const { stop } = await preview();
      const file = transcript(row('assistant', missing));
      expect(await stop({ transcript_path: file, last_assistant_message: 'Ready.' })).toBeNull();
    });

    it('does not reuse the previous turn when the transcript ends before the new prompt', async () => {
      const { stop } = await preview();
      const file = transcript(row('assistant', missing, new Date(1)));
      expect(await stop({ transcript_path: file })).toBeNull();
    });

    it('does not mistake progress before a tool result for the final reply', async () => {
      const { stop } = await preview();
      const file = transcript(
        row('assistant', `Checking ${missing}`),
        row('assistant', [{ type: 'tool_use', name: 'Bash' }]),
        row('user', [{ type: 'tool_result', content: 'ok' }]),
      );
      expect(await stop({ transcript_path: file })).toBeNull();
    });

    it('ignores a previous reply, a prompt and tool output when no reply is available', async () => {
      const { stop } = await preview();
      const file = transcript(
        row('assistant', missing, new Date(1)),
        row('user', missing),
        row('user', [{ type: 'tool_result', content: missing }]),
      );
      expect(await stop({ transcript_path: file })).toBeNull();
    });

    it('still asks for end_turn when the transcript read fails', async () => {
      const { session } = await startSession();
      const env = { sessionEnv: session.id };
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Try it' }, env));
      const read = vi.spyOn(transcripts, 'transcriptEntries').mockImplementationOnce(() => {
        throw new Error('read failed');
      });
      try {
        const reply = { transcript_path: transcript(row('assistant', missing)) };
        const answer = await client.request('hooks.event', hookEvent('Stop', reply, env));
        expect(read).toHaveBeenCalled();
        expect(answer?.stdout).toContain('end_turn');
        expect(answer?.stdout).not.toContain('add_artifact');
      } finally {
        read.mockRestore();
      }
    });
  });

  describe('CI results in hook answers', () => {
    /** A review starts a turn while one check still runs. */
    const reviewDuringCi = async (windows: 'passed' | 'failed' = 'failed') => {
      const host = new FakeCodeHost();
      await restartDaemon(undefined, { hosts: new HostRegistry([host]) });
      const config = await client.request('config.get', {});
      await setConfig({
        agents: { fake: { command: fakeClaude(home), resume: null } },
        hosts: { github: { ...config.hosts.github, enabled: true } },
        reviews: { ...config.reviews, autoFix: true },
      });
      const { session, terminal } = await startSession();
      const env = { sessionEnv: session.id };
      const prompt = (prompt: string) =>
        client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt }, env));
      const endTurn = (wait = true) =>
        client.request('mcp.call', {
          caller: { ...env, parentPid: 0 },
          tool: 'end_turn',
          args: wait
            ? { waiting_for: 'external', waiting_on: 'CI on #5' }
            : { waiting_for: 'nothing' },
        });
      const stop = () =>
        client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
      const output = () => oneLine(daemon.host.buffer(terminal.id));
      const url = 'https://github.com/acme/widgets/pull/5';
      daemon.store.addArtifact(session.id, { kind: 'pr', title: '#5', url });
      const read = prRead({ body: '' });
      read.detail.checks = [
        { name: 'Windows', state: windows, url: null },
        { name: 'concurrent-exits', state: 'running', url: null },
      ];
      host.answer = () => read;
      const refresh = async () => {
        await daemon.reviews.poll(true);
        await daemon['autoFix'].run();
        await daemon['ciSender'].run();
      };
      await prompt('Push');
      await endTurn();
      await stop();
      await refresh();
      const review = async (id: number, body: string) => {
        read.detail.comments.push({
          id: `IC_new_${id}`,
          author: { login: 'erin', bot: false },
          body,
          createdAt: Date.now() + 1000,
          editedAt: null,
        });
        await refresh();
        await waitFor(() => output().split('got: Auto-fix')[id]?.includes(body) === true);
        expect(daemon.sessions.get(session.id).state).toBe('waiting');
        await prompt(`[sessionhub comment ${id}] ${body}`);
      };
      await review(1, 'Check the timeout.');
      expect(output()).not.toContain('[sessionhub checks');
      expect(daemon.store.ciResult('github:acme/widgets#5')).toBeNull();
      const finish = async () => {
        read.detail.checks[1]!.state = 'passed';
        await refresh();
        expect(daemon.store.ciResult('github:acme/widgets#5')).toBeNull();
        await refresh();
      };
      return { session, review, endTurn, stop, output, finish };
    };

    const expectOnePass = async (output: () => string) => {
      await waitFor(
        () => output().split('got: CI results')[1]?.includes('All 2 checks passed.') === true,
      );
      await waitFor(() => daemon.store.ciResult('github:acme/widgets#5')?.status === 'sent');
      await daemon['ciSender'].run();
      expect(output().match(/got: CI results/g)).toHaveLength(1);
    };

    it('delivers passing checks once after a review ends the wait and leaves the agent idle', async () => {
      const { session, endTurn, stop, finish, output } = await reviewDuringCi('passed');
      await endTurn(false);
      await stop();
      expect(daemon.sessions.get(session.id).state).toBe('idle');
      await finish();
      await expectOnePass(output);
    });

    it('delivers a pass during the review turn even if the agent never renews the wait', async () => {
      const { session, finish, endTurn, stop, output } = await reviewDuringCi('passed');
      await finish();
      expect((await afterTool(session.id))?.stdout).toContain('All 2 checks passed.');
      await endTurn(false);
      expect(await stop()).toBeNull();
      expect(output()).not.toContain('got: CI results');
    });

    it('keeps a pass for the agent when a late tool hook follows an interrupt', async () => {
      const { session, finish, output } = await reviewDuringCi('passed');
      const complete = await startTool(session.id);
      await finish();
      await client.request('hooks.event', hookEvent('Interrupt', {}, { sessionEnv: session.id }));
      expect(daemon.sessions.get(session.id).state).toBe('idle');
      expect(await complete()).toBeNull();
      expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
      await daemon['ciSender'].run();
      await expectOnePass(output);
    });

    it.each(['idle', 'working'])(
      'keeps a pass when a tool is interrupted during the snapshot and the agent is %s',
      async (state) => {
        const { session, finish, output } = await reviewDuringCi('passed');
        await finish();
        const env = { sessionEnv: session.id };
        const complete = await startTool(session.id);
        vi.spyOn(daemon['checkoutWatch'], 'see').mockImplementationOnce(async () => {
          await client.request('hooks.event', hookEvent('Interrupt', {}, env));
          if (state === 'working')
            await client.request(
              'hooks.event',
              hookEvent('UserPromptSubmit', { prompt: 'Go' }, env),
            );
        });
        expect(await complete()).toBeNull();
        expect(daemon.sessions.get(session.id).state).toBe(state);
        expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
        if (state === 'idle') {
          await daemon['ciSender'].run();
          await expectOnePass(output);
        } else {
          expect((await afterTool(session.id))?.stdout).toContain('All 2 checks passed.');
          expect(await afterTool(session.id)).toBeNull();
        }
      },
    );

    it.each([false, true])(
      'keeps a pass for the next prompt despite a late callback without a turn ID (blocked Stop: %s)',
      async (blocked) => {
        const { session, finish } = await reviewDuringCi('passed');
        if (!blocked) await finish();
        daemon.store.updateSession(session.id, {
          agent: 'codex',
          usesCodex: true,
          agentSessionId: 'native',
        });
        const at = Date.now();
        const env = { agent: 'codex', sessionEnv: session.id };
        const send = (event: string, offset: number, tool_use_id?: string) =>
          client.request(
            'hooks.event',
            hookEvent(event, { session_id: 'native', tool_use_id }, { ...env, at: at + offset }),
          );
        await send('PreToolUse', 0, 'old');
        await send('Interrupt', 1);
        expect(daemon.sessions.get(session.id).state).toBe('idle');
        await send('UserPromptSubmit', 2);
        expect(daemon.sessions.get(session.id).state).toBe('working');
        if (blocked) {
          vi.spyOn(daemon['checkoutWatch'], 'check').mockResolvedValueOnce('Check the checkout.');
          expect(JSON.parse((await send('Stop', 3))!.stdout).decision).toBe('block');
          expect(daemon.sessions.get(session.id).state).toBe('working');
          await finish();
        }
        await send('PreToolUse', 4, 'current');
        expect(await send('PostToolUse', 5, 'old')).toBeNull();
        expect(await send('PostToolUse', 6)).toBeNull();
        expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
        expect((await send('PostToolUse', -1, 'current'))?.stdout).toContain(
          'All 2 checks passed.',
        );
        expect(await send('PostToolUse', 7, 'current')).toBeNull();
      },
    );

    it('sends the final failure when the review turn renews the wait before CI finishes', async () => {
      const { endTurn, stop, finish, output } = await reviewDuringCi();
      await endTurn();
      await stop();
      await finish();
      await waitFor(() => output().split('got: CI results')[1]?.includes('Windows') === true);
      expect(output()).toContain('[sessionhub checks · acme/widgets #5 · c3] 1 of 2 checks failed');
    });

    it('keeps the final failure when another review starts before the Stop answer', async () => {
      const { session, review, endTurn, stop, finish } = await reviewDuringCi();
      await endTurn();
      await finish();
      vi.spyOn(daemon['checkoutWatch'], 'check').mockImplementationOnce(async () => {
        await review(2, 'Check the retry too.');
        return null;
      });
      expect(await stop()).toBeNull();
      expect(daemon.store.ciResult('github:acme/widgets#5')?.status).toBe('due');
      const answer = await afterTool(session.id);
      expect(answer?.stdout).toContain(
        '[sessionhub checks · acme/widgets #5 · c3] 1 of 2 checks failed',
      );
      expect(await afterTool(session.id)).toBeNull();
    });

    it('holds the final failure until the newer Stop can answer', async () => {
      const { review, endTurn, stop, finish } = await reviewDuringCi();
      await endTurn();
      await finish();
      const first = Promise.withResolvers<null>();
      const second = Promise.withResolvers<null>();
      const check = vi.spyOn(daemon['checkoutWatch'], 'check').mockReturnValueOnce(first.promise);
      const stale = stop();
      await waitFor(() => check.mock.calls.length === 1);
      await review(2, 'Check the retry too.');
      await endTurn();
      check.mockClear().mockReturnValueOnce(second.promise);
      const current = stop();
      await waitFor(() => check.mock.calls.length === 1);
      first.resolve(null);
      expect(await stale).toBeNull();
      const sender = daemon['ciSender'];
      await waitFor(() => !sender['running']);
      await sender.run();
      second.resolve(null);
      expect((await current)?.stdout).toContain('[sessionhub checks · acme/widgets #5 · c3]');
    });

    const ciNotes = (text: string | null) =>
      vi.spyOn(daemon['ciSender'], 'take').mockReturnValue(text);

    it.each(['PostToolUse', 'Stop'] as const)(
      'separates the next question from an unread review when %s delivers CI results',
      async (event) => {
        const { session } = await startSession();
        const sessionId = session.id;
        const env = { sessionEnv: sessionId };
        const url = 'https://example.com/preview';
        daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
        await client.request('mcp.call', {
          caller: { ...env, parentPid: 0 },
          tool: 'show_artifacts',
          args: { artifacts: [url] },
        });
        ciNotes('CI failed.');
        const answer =
          event === 'PostToolUse'
            ? await afterTool(sessionId)
            : await client.request('hooks.event', hookEvent(event, {}, env));
        expect(answer?.stdout).toContain('CI failed.');
        await client.request('mcp.call', {
          caller: { ...env, parentPid: 0 },
          tool: 'end_turn',
          args: { waiting_for: 'answer', question: 'Retry the checks?' },
        });
        const { artifactRequest } = await client.request('overview.get', { sessionId });
        expect(artifactRequest?.canPairWithQuestion).toBe(false);
      },
    );

    it('does not pair a question from a blocked Stop with a later review', async () => {
      const { session } = await startSession();
      const sessionId = session.id;
      const env = { sessionEnv: sessionId };
      const caller = { ...env, parentPid: 0 };
      await client.request('mcp.call', {
        caller,
        tool: 'end_turn',
        args: { waiting_for: 'answer', question: 'Merge the PR?' },
      });
      ciNotes('CI passed.');
      const blocked = await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(JSON.parse(blocked!.stdout)).toMatchObject({ decision: 'block' });
      ciNotes(null);
      const url = 'https://example.com/preview';
      daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
      await client.request('mcp.call', {
        caller,
        tool: 'show_artifacts',
        args: { artifacts: [url] },
      });
      await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
      const overview = await client.request('overview.get', { sessionId });
      expect(overview.session.attention).toBe('Merge the PR?');
      expect(overview.artifactRequest?.canPairWithQuestion).toBe(false);
    });

    it.each([
      ['Review the preview?', ['Yes', 'No'], true],
      ['Retry the checks?', ['Yes', 'No'], false],
      ['Review the preview?', ['Retry', 'Skip'], false],
    ] as const)(
      'pairs only a repeated review question after CI blocks Stop (%s, %j)',
      async (question, options, paired) => {
        const { session } = await startSession();
        const sessionId = session.id;
        const env = { sessionEnv: sessionId };
        const call = (tool: string, args: object) =>
          client.request('mcp.call', { caller: { ...env, parentPid: 0 }, tool, args });
        const url = 'https://example.com/preview';
        daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
        await call('show_artifacts', { artifacts: [url] });
        await call('end_turn', {
          waiting_for: 'answer',
          question: 'Review the preview?',
          options: ['Yes', 'No'],
        });
        ciNotes('CI failed.');
        const blocked = await client.request('hooks.event', hookEvent('Stop', {}, env));
        expect(JSON.parse(blocked!.stdout)).toMatchObject({ decision: 'block' });
        ciNotes(null);
        await call('end_turn', { waiting_for: 'answer', question, options });
        await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
        const { artifactRequest } = await client.request('overview.get', { sessionId });
        expect(artifactRequest?.canPairWithQuestion).toBe(paired);
      },
    );

    it('adds a ready CI result to the answer after a tool', async () => {
      const { session } = await startSession();
      ciNotes('[sessionhub checks · acme/app #5 · 3f2a9c1] 1 of 2 checks failed:');
      const answer = await afterTool(session.id);
      expect(JSON.parse(answer!.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: '[sessionhub checks · acme/app #5 · 3f2a9c1] 1 of 2 checks failed:',
        },
      });
    });

    it('answers nothing after a tool when no CI result is ready', async () => {
      const { session } = await startSession();
      const take = ciNotes(null);
      expect(await afterTool(session.id)).toBeNull();
      expect(take).toHaveBeenCalledWith(session.id);
    });

    /** Sessions a and b in one project, and a plan change that session a made. */
    const projectChangeByA = async () => {
      const a = await client.request('sessions.create', { cwd: repo });
      const b = await client.request('sessions.create', { cwd: repo });
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      for (const sessionId of [a.id, b.id])
        daemon.projects.request(
          projectId,
          { kind: 'joinSession', sessionId },
          { sessionId: null, confirmed: [] },
        );
      await client.request('projects.changePlan', {
        projectId,
        changes: [{ kind: 'add', title: 'Export command', after: null, sessionId: null }],
        sessionId: a.id,
      });
      await waitFor(() => daemon.sessions.agentRunning(b.id));
      return { a, b, projectId };
    };
    const startTool = async (sessionId: string) => {
      const payload = { tool_name: 'Bash', tool_input: {}, tool_use_id: 'call' };
      const send = (event: string) =>
        client.request('hooks.event', hookEvent(event, payload, { sessionEnv: sessionId }));
      await send('PreToolUse');
      return () => send('PostToolUse');
    };
    const afterTool = async (sessionId: string) => (await startTool(sessionId))();

    it('delivers CI and project notes to the current turn even when the clock moves back', async () => {
      const { b } = await projectChangeByA();
      ciNotes('CI failed.');
      const at = Date.now();
      const send = (event: string, turn_id: string, offset: number) =>
        client.request(
          'hooks.event',
          hookEvent(event, { turn_id }, { sessionEnv: b.id, at: at + offset }),
        );
      await send('UserPromptSubmit', 'current', 0);
      expect(await send('PostToolUse', 'previous', -2000)).toBeNull();
      const answer = await send('PostToolUse', 'current', -1000);
      expect(JSON.parse(answer!.stdout).hookSpecificOutput.additionalContext).toBe(
        `CI failed.\n\n${PROJECT_CHANGED_NOTE}`,
      );
    });

    it.each(['show_artifacts', 'read_status', 'PostToolUse'])(
      'separates a review from a project update delivered through %s',
      async (delivery) => {
        const { a, b, projectId } = await projectChangeByA();
        const sessionId = b.id;
        const call = (tool: string, args = {}) =>
          client.request('mcp.call', {
            caller: { sessionEnv: sessionId, parentPid: 0 },
            tool,
            args,
          });
        const url = 'https://example.com/preview';
        daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
        if (delivery !== 'show_artifacts') await call('read_project');
        const shown = await call('show_artifacts', { artifacts: [url] });
        if (delivery === 'show_artifacts') expect(shown.text).toContain(PROJECT_CHANGED_NOTE);
        else {
          await client.request('projects.changePlan', {
            projectId,
            changes: [{ kind: 'summary', text: 'Export CSV' }],
            sessionId: a.id,
          });
          const note =
            delivery === 'read_status'
              ? (await call('read_status')).text
              : (await afterTool(sessionId))?.stdout;
          expect(note).toContain(PROJECT_CHANGED_NOTE);
        }
        await call('end_turn', { waiting_for: 'answer', question: 'Accept the project changes?' });
        const { artifactRequest } = await client.request('overview.get', { sessionId });
        expect(artifactRequest?.canPairWithQuestion).toBe(false);
      },
    );

    it('adds the project change note to the next answer after a tool, once', async () => {
      ciNotes(null);
      const { a, b } = await projectChangeByA();
      const answer = await afterTool(b.id);
      expect(JSON.parse(answer!.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: PROJECT_CHANGED_NOTE,
        },
      });
      expect(await afterTool(b.id)).toBeNull();
      expect(await afterTool(a.id)).toBeNull();
    });

    it('tells a session about a proposal, and takes done only after it accounts for the project', async () => {
      ciNotes(null);
      const { a, b, projectId } = await projectChangeByA();
      const stepId = daemon.store.projectSteps(projectId)[0]!.id;
      await client.request('projects.changePlan', {
        projectId,
        changes: [{ kind: 'assign', stepId, sessionId: b.id }],
        sessionId: b.id,
      });
      const call = async (sessionId: string, tool: string, args = {}) =>
        (
          await client.request('mcp.call', {
            caller: { sessionEnv: sessionId, parentPid: 0 },
            tool,
            args,
          })
        ).text;
      await call(b.id, 'publish_project', {
        request_id: 'first',
        summary: 'Export',
        sections: [{ id: 'format', title: 'File format', body: 'CSV' }],
        links: [{ step_id: stepId, section_ids: ['format'], reason: 'It writes the file' }],
      });
      const project = JSON.parse(await call(b.id, 'read_project'));
      const sectionId = project.design[0].id;
      // The note about the published design comes before the note about a proposal.
      for (const change_id of project.unread_changes)
        await call(b.id, 'read_change', { change_id });
      const { decision_id: decisionId } = JSON.parse(
        await call(a.id, 'propose_decision', {
          title: 'Write JSON',
          reason: 'Nested data',
          alternatives: 'CSV',
          consequences: 'A new reader',
          sections: [
            { section_id: sectionId, base_revision: 1, title: 'File format', body: 'JSON' },
          ],
        }),
      );
      const note = JSON.parse((await afterTool(b.id))!.stdout);
      expect(note.hookSpecificOutput.additionalContext).toBe(proposalNote(decisionId, 'proposed'));

      const done = {
        waiting_for: 'done',
        delivered: [{ item: 'Command', delivered: 'The export command' }],
        summary: 'The command writes a file.',
      };
      const refused = (await call(b.id, 'end_turn', done).catch(
        (error: Error) => error.message,
      )) as string;
      const items = [...refused.matchAll(/item "([^"]+)"/g)].map((match) => match[1]!);
      expect(items).toEqual([`section ${sectionId}`, 'undescribed']);
      await call(b.id, 'end_turn', {
        ...done,
        project_review: items.map((item) => ({ item, answer: 'unchanged', note: 'As designed' })),
      });
      expect(daemon.sessions.get(b.id).done!.projectReview).toEqual({
        projectId,
        answers: [
          { item: 'Section "File format"', answer: 'unchanged', note: 'As designed' },
          { item: 'Behavior that no section describes', answer: 'unchanged', note: 'As designed' },
        ],
      });
      // The files of a published project are read-only, so the cleanup of the tests cannot delete them.
      await client.request('projects.delete', { projectId });
    });

    it('keeps the change note from the late hook of an agent that stopped', async () => {
      ciNotes(null);
      const { b } = await projectChangeByA();
      const complete = await startTool(b.id);
      const [terminal] = await client.request('terminals.list', { sessionId: b.id });
      daemon.host.kill(terminal!.id);
      await waitFor(() => !daemon.sessions.agentRunning(b.id));
      expect(await complete()).toBeNull();
      expect(daemon.projects.changedSince(b.id)).toBe(true);
    });

    it('joins a CI result and the project change note with a blank line', async () => {
      const { b } = await projectChangeByA();
      ciNotes('CI failed.');
      const answer = await afterTool(b.id);
      expect(JSON.parse(answer!.stdout).hookSpecificOutput.additionalContext).toBe(
        `CI failed.\n\n${PROJECT_CHANGED_NOTE}`,
      );
    });

    it('blocks the Stop with the reminder and the CI result together', async () => {
      const session = await client.request('sessions.create', { cwd: repo });
      const env = { sessionEnv: session.id };
      ciNotes('CI failed.');
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
      await snapshotTime();
      writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
      const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
      const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
      expect(output.decision).toBe('block');
      expect(output.reason).toContain('backup.sh');
      expect(output.reason).toMatch(/\n\nCI failed\.$/);
    });

    it('asks one time what the answer of the owner changed for the project', async () => {
      ciNotes(null);
      const session = await client.request('sessions.create', { cwd: repo });
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      const env = { sessionEnv: session.id };
      daemon.projects.request(
        projectId,
        { kind: 'joinSession', sessionId: session.id },
        { sessionId: null, confirmed: [] },
      );
      const call = (tool: string, args: unknown) =>
        client.request('mcp.call', { caller: { ...env, parentPid: 0 }, tool, args });
      const prompt = () =>
        client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Go on' }, env));
      const stop = async () =>
        (await client.request('hooks.event', hookEvent('Stop', {}, env)))?.stdout ?? '';
      const question = 'Does the answer of the owner change a rule';
      await call('publish_project', {
        request_id: 'first',
        summary: 'Export',
        sections: [{ id: 'format', title: 'File format', body: 'CSV' }],
      });
      await prompt();
      await call('end_turn', { waiting_for: 'answer', question: 'CSV or JSON?' });
      expect(await stop()).not.toContain(question);
      for (const asks of [true, false]) {
        await prompt();
        await snapshotTime();
        writeFileSync(join(repo, 'backup.sh'), `echo ${asks}\n`);
        const reason = await stop();
        expect(reason).toContain('backup.sh');
        expect(reason.includes(question)).toBe(asks);
      }
      // The files of a published project are read-only, so the cleanup of the tests cannot delete them.
      await client.request('projects.delete', { projectId });
    });

    it('asks what an answer that the owner gave in the app changed for the project', async () => {
      await daemon.stop();
      await startDaemon({ hosts: new HostRegistry([new FakeCodeHost()]) });
      ciNotes(null);
      const { session } = await startSession();
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      const env = { sessionEnv: session.id };
      daemon.projects.request(
        projectId,
        { kind: 'joinSession', sessionId: session.id },
        { sessionId: null, confirmed: [] },
      );
      const read = prRead();
      const key = 'github:acme/widgets#2';
      const url = 'https://github.com/acme/widgets/pull/2';
      daemon.store.addArtifact(session.id, { kind: 'pr', title: '#2', url });
      daemon.store.saveHostItem(key, {
        kind: 'pr',
        title: read.title,
        detail: read.detail,
        fetchedAt: Date.now(),
        final: false,
      });
      const call = (tool: string, args: unknown) =>
        client.request('mcp.call', { caller: { ...env, parentPid: 0 }, tool, args });
      const hook = (event: string, payload = {}) =>
        client.request('hooks.event', hookEvent(event, payload, env));
      const send = (body: string) =>
        client.request('git.ask', {
          key,
          sessionId: session.id,
          entry: { kind: 'comment', id: read.detail.comments.at(-1)!.id },
          body,
          fix: true,
        });
      await call('publish_project', {
        request_id: 'first',
        summary: 'Export',
        sections: [{ id: 'format', title: 'File format', body: 'CSV' }],
      });
      const { id: commentId } = await send('Fix it.');
      await hook('UserPromptSubmit', { prompt: 'Fix it' });
      await call('ask_owner', { comment_id: commentId, question: 'CSV or JSON?' });
      await hook('Stop', { stop_hook_active: true });
      await send('JSON.');
      await hook('UserPromptSubmit', { prompt: 'JSON' });
      await snapshotTime();
      writeFileSync(join(repo, 'backup.sh'), 'echo json\n');
      expect((await hook('Stop'))?.stdout).toContain('Does the answer of the owner change a rule');
      // The files of a published project are read-only, so the cleanup of the tests cannot delete them.
      await client.request('projects.delete', { projectId });
    });

    it('announces the working state of a blocked Stop to the list of sessions', async () => {
      const session = await client.request('sessions.create', { cwd: repo });
      const env = { sessionEnv: session.id };
      ciNotes('CI failed.');
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
      const seen: string[] = [];
      const changed = daemon.notifier.changed.bind(daemon.notifier);
      daemon.notifier.changed = (topic, id) => (seen.push(topic), changed(topic, id));
      const update = daemon.store.updateSession.bind(daemon.store);
      daemon.store.updateSession = (id, patch) => (
        patch.state && seen.push(`state:${patch.state}`),
        update(id, patch)
      );
      await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(seen.slice(seen.lastIndexOf('state:working'))).toContain('sessions');
    });

    it('does not set a session that stopped during the Stop answer back to working', async () => {
      const session = await client.request('sessions.create', { cwd: repo });
      const env = { sessionEnv: session.id };
      vi.spyOn(daemon['ciSender'], 'take').mockImplementationOnce((id) => {
        daemon.store.updateSession(id, { state: 'ended' });
        return 'CI failed.';
      });
      await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
      await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(daemon.sessions.get(session.id).state).toBe('ended');
    });

    it('blocks an idle Stop with passing checks even without a new wait', async () => {
      const { session, endTurn, stop, finish } = await reviewDuringCi('passed');
      await finish();
      await endTurn(false);
      const answer = await stop();
      expect(JSON.parse(answer!.stdout)).toMatchObject({
        decision: 'block',
        reason: expect.stringContaining('All 2 checks passed.'),
      });
      expect(daemon.sessions.get(session.id).state).toBe('working');
      expect(await afterTool(session.id)).toBeNull();
    });
  });

  it('clears a done report when it blocks the Stop, and asks for end_turn again', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    await client.request('mcp.call', {
      caller,
      tool: 'end_turn',
      args: {
        waiting_for: 'done',
        delivered: [{ item: 'Backup', delivered: 'A backup script' }],
        left_out: [{ item: 'Commit', reason: 'The owner commits', refers_to: repo }],
        summary: 'Done.',
      },
    });
    const doneOf = async () =>
      (await client.request('sessions.list', {})).find((item) => item.id === session.id)!.done;
    expect(await doneOf()).not.toBeNull();
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.reason).toContain('call end_turn again');
    expect(await doneOf()).toBeNull();
  });

  it('keeps the done report of a session that the owner stops while the Stop waits', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    await client.request('mcp.call', {
      caller,
      tool: 'end_turn',
      args: {
        waiting_for: 'done',
        delivered: [{ item: 'Fix', delivered: 'The fix' }],
        summary: 'Done.',
      },
    });
    const watch = (daemon as unknown as { checkoutWatch: { check: () => Promise<string | null> } })
      .checkoutWatch;
    const closing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const wait = daemon.host.waitForExit.bind(daemon.host);
    vi.spyOn(daemon.host, 'waitForExit').mockImplementation(async (id, timeout) => {
      closing.resolve();
      await release.promise;
      await wait(id, timeout);
    });
    let stop: Promise<void> | undefined;
    vi.spyOn(watch, 'check').mockImplementation(async () => {
      stop = daemon.sessions.stop(session.id);
      await closing.promise;
      return 'A warning.';
    });
    try {
      const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
      expect(answer).toBeNull();
      expect(daemon.sessions.get(session.id).done?.summary).toBe('Done.');
      const url = 'https://github.com/acme/widgets/pull/8';
      await client.request(
        'hooks.event',
        hookEvent(
          'PostToolUse',
          {
            tool_name: 'Bash',
            tool_input: { command: 'gh pr create --fill' },
            tool_response: { stdout: url },
          },
          env,
        ),
      );
      expect(daemon.store.artifactsOf([session.id])).toMatchObject([{ kind: 'pr', url }]);
      await client.request('mcp.call', {
        caller,
        tool: 'add_artifact',
        args: { kind: 'pr', title: 'PR', url: 'https://github.com/acme/widgets/pull/9' },
      });
      expect(daemon.sessions.get(session.id).done?.summary).toBe('Done.');
    } finally {
      release.resolve();
      await stop;
    }
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'ended',
      done: { summary: 'Done.' },
    });
  });

  it('leaves a reopened session alone when the Stop of its old run returns', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    const agent = { sessionId: session.id, kind: 'agent' as const, title: '', cwd: repo };
    daemon.store.insertTerminal({ ...agent, id: 'old-run' });
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const watch = (daemon as unknown as { checkoutWatch: { check: () => Promise<string | null> } })
      .checkoutWatch;
    const check = vi.spyOn(watch, 'check').mockImplementation(async () => {
      for (const terminal of daemon.store.terminalsOf(session.id))
        daemon.store.deleteTerminal(terminal.id);
      daemon.store.insertTerminal({ ...agent, id: 'new-run' });
      daemon.store.updateSession(session.id, { state: 'idle' });
      return 'A warning.';
    });
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    check.mockRestore();
    expect(answer).toBeNull();
    expect(daemon.store.getSession(session.id)!.state).toBe('idle');
  });

  it('answers nothing to a Stop that follows a reminder', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    expect(
      await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env)),
    ).toBeNull();
  });

  it('answers nothing to the Stop of a session outside sessionhub', async () => {
    const event = (name: string, payload: Record<string, unknown>) =>
      hookEvent(name, { session_id: 'abc', cwd: repo, ...payload });
    await client.request('hooks.event', event('SessionStart', {}));
    await client.request('hooks.event', event('UserPromptSubmit', { prompt: 'Fix it' }));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    expect(await client.request('hooks.event', event('Stop', {}))).toBeNull();
  });

  it('answers a Stop with nothing when the reminder is turned off', async () => {
    await setConfig({ remindToReport: false });
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    expect(await client.request('hooks.event', hookEvent('Stop', {}, env))).toBeNull();
  });

  describe('an agent that does not report after its start', () => {
    const useAgent = (command: string, resume: string | null = null) =>
      setConfig({ agents: { work: { command, resume } }, defaultAgent: 'work' });
    const start = async (command: string) => {
      await useAgent(command);
      return client.request('sessions.create', { cwd: repo });
    };
    const shown = async (id: string) =>
      (await client.request('sessions.list', {})).find((session) => session.id === id)!;
    const running = (id: string) => {
      const terminal = daemon.sessions.agentTerminal(id);
      return !!terminal && daemon.host.buffer(terminal.id).includes('fake agent ready');
    };
    /** Sends a hook of the agent, once that agent runs. */
    const report = async (id: string, event = 'SessionStart', payload = {}) => {
      await waitFor(() => running(id));
      await client.request(
        'hooks.event',
        hookEvent(event, { session_id: 'native', ...payload }, { sessionEnv: id }),
      );
    };
    const agentExits = (terminalId: string) =>
      vi.waitFor(async () => {
        await daemon.host.refreshForeground();
        expect(daemon.host.runsJob(terminalId)).toBe(false);
      }, 5000);
    /** Lets the time of the starts run out, once the agent of each session in `ids` runs. */
    const timeRunsOut = async (...ids: string[]) => {
      await waitFor(() => ids.every(running));
      await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    };

    it('needs the owner until its first hook, and alerts once', async () => {
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const session = await start(fakeClaude(home));
      await waitFor(() => running(session.id));
      await daemon.sessions.expireStarts(Date.now());
      expect((await shown(session.id)).state).toBe('starting');
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({
        state: 'needs_you',
        attention: expect.stringContaining('trust prompt'),
        attentionKind: 'startup',
      });
      const overview = await client.request('overview.get', { sessionId: session.id });
      expect(overview.session.state).toBe('needs_you');
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]).toMatchObject({
        sessionId: session.id,
        body: expect.stringContaining('trust prompt'),
      });
      await timeRunsOut(session.id);
      await report(session.id);
      expect(await shown(session.id)).toMatchObject({ state: 'idle', attention: null });
      expect(alerts).toHaveLength(1);
    });

    it('does not need the owner when it reported in time', async () => {
      const session = await start(fakeClaude(home));
      await report(session.id);
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({ state: 'idle', attention: null });
    });

    it('does not need the owner when its first hook leaves the session starting', async () => {
      const session = await start(fakeClaude(home));
      await report(session.id, 'Notification', { notification_type: 'other' });
      expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'starting', hooksSeen: true });
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('starting');
    });

    it('needs the owner when it hangs again after a restart of the daemon', async () => {
      const session = await start(fakeClaude(home));
      await restartDaemon();
      await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
      expect(daemon.sessions.get(session.id).state).toBe('idle');
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({
        state: 'needs_you',
        attentionKind: 'startup',
      });
    });

    it('follows the command that started, not a profile that changed meanwhile', async () => {
      writeFileSync(join(home, '.bashrc'), 'sleep 1\n');
      await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
      await useAgent(fakeClaude(home));
      const starting = client.request('sessions.create', { cwd: repo });
      await waitFor(() =>
        daemon.store.listSessions().some(({ id }) => daemon.sessions.agentTerminal(id)),
      );
      await useAgent(fakeAgentCommand);
      const session = await starting;
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
    });

    it('does not need the owner when the agent has no hooks', async () => {
      const session = await start(fakeAgentCommand);
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('starting');
    });

    it('needs the owner for a Codex with a prompt, but not for one that waits for a prompt', async () => {
      const waiting = await start(fakeCodexAgent(home));
      const prompted = await client.request('sessions.create', { cwd: repo, prompt: 'Ship it.' });
      await timeRunsOut(waiting.id, prompted.id);
      expect((await shown(prompted.id)).state).toBe('needs_you');
      expect((await shown(waiting.id)).state).toBe('starting');
    });

    it('needs the owner for a Codex whose profile has the prompt', async () => {
      const session = await start(`${fakeCodexAgent(home)} -- 'Review the changes'`);
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
    });

    it('does not need the owner while no agent runs', async () => {
      const session = await start(fakeClaude(home));
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
      daemon.host.write(terminal.id, 'quit\r');
      await agentExits(terminal.id);
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('starting');
      expect(daemon.sessions.overdueStarts()).toEqual([]);
    });

    it('gets no notice when its agent exits before the time runs out', async () => {
      const command = join(home, 'claude');
      writeFileSync(command, '#!/bin/sh\necho gone\n', { mode: 0o755 });
      const session = await start(slashed(command));
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      await waitFor(() => daemon.host.buffer(terminal.id).includes('gone'));
      await agentExits(terminal.id);
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('starting');
      const activity = daemon.store.activityOf([session.id]);
      expect(activity.filter((entry) => /trust prompt/.test(entry.text))).toEqual([]);
    });

    it('needs the owner while a wait on outside work goes on, and keeps the wait', async () => {
      const command = fakeClaude(home);
      await useAgent(command, `${command} --resume {id}`);
      const session = await client.request('sessions.create', { cwd: repo });
      await waitFor(() => running(session.id));
      const wait = { state: 'waiting', attention: 'CI on #5', waitingSince: Date.now() } as const;
      daemon.store.updateSession(session.id, { ...wait, agentSessionId: 'native' });
      await restartDaemon();
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject({
        state: 'needs_you',
        attentionKind: 'startup',
      });
      expect(daemon.sessions.get(session.id)).toMatchObject(wait);
      await report(session.id);
      expect(await shown(session.id)).toMatchObject(wait);
    });

    it('keeps a review request visible, and still alerts', async () => {
      const alerts: SessionAlert[] = [];
      const session = await start(fakeClaude(home));
      await restartDaemon();
      client.on('session.alert', (alert) => alerts.push(alert));
      // A connection gets no notification before its first request.
      await shown(session.id);
      await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
      const review = { attention: 'widgets #5: lint failed', attentionKind: 'review' } as const;
      vi.spyOn(daemon.reviews, 'asShown').mockImplementation((sessions) =>
        sessions.map((one) =>
          one.state === 'idle' ? { ...one, ...review, state: 'needs_you' } : one,
        ),
      );
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject(review);
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]!.body).toContain('trust prompt');
    });

    it('alerts about a start while a review that is stored needs the owner', async () => {
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const session = await start(fakeClaude(home));
      const review = {
        state: 'needs_you',
        attention: 'New comment',
        attentionKind: 'review',
      } as const;
      daemon.store.updateSession(session.id, review);
      await timeRunsOut(session.id);
      expect(await shown(session.id)).toMatchObject(review);
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]!.body).toContain('trust prompt');
      daemon.store.updateSession(session.id, {
        state: 'idle',
        attention: null,
        attentionKind: null,
      });
      expect((await shown(session.id)).attentionKind).toBe('startup');
    });

    it('alerts about the start, not about a dialog of the agent before it', async () => {
      const alerts: SessionAlert[] = [];
      client.on('session.alert', (alert) => alerts.push(alert));
      const session = await start(fakeClaude(home));
      vi.spyOn(daemon.claude, 'pendingToolPrompts').mockReturnValue(new Map([['old', null]]));
      await timeRunsOut(session.id);
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      expect(alerts[0]!.body).toContain('trust prompt');
    });

    it('needs the owner for an agent that replaces the shell', async () => {
      const session = await start(`exec ${fakeClaude(home)}`);
      await timeRunsOut(session.id);
      expect((await shown(session.id)).state).toBe('needs_you');
    });

    it('does not need the owner when an exec leaves the shell in place', async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
      const session = await start(`exec ${slashed(join(home, 'missing', 'claude'))}`);
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      await waitFor(() => oneLine(daemon.host.buffer(terminal.id)).includes('No such file'));
      await agentExits(terminal.id);
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('starting');
    });

    it.skipIf(windowsLacks('process groups'))(
      'does not need the owner while another job runs in the terminal of an agent that exited',
      async () => {
        const session = await start(fakeClaude(home));
        const terminal = daemon.sessions.agentTerminal(session.id)!;
        await waitFor(() => running(session.id));
        await daemon.sessions.expireStarts(Date.now());
        daemon.host.write(terminal.id, 'quit\r');
        await agentExits(terminal.id);
        daemon.host.write(terminal.id, `${fakeAgentCommand} --other-job\r`);
        await waitForAgentArgs(() =>
          daemon.host.buffer(terminal.id).split('--other-job').slice(1).join(''),
        );
        await timeRunsOut();
        expect(daemon.host.runsJob(terminal.id)).toBe(true);
        expect((await shown(session.id)).state).toBe('starting');
      },
    );

    it('shows as ended once the session stops', async () => {
      const session = await start(fakeClaude(home));
      await timeRunsOut(session.id);
      await client.request('sessions.stop', { sessionId: session.id });
      await timeRunsOut();
      expect((await shown(session.id)).state).toBe('ended');
      const activity = daemon.store.activityOf([session.id]);
      expect(activity.filter((entry) => /trust prompt/.test(entry.text))).toHaveLength(1);
    });
  });

  it.each(['interrupt', 'restart', 'stop', 'agent exit'])(
    'makes a decision question retryable after %s',
    async (action) => {
      const { id: projectId } = await client.request('projects.create', { name: 'Cache' });
      await client.request('sessions.create', { cwd: repo, projectId });
      daemon.projects.review(projectId, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Cache',
        steps: [],
        phases: [],
        links: [],
        sections: [{ id: 'api', title: 'API', body: 'Rolling', notes: '', global: true }],
      });
      const decision = daemon.projects.review(projectId, {
        kind: 'propose',
        proposal: {
          title: 'Explain defaults',
          reason: 'Clarity',
          consequences: '',
          alternatives: '',
          plan: [{ kind: 'summary', text: 'Cache API' }],
          sections: [],
          links: [],
        },
      })!;
      await client.request('projects.review', {
        projectId,
        command: {
          kind: 'comment',
          decisionId: decision.id,
          revision: 1,
          text: '@agent Why?',
        },
      });
      await daemon.projects.discussions.stop();
      const agent = daemon.sessions
        .list()
        .find((s) => s.title === 'Discuss decision ' + decision.id)!;
      await waitFor(() => daemon.sessions.agentRunning(agent.id));
      const status = () =>
        daemon.projects.get(projectId).design!.decisions[0]!.comments[0]!.agentStatus;
      expect(status()).toBe('pending');
      daemon.store.updateSession(agent.id, {
        agent: 'codex',
        usesCodex: true,
        agentSessionId: 'native',
      });
      if (action === 'restart') {
        daemon.store.updateSession(agent.id, { state: 'working' });
        expect(daemon.sessions.recoverAfterStart().has(agent.id)).toBe(false);
        await restartDaemon();
        expect(daemon.sessions.get(agent.id).state).toBe('ended');
      } else if (action === 'stop') {
        await daemon.sessions.stop(agent.id);
      } else if (action === 'agent exit') {
        daemon.host.kill(daemon.sessions.agentTerminal(agent.id)!.id);
        await waitFor(() => daemon.sessions.get(agent.id).state === 'ended');
      } else
        await client.request(
          'hooks.event',
          hookEvent(
            'Interrupt',
            { session_id: 'native' },
            { agent: 'codex', sessionEnv: agent.id },
          ),
        );
      expect(status()).toBe('failed');
      const question = daemon.projects.get(projectId).design!.decisions[0]!.comments[0]!;
      expect(() =>
        daemon.projects.review(
          projectId,
          {
            kind: 'comment',
            decisionId: decision.id,
            revision: 1,
            text: 'Late reply',
            replyTo: question.id,
          },
          agent.id,
        ),
      ).toThrow();
      await client.request('projects.delete', { projectId });
    },
  );

  it('invalidates an outstanding completion check on Codex interruption', async () => {
    const { session } = await startSession();
    daemon.store.updateSession(session.id, {
      agent: 'codex',
      usesCodex: true,
      agentSessionId: 'native',
    });
    const newTurn = vi.spyOn(daemon.mcp, 'newTurn');
    await client.request(
      'hooks.event',
      hookEvent('Interrupt', { session_id: 'native' }, { agent: 'codex', sessionEnv: session.id }),
    );
    expect(newTurn).toHaveBeenCalledWith(session.id);
  });

  it('discards a Stop reminder when Codex interrupts the turn during the check', async () => {
    const { session } = await startSession();
    daemon.store.updateSession(session.id, {
      agent: 'codex',
      usesCodex: true,
      agentSessionId: 'native',
    });
    const send = (name: string) =>
      client.request(
        'hooks.event',
        hookEvent(name, { session_id: 'native' }, { agent: 'codex', sessionEnv: session.id }),
      );
    const inner = daemon as unknown as { turns: { end: () => Promise<string | null> } };
    const pending = Promise.withResolvers<string>();
    const check = vi.spyOn(inner.turns, 'end').mockReturnValue(pending.promise);
    const stop = send('Stop');
    await waitFor(() => check.mock.calls.length > 0);
    await send('Interrupt');
    pending.resolve('Report your work.');
    expect(await stop).toBeNull();
    expect(daemon.sessions.get(session.id).state).toBe('idle');
  });

  it.each(['Check the build', '[sessionhub checks 1] Failed'])(
    'keeps an unread artifact request separate from the next prompt "%s"',
    async (next) => {
      const { session } = await startSession();
      const sessionId = session.id;
      const env = { sessionEnv: sessionId };
      const call = (tool: string, args: Record<string, unknown>) =>
        client.request('mcp.call', { caller: { ...env, parentPid: 0 }, tool, args });
      const prompt = (prompt: string) =>
        client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt }, env));
      const ask = async () => {
        await call('end_turn', { waiting_for: 'answer', question: 'Approve the preview?' });
        await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
        return client.request('overview.get', { sessionId });
      };
      await prompt('Prepare a preview');
      const url = 'https://example.com/page';
      await call('add_artifact', { kind: 'other', title: 'Page', url });
      await call('show_artifacts', { artifacts: [url] });
      const review = await ask();
      expect(review.artifactRequest?.canPairWithQuestion).toBe(true);
      await prompt(next);
      const later = await ask();
      expect(later.artifactRequest).toMatchObject({
        id: review.artifactRequest!.id,
        canPairWithQuestion: false,
      });
    },
  );

  it('keeps links from transcript text and tool output out of Artifacts', async () => {
    const { session } = await startSession();
    const env = { sessionEnv: session.id };
    const transcript = join(home, 'session.jsonl');
    const content = 'See [docs](https://example.com/guide) and https://claude.ai/artifact/sample';
    writeFileSync(
      transcript,
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content } }),
    );
    await client.request(
      'hooks.event',
      hookEvent(
        'PostToolUse',
        {
          transcript_path: transcript,
          tool_name: 'Bash',
          tool_input: { command: 'cat README.md' },
          tool_response: { stdout: content },
        },
        env,
      ),
    );
    await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
    expect(await client.request('overview.get', { sessionId: session.id })).toMatchObject({
      lastMessage: content,
      artifacts: [],
      artifactRequest: null,
    });
  });

  it('lists only locally requested links even when a child shares the same URL', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    daemon.store.insertSession(sessionRecord({ id: 'child', parentId: sessionId }));
    const url = 'https://example.com/preview';
    const other = 'https://example.com/reference';
    const call = (tool: string, args: Record<string, unknown>) =>
      client.request('mcp.call', { caller: { sessionEnv: sessionId, parentPid: 0 }, tool, args });
    await call('add_artifact', { kind: 'other', title: 'Reference', url: other });
    await call('add_artifact', { kind: 'file', title: 'Plan', path: 'docs/plan.md' });
    await call('add_artifact', { kind: 'claude', title: 'Preview', url });
    const preview = daemon.store.addArtifact('child', {
      kind: 'claude',
      title: 'Child preview',
      url,
    });
    daemon.store.setArtifactRequest('child', [preview.id], null);
    const child = await client.request('overview.get', { sessionId: 'child' });
    expect(child.artifacts).toMatchObject([{ title: 'Child preview', listed: true }]);
    const parent = await client.request('overview.get', { sessionId });
    expect(parent.artifacts.map((a) => a.sessionId)).toEqual([sessionId, sessionId, sessionId]);
    expect(parent.artifactRequest).toBeNull();
    const listed = async () => {
      const { artifacts } = await client.request('overview.get', { sessionId });
      return artifacts
        .filter((a) => a.listed !== false)
        .map((a) => a.title)
        .sort();
    };
    expect(await listed()).toEqual(['Plan']);
    await call('show_artifacts', { artifacts: [url] });
    expect(await listed()).toEqual(['Plan', 'Preview']);
    const review = await client.request('overview.get', { sessionId });
    expect(review.artifactRequest?.artifactIds).toEqual([
      parent.artifacts.find((a) => a.url === url)!.id,
    ]);
    await call('show_artifacts', { artifacts: [other] });
    expect(await listed()).toEqual(['Plan', 'Preview', 'Reference']);
  });

  it('marks artifacts for the owner through MCP until the owner dismisses the request', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const sessionId = session.id;
    const call = (tool: string, args: Record<string, unknown>) =>
      client.request('mcp.call', { caller: { sessionEnv: sessionId, parentPid: 0 }, tool, args });
    const url = 'https://example.com/page';
    await call('add_artifact', { kind: 'other', title: 'Page', url });
    await call('show_artifacts', { artifacts: [url], note: 'Try the form.' });
    const { artifacts, artifactRequest } = await client.request('overview.get', { sessionId });
    expect(artifactRequest).toMatchObject({
      artifactIds: [artifacts[0]!.id],
      note: 'Try the form.',
    });
    const requestId = artifactRequest!.id;
    await client.request('artifacts.dismissRequest', { sessionId, requestId });
    const after = await client.request('overview.get', { sessionId });
    expect(after.artifactRequest).toBeNull();
    expect(after.artifacts).toMatchObject([{ url, listed: true }]);
  });

  it('lets the agent report through MCP and shows it in the overview', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const { text } = await client.request('mcp.call', {
      caller,
      tool: 'report_status',
      args: { summary: 'The restore loop works.', phases: [{ title: 'Restore', state: 'done' }] },
    });
    expect(text).toBe('Status recorded.');

    const overview = await client.request('overview.get', { sessionId: session.id });
    expect(overview.status).toMatchObject({
      summary: 'The restore loop works.',
      phases: [{ title: 'Restore', state: 'done' }],
    });
  });

  it('lets the agent name a session until the owner renames it', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('mcp.call', {
      caller,
      tool: 'name_session',
      args: { title: 'Retry failed restores' },
    });
    const titleOf = async () =>
      (await client.request('sessions.list', {})).find((item) => item.id === session.id)!.title;
    expect(await titleOf()).toBe('Retry failed restores');
    await client.request('sessions.rename', { sessionId: session.id, title: 'My restores' });
    await client.request('mcp.call', { caller, tool: 'name_session', args: { title: 'Other' } });
    expect(await titleOf()).toBe('My restores');
  });

  it('keeps the title that the owner gave a new session when the agent names it', async () => {
    const session = await client.request('sessions.create', { cwd: repo, title: 'Login bug' });
    const { text } = await client.request('mcp.call', {
      caller: { sessionEnv: session.id, parentPid: 0 },
      tool: 'name_session',
      args: { title: 'Retry failed restores' },
    });
    expect(text).toBe('The owner named this session "Login bug", so the title stays.');
  });

  it('rejects MCP arguments that do not match the tool schema', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await expect(
      client.request('mcp.call', {
        caller: { sessionEnv: session.id, parentPid: 0 },
        tool: 'report_status',
        args: {},
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('offers the Changes list and reads a selected patch from its version', async () => {
    const hello = await client.request('hello', { client: 'test' });
    expect(hello.features).toEqual(expect.arrayContaining(['changes-summary', 'changes-folders']));
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    writeFileSync(join(repo, 'notes.md'), '# Notes\n');
    const list = await client.request('changes.get', { sessionId, mode: 'folders' });
    expect(list.workspaces).toMatchObject([{ filesPending: true, diff: [] }]);
    const roots = [list.workspaces[0]!.root];
    const view = await client.request('changes.get', { sessionId, mode: 'summary', roots });
    const workspace = view.workspaces[0]!;
    const summary = workspace.diff.find((file) => file.path === 'notes.md')!;
    expect(summary).toMatchObject({ additions: 1, hunks: [], patchVersion: expect.any(String) });
    const selection = {
      sessionId,
      root: workspace.root,
      path: summary.path,
      version: summary.patchVersion!,
    };
    const patch = await client.request('changes.patch', selection);
    expect(patch.hunks).toMatchObject([{ lines: [{ text: '# Notes' }] }]);
    expect(await client.request('files.read', selection)).toEqual({ content: '# Notes\n' });
    writeFileSync(join(repo, 'notes.md'), 'Updated text');
    await expect(client.request('files.read', selection)).rejects.toMatchObject({
      code: 'outdated',
    });
  });

  it('groups changed files as the agent explained them, with unclaimed files first', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    writeFileSync(
      join(repo, 'restore.go'),
      'package app\n\nfunc restore() error {\n\treturn nil\n}\n',
    );
    writeFileSync(join(repo, 'notes.md'), '# Notes\n');
    await client.request('mcp.call', {
      caller: { sessionEnv: session.id, parentPid: 0 },
      tool: 'explain_changes',
      args: {
        changes: [
          {
            title: 'Return errors',
            summary: 'restore returns an error.',
            files: [{ path: 'restore.go', note: 'New signature.' }],
          },
        ],
      },
    });

    const view = await client.request('changes.get', { sessionId: session.id });
    const [workspace] = view.workspaces;
    expect(workspace).toMatchObject({ root: realpathSync(repo), isGit: true });
    expect(
      workspace!.changes.map((change) => [change.title, change.files.map((file) => file.path)]),
    ).toEqual([
      ['Not explained', ['notes.md']],
      ['Return errors', ['restore.go']],
    ]);
    expect(workspace!.changes[1]!.files[0]).toMatchObject({ note: 'New signature.' });
  });

  /**
   * Makes the worktree `.claude/worktrees/demo` of the repository in an ignored folder, as
   * an agent of the session would, with the marker that the git hook writes, and a new
   * file in it. Returns the real path of the worktree.
   */
  const makeMarkedWorktree = (sessionId: string): string => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: gitTestEnv });
    writeFileSync(join(repo, '.gitignore'), '.claude/\n');
    git('add', '.gitignore');
    git('commit', '-q', '-m', 'ignore');
    git('worktree', 'add', '-q', '.claude/worktrees/demo', '-b', 'demo');
    writeFileSync(join(repo, '.git/worktrees/demo', MARKER_FILE), `${sessionId}\n`);
    const worktree = realpathSync(join(repo, '.claude/worktrees/demo'));
    writeFileSync(join(worktree, 'demo.txt'), 'demo\n');
    return worktree;
  };

  it('shows a worktree that the session made in Changes, without the Worktrees tab', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const worktree = makeMarkedWorktree(session.id);

    const view = await client.request('changes.get', { sessionId: session.id });
    const workspace = view.workspaces.find((item) => item.root === worktree);
    expect(workspace?.changes.flatMap((change) => change.files.map((file) => file.path))).toEqual([
      'demo.txt',
    ]);
    await client.request('changes.get', { sessionId: session.id });
    expect(daemon.store.getSession(session.id)!.workspaces).toEqual([worktree]);
    expect(
      daemon.store
        .activityOf([session.id])
        .filter((entry) => entry.text === `Made the worktree ${worktree}`),
    ).toHaveLength(1);
  });

  it('counts the files of a worktree made in the turn in the reminder at its Stop', async () => {
    await restartDaemon(undefined, { reminderTimeoutMs: 20_000 });
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await snapshotTime();
    makeMarkedWorktree(session.id);
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('demo.txt');
  });

  it.each(['MCP', 'Stop'])(
    'separates a review from a main checkout warning delivered through %s',
    async (delivery) => {
      await restartDaemon(undefined, waitForGit);
      const { id: sessionId } = await client.request('sessions.create', { cwd: linkedWorktree() });
      const env = { sessionEnv: sessionId };
      const caller = { ...env, parentPid: 0 };
      const url = 'https://example.com/preview';
      daemon.store.addArtifact(sessionId, { kind: 'other', title: 'Preview', url });
      await client.request('mcp.call', {
        caller,
        tool: 'show_artifacts',
        args: { artifacts: [url] },
      });
      writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
      const warning =
        delivery === 'MCP'
          ? (await client.request('mcp.call', { caller, tool: 'read_status', args: {} })).text
          : (await client.request('hooks.event', hookEvent('Stop', {}, env)))?.stdout;
      expect(warning).toContain('backup.sh');
      await client.request('mcp.call', {
        caller,
        tool: 'end_turn',
        args: { waiting_for: 'answer', question: 'Move the changes?' },
      });
      const { artifactRequest } = await client.request('overview.get', { sessionId });
      expect(artifactRequest?.canPairWithQuestion).toBe(false);
    },
  );

  /** Waits for the first snapshot of the main checkout, so that a later change warns. */
  const checkoutSnapshot = (sessionId: string) =>
    daemon['checkoutWatch'].check(daemon.store.getSession(sessionId)!);

  it('warns once in the MCP reply of a worktree session that changed the main checkout', async () => {
    await restartDaemon(undefined, waitForGit);
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const call = () =>
      client.request('mcp.call', { caller, tool: 'read_status', args: {} }).then((r) => r.text);
    expect(await call()).not.toContain('main checkout');
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const warned = await call();
    expect(warned).toContain('backup.sh');
    expect(warned).toContain('restore the main checkout');
    expect(daemon.store.getSession(session.id)!.attention).toBeNull();
    expect(await call()).not.toContain('backup.sh');
  });

  it('answers an MCP call within the time limit when the main checkout reads slowly', async () => {
    let hold: Promise<void> | null = null;
    let release = () => {};
    await restartDaemon(() => {}, {
      readMainCheckout: async (main) => {
        const state = await readMainCheckout(main);
        await hold;
        return state;
      },
    });
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const call = () =>
      client.request('mcp.call', { caller, tool: 'read_status', args: {} }).then((r) => r.text);
    await checkoutSnapshot(session.id);
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    hold = new Promise((done) => (release = done));
    const started = Date.now();
    expect(await call()).not.toContain('backup.sh');
    expect(Date.now() - started).toBeLessThan(4000);
    hold = null;
    release();
    await vi.waitFor(async () => expect(await call()).toContain('backup.sh'), {
      timeout: waitTimeout,
    });
  });

  it('adds the main checkout warning to the Stop reminder of a worktree session', async () => {
    await restartDaemon(undefined, waitForGit);
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await checkoutSnapshot(session.id);
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('restore the main checkout');
    expect(output.reason).toContain('backup.sh');
  });

  it('gives the main checkout warning of an interrupted Stop to the next tool call', async () => {
    let hold: Promise<void> | null = null;
    const release = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    await restartDaemon(() => {}, {
      ...waitForGit,
      readMainCheckout: async (main) => {
        const state = await readMainCheckout(main);
        if (hold) reading.resolve();
        await hold;
        return state;
      },
    });
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await checkoutSnapshot(session.id);
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    hold = release.promise;
    const stop = client.request('hooks.event', hookEvent('Stop', {}, env));
    await reading.promise;
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Wait' }, env));
    hold = null;
    release.resolve();
    expect(await stop).toBeNull();
    const call = () =>
      client
        .request('mcp.call', { caller: { ...env, parentPid: 0 }, tool: 'read_status', args: {} })
        .then(({ text }) => text);
    expect(await call()).toContain('backup.sh');
    expect(await call()).not.toContain('backup.sh');
  });

  it('ends the turn as idle after the agent got the main checkout warning', async () => {
    await restartDaemon(undefined, waitForGit);
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const env = { sessionEnv: session.id };
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env));
    await checkoutSnapshot(session.id);
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const blocked = await client.request('hooks.event', hookEvent('Stop', {}, env));
    expect(blocked!.stdout).toContain('backup.sh');
    await client.request('hooks.event', hookEvent('Stop', { stop_hook_active: true }, env));
    expect(daemon.store.getSession(session.id)).toMatchObject({ state: 'idle', attention: null });
  });

  it('answers the first hook of a session after the first snapshot of its main checkout', async () => {
    let hold: Promise<void> | null = null;
    let release = () => {};
    let state = await readMainCheckout(repo);
    await restartDaemon(() => {}, {
      ...waitForGit,
      readMainCheckout: async () => {
        const read = state;
        await hold;
        return read;
      },
    });
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    const env = { sessionEnv: session.id };
    hold = new Promise((done) => (release = done));
    let answered = false;
    const first = client
      .request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, env))
      .then(() => (answered = true));
    // Less than FIRST_SNAPSHOT_WAIT_MS, after which the hook gets its answer anyway.
    await new Promise((done) => setTimeout(done, 300));
    expect(answered).toBe(false);
    hold = null;
    release();
    await first;
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    state = await readMainCheckout(repo);
    const caller = { sessionEnv: session.id, parentPid: 0 };
    const { text } = await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    expect(text).toContain('backup.sh');
  });

  it('answers the first hook of a session at its limit when the main checkout never reads', async () => {
    let release = () => {};
    const hold = new Promise<void>((done) => (release = done));
    let markRead = () => {};
    const read = new Promise<void>((done) => (markRead = done));
    await restartDaemon(() => {}, {
      readMainCheckout: async (main) => {
        const state = await readMainCheckout(main);
        markRead();
        await hold;
        return state;
      },
    });
    const session = await client.request('sessions.create', { cwd: linkedWorktree() });
    // Only the test moves this clock, so the speed of the computer does not count.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const handling = 700;
    const handle = daemon.claude.handle.bind(daemon.claude);
    vi.spyOn(daemon.claude, 'handle').mockImplementation((...args) => {
      const handled = handle(...args);
      vi.advanceTimersByTime(handling);
      return handled;
    });
    let answered = false;
    const first = client
      .request(
        'hooks.event',
        hookEvent('UserPromptSubmit', { prompt: 'Fix it' }, { sessionEnv: session.id }),
      )
      .then(() => (answered = true));
    try {
      await read;
      vi.advanceTimersByTime(FIRST_SNAPSHOT_WAIT_MS - handling - 1);
      // The answer to a later request comes after an answer that the daemon already sent.
      await client.request('hello', { client: 'test' });
      expect(answered).toBe(false);
      vi.advanceTimersByTime(1);
      await client.request('hello', { client: 'test' });
      expect(answered).toBe(true);
    } finally {
      vi.useRealTimers();
      release();
      await first;
    }
  });

  it('gives no main checkout warning to a session whose folder is the main checkout', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const caller = { sessionEnv: session.id, parentPid: 0 };
    await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    writeFileSync(join(repo, 'backup.sh'), 'echo backup\n');
    const { text } = await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
    expect(text).not.toContain('main checkout');
  });

  it('names the unexplained work of its worktree at the Stop of a turn that changed nothing', async () => {
    await restartDaemon(() => {}, { reminderTimeoutMs: 20_000 });
    const session = await client.request('sessions.create', { cwd: repo });
    const env = { sessionEnv: session.id };
    makeMarkedWorktree(session.id);
    await client.request('hooks.event', hookEvent('UserPromptSubmit', { prompt: 'Why?' }, env));
    await snapshotTime();
    const answer = await client.request('hooks.event', hookEvent('Stop', {}, env));
    const output = JSON.parse(answer!.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain(
      'Earlier turns changed files that no explanation covers: demo.txt.',
    );
  });

  it('accepts a folder of the session by another name, through a symlink', async () => {
    const link = join(home, 'link');
    symlinkSync(repo, link);
    const session = await client.request('sessions.create', { cwd: link });
    const { content } = await client.request('files.read', {
      sessionId: session.id,
      root: link,
      path: 'restore.go',
    });
    expect(content).toContain('func restore()');
  });
});

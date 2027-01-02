import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import type { HookEventParams } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, reviewRecord, sessionRecord } from '../../test/helpers.ts';
import { ClaudeInbox } from './claude-inbox.ts';
import { inboxOf } from './inbox-of.ts';
import { codexLaunchPrompt } from './codex-events.ts';
import { ClaudeAdapter, collectTranscriptReplies } from './claude-adapter.ts';
import { TurnReports } from './turn-reports.ts';

function setup(store = memoryStore()) {
  const agent = { running: true };
  const notifier = quietNotifier();
  const adapter = new ClaudeAdapter({
    store,
    notifier,
    savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
    agentProcessRunning: () => agent.running,
    agentShellPid: () => SHELL,
  });
  return { store, adapter, agent, notifier };
}

/** The pid of the shell of the agent terminal. */
const SHELL = 7000;
/** A pid that no process has. */
const DEAD = 2 ** 22 + 5;

/** The ancestors of a hook that `claude` ran through `sh`, with `claude` started by `parents`. */
function chain(claude: number, ...parents: Array<[number, string]>): Partial<HookEventParams> {
  const all: Array<[number, string]> = [[900, 'sh'], [claude, 'claude'], ...parents];
  return { ancestors: all.map(([pid]) => pid), ancestorNames: all.map(([, name]) => name) };
}

function hook(
  event: string,
  payload: Record<string, unknown>,
  patch: Partial<HookEventParams> = {},
): HookEventParams {
  return {
    agent: 'claude',
    event,
    payload: { session_id: 'claude-1', ...payload },
    sessionEnv: null,
    configDir: null,
    ancestors: [],
    at: 1000,
    ...patch,
  };
}

describe('ClaudeAdapter', () => {
  it('refreshes install status when a tool hook discovers an outside profile', async () => {
    const { adapter, notifier } = setup();
    const notices: unknown[] = [];
    notifier.on('changed', (event) => notices.push(event));
    const profile = { configDir: join(tmpdir(), 'outside-profile') };
    const args = { cwd: process.cwd(), tool_name: 'Read' };
    const session = adapter.handle(hook('PreToolUse', args, profile));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(session?.outside).toBe(true);
    expect(notices).toContainEqual({ topic: 'sessions', sessionId: null });
    notices.length = 0;
    adapter.handle(hook('PostToolUse', args, profile));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(notices).toContainEqual({ topic: 'sessions', sessionId: session!.id });
    expect(notices).not.toContainEqual({ topic: 'sessions', sessionId: null });
  });

  it('scopes tool activity to the session and its parent until the configuration folder changes', async () => {
    const { store, adapter, notifier } = setup();
    store.insertSession(sessionRecord({ id: 'parent' }));
    store.insertSession(
      sessionRecord({
        id: 'child',
        parentId: 'parent',
        agentSessionId: 'claude-1',
        hooksSeen: true,
        state: 'working',
      }),
    );
    const notices: unknown[] = [];
    notifier.on('changed', (event) => notices.push(event));
    const send = async (event: string, configDir: string | null) => {
      adapter.handle(hook(event, { tool_name: 'Read' }, { sessionEnv: 'child', configDir }));
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await send('PreToolUse', null);
    expect(notices).toEqual(
      expect.arrayContaining([
        { topic: 'sessions', sessionId: 'child' },
        { topic: 'overview', sessionId: 'child' },
        { topic: 'overview', sessionId: 'parent' },
      ]),
    );
    expect(notices).not.toContainEqual({ topic: 'sessions', sessionId: null });
    await send('PostToolUse', join(tmpdir(), 'new-profile'));
    expect(notices).toContainEqual({ topic: 'sessions', sessionId: null });
  });

  it('rejects a delayed socket check-in from the previous Claude shell', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', agentSessionId: 'claude-1' }));
    const start = (pid: number, shell: number) =>
      adapter.handle(
        hook(
          'SessionStart',
          { source: 'resume' },
          { sessionEnv: 'hosted', ...chain(pid, [shell, 'bash']) },
        ),
      );
    expect(start(910, SHELL + 1)).toBeNull();
    expect(store.getSession('hosted')?.hooksSeen).toBe(false);
    expect(start(911, SHELL)).toMatchObject({ hooksSeen: true });
  });

  it('keeps the resume ID from shutdown when an older start arrives from the spool', () => {
    const store = memoryStore();
    let closing = true;
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: tmpdir(),
      agentProcessRunning: () => false,
      agentShellPid: () => null,
      shutdown: () => (closing ? 'Stopped' : undefined),
    });
    store.insertSession(sessionRecord({ id: 'hosted', state: 'starting' }));
    const env = { sessionEnv: 'hosted', ...chain(910, [SHELL, 'bash']) };
    adapter.handle(hook('SessionStart', { session_id: 'new' }, { ...env, at: 20 }));
    adapter.handle(hook('SessionEnd', { session_id: 'new' }, { ...env, at: 30 }));
    closing = false;
    store.updateSession('hosted', { state: 'ended' });
    adapter.handle(hook('SessionStart', { session_id: 'old' }, { ...env, at: 10 }), true);
    expect(store.getSession('hosted')?.agentSessionId).toBe('new');
  });

  it.each([false, true])(
    'keeps the completion report when startup replays a prompt handled during Stop (spooled=%s)',
    (spooled) => {
      const store = memoryStore();
      const options = {
        store,
        notifier: quietNotifier(),
        savedCopiesDir: tmpdir(),
        agentProcessRunning: () => false,
        agentShellPid: () => null,
      };
      const adapter = new ClaudeAdapter({ ...options, shutdown: () => 'Stopped' });
      const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
      store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', done }));
      const prompt = hook(
        'UserPromptSubmit',
        { prompt: 'Check the ports' },
        { sessionEnv: 'hosted' },
      );
      adapter.handle(prompt, spooled);
      expect(store.activityShown('hosted', [], 0).map((entry) => entry.text)).toContain(
        'Check the ports',
      );
      const report = { ...done, clearedAt: 2000 };
      store.updateSession('hosted', { state: 'ended', done: report });
      const restarted = new ClaudeAdapter({ ...options, startedAt: () => 3000 });
      restarted.handle(prompt, true, true);
      expect(store.getSession('hosted')).toMatchObject({ state: 'ended', done: report });
    },
  );

  it('ignores a saved Claude exit once the replacement shell exists', () => {
    const store = memoryStore();
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: tmpdir(),
      agentProcessRunning: () => true,
      agentShellPid: () => SHELL,
      startedAt: () => 2000,
    });
    store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', agentSessionId: 'claude-1' }));
    adapter.handle(hook('SessionEnd', {}, { sessionEnv: 'hosted' }), true);
    expect(store.getSession('hosted')).toMatchObject({ state: 'idle', hooksSeen: false });
  });

  it('registers a session that started outside sessionhub on its first hook', () => {
    const { store, adapter } = setup();
    const notes = join(realpathSync(mkdtempSync(join(tmpdir(), 'outside-'))), 'notes');
    mkdirSync(notes);
    symlinkSync(notes, `${notes}-link`);
    adapter.handle(
      hook(
        'SessionStart',
        { cwd: `${notes}-link` },
        { configDir: '/home/me/.claude-work', ancestors: [40, 30] },
      ),
    );
    const [session] = store.listSessions();
    expect(session).toMatchObject({
      outside: true,
      title: 'notes',
      cwd: notes,
      agentSessionId: 'claude-1',
      configDir: '/home/me/.claude-work',
      ancestors: [40, 30],
      hooksSeen: true,
    });
  });

  it('registers no outside session without an absolute folder that exists', () => {
    const { store, adapter } = setup();
    const file = join(mkdtempSync(join(tmpdir(), 'outside-')), 'notes.md');
    writeFileSync(file, '');
    for (const cwd of [undefined, 'notes', '/no/such/folder', file])
      adapter.handle(hook('SessionStart', cwd === undefined ? {} : { cwd }));
    expect(store.listSessions()).toEqual([]);
  });

  it('changes no state of a hosted session after its agent stopped, or of an archived one', () => {
    const { store, adapter, agent } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(
      sessionRecord({ id: 'hosted', state: 'ended', agentSessionId: 'claude-1' }),
    );
    agent.running = false;
    for (const event of [
      'PreToolUse',
      'PostToolUse',
      'UserPromptSubmit',
      'Stop',
      'PermissionRequest',
    ])
      adapter.handle(hook(event, {}, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'ended', attention: null });

    agent.running = true;
    store.updateSession('hosted', { state: 'archived' });
    for (const event of ['PermissionRequest', 'SessionEnd', 'PreToolUse'])
      adapter.handle(hook(event, {}, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'archived', attention: null });
  });

  it('ignores hooks of another Claude in the environment of a hosted session', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', agentSessionId: 'claude-1' }));
    adapter.handle(hook('SessionEnd', { session_id: 'claude-2' }, env));
    adapter.handle(hook('PreToolUse', { session_id: 'claude-2' }, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'idle', agentSessionId: 'claude-1' });

    const agent = { ...env, ...chain(process.pid, [SHELL, 'bash']) };
    adapter.handle(hook('SessionEnd', { reason: 'clear' }, agent));
    adapter.handle(hook('SessionStart', { session_id: 'claude-3', source: 'clear' }, agent));
    expect(store.getSession('hosted')).toMatchObject({ state: 'idle', agentSessionId: 'claude-3' });
  });

  it('tells the overview of the parent session about a hook of its child', () => {
    const store = memoryStore();
    const notifier = quietNotifier();
    const changed = vi.spyOn(notifier, 'changed');
    const adapter = new ClaudeAdapter({
      store,
      notifier,
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
    });
    store.insertSession(sessionRecord({ id: 'parent' }));
    store.insertSession(sessionRecord({ id: 'child', parentId: 'parent' }));
    adapter.handle(hook('Stop', {}, { sessionEnv: 'child' }));
    expect(changed).toHaveBeenCalledWith('overview', 'parent');
  });

  it('hands over the message socket of the agent only while the session delivers at once', () => {
    const store = memoryStore();
    const setInbox = vi.fn();
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
      setInbox,
      inboxOf: (session, event, hook) =>
        inboxOf(session, { command: 'claude', hasMessageRule: true }, event, hook, {}),
    });
    store.insertSession(sessionRecord({ id: 'S' }));
    const from = { sessionEnv: 'S', inbox: { address: '/run/a.sock', token: 't' } };
    adapter.handle(hook('SessionStart', {}, from));
    expect(setInbox).not.toHaveBeenCalled();
    adapter.handle(hook('UserPromptSubmit', { permission_mode: 'default' }, from));
    expect(setInbox).toHaveBeenLastCalledWith('S', expect.any(ClaudeInbox));
    adapter.handle(hook('Stop', { permission_mode: 'bypassPermissions' }, from));
    expect(setInbox).toHaveBeenLastCalledWith('S', null);
  });

  it('lets a spooled event take the message socket away, but not bring one', () => {
    const store = memoryStore();
    const setInbox = vi.fn();
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
      setInbox,
      inboxOf: (session, event, hook) =>
        inboxOf(session, { command: 'claude', hasMessageRule: true }, event, hook, {}),
    });
    store.insertSession(sessionRecord({ id: 'S' }));
    const at = Date.now();
    const from = { sessionEnv: 'S', inbox: { address: '/run/a.sock', token: 't' } };
    const spooled = (mode: string, when: number) =>
      adapter.handle(hook('PreToolUse', { permission_mode: mode }, { ...from, at: when }), true);
    spooled('default', at);
    expect(setInbox).not.toHaveBeenCalled();
    adapter.handle(hook('UserPromptSubmit', { permission_mode: 'default' }, { ...from, at }));
    setInbox.mockClear();
    spooled('plan', at - 1);
    expect(setInbox).not.toHaveBeenCalled();
    spooled('plan', at + 1);
    expect(setInbox).toHaveBeenCalledWith('S', null);
  });

  it('recovers a clear from the previous Claude process before reopening', () => {
    const store = memoryStore();
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: tmpdir(),
      agentProcessRunning: () => false,
      agentShellPid: () => null,
      startedAt: () => 2000,
    });
    store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', agentSessionId: 'claude-1' }));
    const agent = { sessionEnv: 'hosted', ...chain(DEAD, [DEAD + 1, 'bash']) };
    adapter.handle(hook('SessionStart', { source: 'resume' }, agent), true);
    adapter.handle(hook('SessionStart', { session_id: 'cleared', source: 'clear' }, agent), true);
    expect(store.getSession('hosted')?.agentSessionId).toBe('cleared');
  });

  it.each([
    ['idle', false],
    ['idle', true],
    ['needs_you', true],
  ] as const)(
    'accepts a fork on resume only from the replacement agent terminal (%s, spooled=%s)',
    (state, spooled) => {
      const { store, adapter } = setup();
      store.insertSession(
        sessionRecord({
          id: 'hosted',
          state,
          agentSessionId: 'original',
          ...(state === 'needs_you'
            ? { attentionKind: 'review' as const, attention: 'New comment' }
            : {}),
        }),
      );
      const start = (pid: number, shell: number) =>
        adapter.handle(
          hook(
            'SessionStart',
            { session_id: 'forked', source: 'resume' },
            { sessionEnv: 'hosted', ...chain(pid, [shell, 'bash']) },
          ),
          spooled,
        );
      expect(start(910, SHELL + 1)).toBeNull();
      expect(start(911, SHELL)).toMatchObject({ agentSessionId: 'forked', hooksSeen: true });
    },
  );

  it('takes a new Claude session id only from the Claude of the agent terminal', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    const agent = { ...env, ...chain(process.pid, [SHELL, 'bash']) };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'starting' }));
    adapter.handle(hook('SessionStart', { source: 'startup' }, agent));
    adapter.handle(hook('SessionStart', { session_id: 'claude-2', source: 'compact' }, agent));
    // A `claude -p` that the agent runs through its Bash tool.
    const nested = chain(950, [960, 'bash'], [process.pid, 'claude'], [SHELL, 'bash']);
    adapter.handle(
      hook('SessionStart', { session_id: 'child', source: 'resume' }, { ...env, ...nested }),
    );
    const execed = {
      ancestors: [950, process.pid, SHELL],
      ancestorNames: ['claude', 'claude', 'bash'],
    };
    adapter.handle(
      hook('SessionStart', { session_id: 'child', source: 'clear' }, { ...env, ...execed }),
    );
    expect(store.getSession('hosted')!.agentSessionId).toBe('claude-1');
    adapter.handle(hook('SessionStart', { session_id: 'claude-3', source: 'clear' }, agent));
    expect(store.getSession('hosted')!.agentSessionId).toBe('claude-3');
  });

  it('takes a new Claude session id from a spooled clear of the agent after its processes ended', () => {
    const { store, adapter } = setup();
    const agent = { sessionEnv: 'hosted', ...chain(DEAD, [SHELL, 'bash']) };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'starting' }));
    adapter.handle(hook('SessionStart', { source: 'startup' }, agent));
    adapter.handle(hook('SessionStart', { session_id: 'claude-2', source: 'clear' }, agent), true);
    adapter.handle(hook('UserPromptSubmit', { session_id: 'claude-2', prompt: 'hi' }, agent), true);
    expect(store.getSession('hosted')).toMatchObject({
      agentSessionId: 'claude-2',
      state: 'working',
    });
  });

  it('brings an ended session back when Claude starts again in its terminal', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'starting' }));
    adapter.handle(hook('SessionStart', {}, { ...env, ...chain(DEAD, [SHELL, 'bash']) }));
    adapter.handle(hook('SessionEnd', { reason: 'prompt_input_exit' }, env));
    expect(store.getSession('hosted')!.state).toBe('ended');
    // A wrapper script named claude that does not exec, as Linux names a script.
    const again = { ...env, ...chain(process.pid, [960, 'claude'], [SHELL, 'bash']) };
    const start = hook('SessionStart', { session_id: 'claude-2', source: 'startup' }, again);
    adapter.handle(start, true);
    // A Claude whose chain passes a Claude that ran a hook was started by that Claude.
    const other = { ...env, ...chain(DEAD + 1, [SHELL, 'bash']) };
    adapter.handle(hook('Stop', { session_id: 'other' }, other));
    const nested = { ...env, ...chain(950, [DEAD + 1, 'claude'], [SHELL, 'bash']) };
    adapter.handle(hook('SessionStart', { session_id: 'child', source: 'startup' }, nested));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'ended',
      agentSessionId: 'claude-1',
    });
    adapter.handle(start);
    expect(store.getSession('hosted')).toMatchObject({ state: 'idle', agentSessionId: 'claude-2' });
  });

  it('takes a spooled clear after a later event of the new id came over the socket', () => {
    const { store, adapter } = setup();
    const agent = { sessionEnv: 'hosted', ...chain(process.pid, [SHELL, 'bash']) };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'starting' }));
    adapter.handle(hook('SessionStart', { session_id: 'A' }, { ...agent, at: 1000 }));
    adapter.handle(hook('Stop', { session_id: 'A' }, { ...agent, at: 2000 }));
    const clear = hook(
      'SessionStart',
      { session_id: 'B', source: 'clear' },
      { ...agent, at: 3000 },
    );
    const prompt = { session_id: 'B', prompt: 'hi' };
    adapter.handle(hook('UserPromptSubmit', prompt, { ...agent, at: 4000 }));
    adapter.handle(clear, true);
    expect(store.getSession('hosted')!.agentSessionId).toBe('B');
    adapter.handle(hook('UserPromptSubmit', prompt, { ...agent, at: 5000 }));
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it('keeps an ended session ended while its recorded Claude still runs', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'starting' }));
    adapter.handle(hook('SessionStart', {}, { ...env, ...chain(process.pid, [SHELL, 'bash']) }));
    adapter.handle(hook('SessionEnd', {}, env));
    const other = { ...env, ...chain(950, [SHELL, 'bash']) };
    adapter.handle(hook('SessionStart', { session_id: 'child', source: 'startup' }, other));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'ended',
      agentSessionId: 'claude-1',
    });
  });

  it('changes nothing for a spooled event older than one that came over the socket', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(
      sessionRecord({ id: 'hosted', state: 'working', transcriptPath: '/t/a.jsonl' }),
    );
    adapter.handle(hook('Stop', {}, { ...env, at: 5000 }));
    adapter.handle(hook('PreToolUse', {}, { ...env, at: 1000 }), true);
    adapter.handle(hook('SessionEnd', {}, { ...env, at: 1500 }), true);
    expect(store.getSession('hosted')!.state).toBe('idle');
    adapter.handle(hook('SessionEnd', {}, { ...env, at: 5000 }));
    const start = { session_id: 'child', source: 'startup', transcript_path: '/t/child.jsonl' };
    adapter.handle(
      hook('SessionStart', start, { ...env, ...chain(process.pid, [SHELL, 'bash']), at: 3000 }),
      true,
    );
    const old = { ...env, at: 4000, configDir: '/t/old-config' };
    adapter.handle(hook('PreToolUse', { transcript_path: '/t/old.jsonl' }, old), true);
    expect(store.getSession('hosted')).toMatchObject({
      state: 'ended',
      agentSessionId: 'claude-1',
      transcriptPath: '/t/a.jsonl',
      configDir: null,
    });
  });

  it('applies an event over the socket with a time older than the last one', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('Stop', {}, { ...env, at: 2000 }));
    adapter.handle(hook('PreToolUse', {}, { ...env, at: 1000 }));
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it.each([
    ['PermissionRequest', { tool_use_id: 'old' }],
    ['PermissionRequest', {}],
    ['PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'old' }],
    ['PostToolUse', { tool_use_id: 'current' }],
    ['Interrupt', {}],
  ] as const)('preserves the current permission across a stale %s %j', (event, payload) => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    const current = { tool_use_id: 'current' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PermissionRequest', current, { ...env, at: 2000 }));
    adapter.handle(hook(event, payload, { ...env, at: 1000 }), true);
    adapter.handle(hook('PostToolUse', { tool_use_id: 'old' }, { ...env, at: 3000 }));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
    });
    adapter.handle(hook('PostToolUse', current, { ...env, at: 4000 }));
    expect(store.getSession('hosted')).toMatchObject({ state: 'working', attentionKind: null });
  });

  it('keeps an earlier live permission pending while another tool starts and finishes', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    const first = { tool_use_id: 'first' };
    const second = { tool_use_id: 'second' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PermissionRequest', first, env));
    adapter.handle(hook('PreToolUse', second, env));
    adapter.handle(hook('PermissionRequest', second, env));
    adapter.handle(hook('PostToolUse', second, env));
    expect(store.getSession('hosted')!.state).toBe('needs_you');
    adapter.handle(hook('PostToolUse', first, env));
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it.each([false, true])(
    'restores a pending decision after answering the other (question first: %s)',
    (questionFirst) => {
      const { store, adapter } = setup();
      const env = { sessionEnv: 'hosted' };
      store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
      const permission = { tool_name: 'Bash', tool_use_id: 'p' };
      const question = { tool_name: 'AskUserQuestion', tool_use_id: 'q' };
      const first = questionFirst ? question : permission;
      const second = questionFirst ? permission : question;
      adapter.handle(hook(questionFirst ? 'PreToolUse' : 'PermissionRequest', first, env));
      const original = store.getSession('hosted')!;
      adapter.handle(hook(questionFirst ? 'PermissionRequest' : 'PreToolUse', second, env));
      adapter.handle(hook('PostToolUse', second, env));
      expect(store.getSession('hosted')).toMatchObject({
        state: 'needs_you',
        attention: original.attention,
        attentionKind: original.attentionKind,
      });
      adapter.handle(hook('PostToolUse', first, env));
      expect(store.getSession('hosted')!.state).toBe('working');
    },
  );

  it('keeps an anonymous permission pending after a separate question is answered', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    const question = { tool_name: 'AskUserQuestion', tool_use_id: 'q' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PermissionRequest', { tool_name: 'Bash' }, env));
    adapter.handle(hook('PreToolUse', question, env));
    adapter.handle(hook('PostToolUse', question, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
    });
    adapter.handle(hook('PostToolUse', { tool_name: 'Bash' }, env));
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it('keeps an anonymous permission notice pending when another tool finishes', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('Notification', { notification_type: 'permission_prompt' }, env));
    adapter.handle(hook('PostToolUse', { tool_use_id: 'other' }, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attentionKind: 'permission',
    });
  });

  describe('a permission request of Claude Code, which names no tool call', () => {
    const env = { sessionEnv: 'hosted' };
    const call = (id: string, command: string) => ({
      tool_name: 'Bash',
      tool_use_id: id,
      tool_input: { command },
    });
    const ask = ({ tool_name, tool_input }: ReturnType<typeof call>) => ({ tool_name, tool_input });
    const started = (id: string) => ({ type: 'call-started', toolUseId: id, name: 'Bash' });
    const refused = (id: string, content: string) => ({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', content, is_error: true, tool_use_id: id }],
      },
    });

    function waiting(transcript: unknown[] = []) {
      const context = setup();
      const file = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
      const write = (...entries: unknown[]) =>
        writeFileSync(file, entries.map((entry) => JSON.stringify(entry) + '\n').join(''));
      write(...transcript);
      context.store.insertSession(
        sessionRecord({
          id: 'hosted',
          state: 'working',
          agentSessionId: 'claude-1',
          transcriptPath: file,
        }),
      );
      const first = call('first', 'sleep 60');
      context.adapter.handle(hook('PreToolUse', first, env));
      context.adapter.handle(hook('PermissionRequest', ask(first), env));
      const session = () => context.store.getSession('hosted')!;
      expect(session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
      return { ...context, first, session, write };
    }

    it('ends when that call finishes', () => {
      const { adapter, first, session } = waiting();
      adapter.handle(hook('PostToolUse', first, env));
      expect(session()).toMatchObject({ state: 'working', attention: null, attentionKind: null });
    });

    it('stays when another call of the same tool finishes', () => {
      const { adapter, session } = waiting();
      const other = call('other', 'ls');
      adapter.handle(hook('PreToolUse', other, env));
      adapter.handle(hook('PostToolUse', other, env));
      expect(session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
    });

    it('ends when the transcript shows that the call started', () => {
      const { adapter, notifier, session, write } = waiting();
      const changed = vi.fn();
      notifier.on('changed', changed);
      adapter.checkAnsweredPermissions();
      expect(session().state).toBe('needs_you');
      expect(changed).not.toHaveBeenCalled();
      write(started('first'));
      adapter.checkAnsweredPermissions();
      expect(session()).toMatchObject({ state: 'working', attention: null, attentionKind: null });
    });

    it('stays when the transcript shows the start of another call', () => {
      const { adapter, session } = waiting([started('other')]);
      adapter.checkAnsweredPermissions();
      expect(session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
    });

    it('leaves the session idle when the owner refuses the call', () => {
      const { adapter, session } = waiting([
        refused(
          'first',
          'The tool use was rejected. STOP what you are doing and wait for the user.',
        ),
      ]);
      adapter.checkAnsweredPermissions();
      expect(session()).toMatchObject({ state: 'idle', attention: null, attentionKind: null });
    });

    it('keeps the session working when the owner refuses with an instruction', () => {
      const { adapter, session } = waiting([
        refused('first', 'The tool use was rejected. The user said: use rg instead'),
      ]);
      adapter.checkAnsweredPermissions();
      expect(session()).toMatchObject({ state: 'working', attention: null });
    });

    it('shows the next request after the first call started', () => {
      const { adapter, session } = waiting([started('first')]);
      const second = call('second', 'make');
      adapter.handle(hook('PreToolUse', second, env));
      adapter.handle(hook('PermissionRequest', ask(second), env));
      adapter.checkAnsweredPermissions();
      expect(session()).toMatchObject({
        state: 'needs_you',
        attention: 'Wants to run Bash: make',
        attentionKind: 'permission',
      });
      adapter.handle(hook('PostToolUse', second, env));
      expect(session().state).toBe('working');
    });

    it.each([
      ['one', 'two'],
      ['two', 'one'],
    ])('keeps two calls with the same input apart (%s starts first)', (earlier, later) => {
      const { adapter, session, write } = waiting();
      adapter.handle(hook('Stop', {}, env));
      adapter.handle(hook('UserPromptSubmit', { prompt: 'Again' }, env));
      const twins = [call('one', 'make'), call('two', 'make')];
      for (const twin of twins) adapter.handle(hook('PreToolUse', twin, env));
      for (const twin of twins) adapter.handle(hook('PermissionRequest', ask(twin), env));
      write(started(earlier));
      adapter.checkAnsweredPermissions();
      expect(session()).toMatchObject({ state: 'needs_you', attentionKind: 'permission' });
      write(started(earlier), started(later));
      adapter.checkAnsweredPermissions();
      expect(session().state).toBe('working');
    });

    it('still finds its call after another Claude in the session stops', () => {
      const { adapter, session } = waiting();
      const second = call('second', 'make');
      const nested = { ...second, session_id: 'nested', tool_use_id: 'nested' };
      adapter.handle(hook('PreToolUse', second, env));
      adapter.handle(hook('PreToolUse', nested, env));
      adapter.handle(hook('Stop', { session_id: 'nested' }, env));
      adapter.handle(hook('PermissionRequest', ask(second), env));
      adapter.handle(hook('PostToolUse', call('first', 'sleep 60'), env));
      expect(session().attention).toBe('Wants to run Bash: make');
      adapter.handle(hook('PostToolUse', second, env));
      expect(session().state).toBe('working');
    });

    it.each([false, true])(
      'stays idle after a refusal when a call that outlived the turn is answered (outside: %s)',
      (outside) => {
        const { store, adapter } = setup();
        const file = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
        const stop = 'The tool use was rejected. STOP what you are doing and wait for the user.';
        store.insertSession(
          sessionRecord({
            id: 'hosted',
            state: 'working',
            outside,
            agentSessionId: 'claude-1',
            transcriptPath: file,
          }),
        );
        const calls = [call('first', 'ls'), call('second', 'make')];
        for (const item of calls) {
          adapter.handle(hook('PreToolUse', item, env));
          adapter.handle(hook('PermissionRequest', ask(item), env));
        }
        const state = () => store.getSession('hosted')!.state;
        writeFileSync(file, JSON.stringify(refused('first', stop)) + '\n');
        adapter.checkAnsweredPermissions();
        expect(state()).toBe('needs_you');
        writeFileSync(file, JSON.stringify(started('second')) + '\n');
        adapter.checkAnsweredPermissions();
        expect(state()).toBe('idle');
        adapter.handle(hook('PostToolUse', calls[1]!, env));
        expect(state()).toBe('idle');
        adapter.handle(hook('UserPromptSubmit', { prompt: 'Go on' }, env));
        expect(state()).toBe('working');
        adapter.handle(hook('PostToolUse', call('third', 'ls'), env));
        expect(state()).toBe('working');
      },
    );

    it('stays idle when one scan sees a refusal and a call that the owner allowed with the button', () => {
      const { store, adapter, session, write } = waiting();
      const second = call('second', 'make');
      adapter.handle(hook('PreToolUse', second, env));
      adapter.handle(hook('PermissionRequest', ask(second), env));
      store.updateSession('hosted', adapter.recordPermissionAnswer(session(), true));
      expect(session().state).toBe('needs_you');
      write(
        started('second'),
        refused(
          'first',
          'The tool use was rejected. STOP what you are doing and wait for the user.',
        ),
      );
      adapter.checkAnsweredPermissions();
      expect(session().state).toBe('idle');
    });

    it('does not bring the request back after a restart when the clock stepped back', () => {
      const { store, adapter } = setup();
      const file = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
      writeFileSync(file, JSON.stringify(started('first')) + '\n');
      store.insertSession(sessionRecord({ id: 'hosted', state: 'working', transcriptPath: file }));
      const first = call('first', 'sleep 60');
      const later = { ...env, at: Date.now() + 60_000 };
      const replay = (to: ClaudeAdapter, recovering: boolean) => {
        to.handle(hook('PreToolUse', first, later), recovering, recovering);
        to.handle(
          hook('PermissionRequest', first, { ...later, id: 'ask' }),
          recovering,
          recovering,
        );
      };
      replay(adapter, false);
      adapter.checkAnsweredPermissions();
      expect(store.getSession('hosted')!.state).toBe('working');
      adapter.handle(hook('PostToolUse', call('other', 'ls'), { ...env, at: later.at + 1 }));
      replay(setup(store).adapter, true);
      expect(store.getSession('hosted')!.state).toBe('working');
    });

    it('does not bring the request back when its hooks replay after a restart', () => {
      const { adapter, first, session, store } = waiting([started('first')]);
      adapter.checkAnsweredPermissions();
      const replayed = setup(store).adapter;
      replayed.handle(hook('PreToolUse', first, env), true, true);
      replayed.handle(hook('PermissionRequest', ask(first), env), true, true);
      expect(session().state).toBe('working');
    });

    it('ends for a session outside sessionhub, also after a restart', () => {
      const { store, adapter } = setup();
      const file = join(mkdtempSync(join(tmpdir(), 'transcript-')), 'session.jsonl');
      writeFileSync(file, '');
      const first = { ...call('first', 'sleep 60'), cwd: process.cwd(), transcript_path: file };
      const { id } = adapter.handle(hook('PreToolUse', first))!;
      adapter.handle(hook('PermissionRequest', { ...first, tool_use_id: undefined }));
      expect(store.getSession(id)!.state).toBe('needs_you');
      writeFileSync(file, JSON.stringify(started('first')) + '\n');
      const restarted = setup(store).adapter;
      restarted.restoreOutsidePrompts();
      restarted.checkAnsweredPermissions();
      expect(store.getSession(id)!.state).toBe('working');
      expect(store.value(`outsideTools:${id}`)).toBeNull();
    });
  });

  it('forgets the tool of a permission prompt once the prompt is answered', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PermissionRequest', { tool_name: 'Bash', tool_use_id: 't1' }, env));
    store.updateSession('hosted', { state: 'working', attention: null });
    adapter.handle(hook('PermissionRequest', { tool_use_id: 't2' }, env));
    adapter.handle(hook('PostToolUse', { tool_use_id: 't2' }, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'working', attentionKind: null });
  });

  it('marks a permission prompt as such and clears the mark with the attention', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PermissionRequest', { tool_name: 'Bash', tool_use_id: 't1' }, env));
    expect(store.getSession('hosted')).toMatchObject({ attentionKind: 'permission' });
    // Another call ends while the prompt still waits.
    adapter.handle(hook('PostToolUse', { tool_use_id: 't0' }, env));
    expect(store.getSession('hosted')).toMatchObject({ attentionKind: 'permission' });
    adapter.handle(hook('PostToolUse', { tool_use_id: 't1' }, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'working',
      attention: null,
      attentionKind: null,
    });
    adapter.handle(hook('Notification', { notification_type: 'permission_prompt' }, env));
    expect(store.getSession('hosted')).toMatchObject({ attentionKind: 'permission' });
  });

  it('shows a question of the agent as waiting for the owner, without Allow and Deny', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const input = { questions: [{ question: 'Which branch do the fixes go on?' }] };
    adapter.handle(hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: input }, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Asks: Which branch do the fixes go on?',
    });
    expect(store.getSession('hosted')!.attentionKind ?? null).toBeNull();
    adapter.handle(hook('PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 't1' }, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'working', attention: null });
  });

  it('shows a permission prompt for a question as the question', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const input = { questions: [{ question: 'Remove the old worktrees?' }] };
    adapter.handle(
      hook('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: input }, env),
    );
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Asks: Remove the old worktrees?',
    });
    expect(store.getSession('hosted')!.attentionKind ?? null).toBeNull();
  });

  it('keeps a separate owner dialog open when an earlier permission finishes', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PermissionRequest', { tool_use_id: 'edit' }, env));
    adapter.handle(
      hook(
        'Notification',
        { notification_type: 'elicitation_dialog', message: 'Choose setup' },
        env,
      ),
    );
    adapter.handle(hook('PostToolUse', { tool_use_id: 'edit' }, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Choose setup',
    });
  });

  it('shows any other notification of the agent as waiting for the owner', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(
      hook(
        'Notification',
        { notification_type: 'elicitation_dialog', message: 'Choose a setup for auto mode' },
        env,
      ),
    );
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Choose a setup for auto mode',
    });
    expect(store.getSession('hosted')!.attentionKind ?? null).toBeNull();
  });

  it('ignores a notification that a login worked', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(
      hook('Notification', { notification_type: 'auth_success', message: 'Signed in' }, env),
    );
    expect(store.getSession('hosted')).toMatchObject({ state: 'working', attention: null });
  });

  it('applies hooks of a hosted session to that session, found by its environment', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', state: 'starting' }));
    adapter.handle(hook('SessionStart', {}, { sessionEnv: 'hosted' }));
    expect(store.listSessions()).toHaveLength(1);
    expect(store.getSession('hosted')).toMatchObject({
      agentSessionId: 'claude-1',
      state: 'idle',
      outside: false,
    });
  });

  it.each([
    [50, 'needs_you'],
    [200, 'working'],
  ] as const)(
    'checks a replayed approval result at %i after an unrelated live result reveals clock rollback',
    (at, state) => {
      const { store, adapter } = setup();
      store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
      const env = { sessionEnv: 'hosted' };
      const tool = { tool_use_id: 'pending', tool_name: 'Bash' };
      adapter.handle(hook('PermissionRequest', tool, { ...env, at: 500 }));
      adapter.handle(hook('PostToolUse', { tool_use_id: 'other' }, { ...env, at: 100 }));
      expect(store.getSession('hosted')!.state).toBe('needs_you');
      setup(store).adapter.handle(hook('PostToolUse', tool, { ...env, at }), true, true);
      expect(store.getSession('hosted')!.state).toBe(state);
    },
  );

  it.each(['live', 'replayed'])(
    'keeps a replayed Stop closed when a %s result clears the final approval',
    (source) => {
      const { store, adapter } = setup();
      store.insertSession(sessionRecord({ id: 'hosted', state: 'idle' }));
      const env = { sessionEnv: 'hosted' };
      const tool = { tool_use_id: 'edit', tool_name: 'Edit' };
      adapter.handle(hook('UserPromptSubmit', {}, { ...env, at: 100 }));
      adapter.handle(hook('PermissionRequest', tool, { ...env, at: 300 }));
      const restarted = setup(store).adapter;
      restarted.handle(hook('Stop', {}, { ...env, at: 200 }), true, true);
      expect(store.getSession('hosted')!.state).toBe('needs_you');
      const replay = source === 'replayed';
      restarted.handle(hook('PostToolUse', tool, { ...env, at: 400 }), replay, replay);
      expect(store.getSession('hosted')).toMatchObject({ state: 'idle', attention: null });
    },
  );

  it.each(['Stop', 'Interrupt'])(
    'remembers a delayed %s across a pending permission and rollback',
    (event) => {
      const { store, adapter } = setup();
      store.insertSession(sessionRecord({ id: 'hosted', state: 'idle' }));
      const env = { sessionEnv: 'hosted' };
      const tool = { tool_use_id: 'edit', tool_name: 'Edit' };
      const ending = hook(event, {}, { ...env, at: 200 });
      adapter.handle(hook('UserPromptSubmit', {}, { ...env, at: 100 }));
      adapter.handle(hook('PermissionRequest', tool, { ...env, at: 300 }));
      const restarted = setup(store).adapter;
      restarted.handle(ending, true, true);
      restarted.handle(hook('PostToolUse', tool, { ...env, at: 400 }), true, true);
      expect(store.getSession('hosted')!.state).toBe('idle');
      restarted.handle(hook('SessionStart', {}, { ...env, at: 500 }));
      restarted.handle(hook('UserPromptSubmit', {}, { ...env, at: 150 }));
      setup(store).adapter.handle(ending, true, true);
      expect(store.getSession('hosted')!.state).toBe('working');
    },
  );

  it('keeps an unnamed permission resolved after an unnamed tool start and restart', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const env = { sessionEnv: 'hosted' };
    const request = hook('PermissionRequest', {}, { ...env, at: 100 });
    adapter.handle(request);
    expect(store.getSession('hosted')!.state).toBe('needs_you');
    adapter.handle(hook('PreToolUse', {}, { ...env, at: 150 }));
    expect(store.getSession('hosted')!.state).toBe('working');
    adapter.handle(hook('PostToolUse', {}, { ...env, at: 200 }));
    setup(store).adapter.handle(request, true, true);
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it('ignores a completed permission after two stops, clock rollback and restart', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const env = { sessionEnv: 'hosted' };
    const tool = { tool_use_id: 'edit' };
    const request = hook('PermissionRequest', tool, { ...env, at: 400 });
    adapter.handle(request);
    adapter.handle(hook('PostToolUse', tool, { ...env, at: 500 }));
    adapter.handle(hook('Stop', {}, { ...env, at: 600 }));
    adapter.handle(hook('UserPromptSubmit', {}, { ...env, at: 700 }));
    adapter.handle(hook('Stop', {}, { ...env, at: 800 }));
    expect(store.getSession('hosted')!.state).toBe('idle');
    adapter.handle(hook('UserPromptSubmit', {}, { ...env, at: 100 }));
    const restarted = setup(store).adapter;
    restarted.handle(request, true, true);
    expect(store.getSession('hosted')!.state).toBe('working');
    restarted.handle(hook('PermissionRequest', tool, { ...env, at: 450 }), true, true);
    expect(store.getSession('hosted')!.state).toBe('needs_you');
  });

  it.each(['edit', undefined])(
    'remembers resolved permission %s after hook eviction and clock rollback',
    (tool_use_id) => {
      const { store, adapter } = setup();
      store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
      const env = { sessionEnv: 'hosted' };
      const tool = { tool_use_id, tool_name: 'Edit' };
      const request = hook('PermissionRequest', tool, { ...env, at: 400 });
      adapter.handle(request);
      adapter.handle(hook('PostToolUse', tool, { ...env, at: 500 }));
      for (let at = 600; at < 900; at++)
        adapter.handle(hook('PostToolUse', { tool_use_id: String(at) }, { ...env, at }));
      adapter.handle(hook('UserPromptSubmit', {}, { ...env, at: 100 }));
      const restarted = setup(store).adapter;
      restarted.handle(request, true, true);
      expect(store.getSession('hosted')!.state).toBe('working');
      restarted.handle(hook('PermissionRequest', tool, { ...env, at: 450 }), true, true);
      expect(store.getSession('hosted')!.state).toBe('needs_you');
    },
  );

  it('ignores a resolved permission replayed after hundreds of other tool results', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const env = { sessionEnv: 'hosted' };
    const tool = { tool_use_id: 'approved', tool_name: 'Bash' };
    const request = hook('PermissionRequest', tool, { ...env, at: 10 });
    adapter.handle(request);
    adapter.handle(hook('PostToolUse', tool, { ...env, at: 20 }));
    for (let at = 30; at < 330; at++)
      adapter.handle(hook('PostToolUse', { tool_use_id: String(at) }, { ...env, at }));
    const restarted = setup(store).adapter;
    restarted.handle(request, true, true);
    expect(store.getSession('hosted')!.state).toBe('working');
    restarted.handle(
      hook('PermissionRequest', { tool_use_id: 'unseen' }, { ...env, at: 15 }),
      true,
      true,
    );
    expect(store.getSession('hosted')!.state).toBe('needs_you');
  });

  it('bounds saved tool history while retaining pending approvals and recent results', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const env = { sessionEnv: 'hosted', at: 1000 };
    adapter.handle(hook('UserPromptSubmit', {}, env));
    const batch = (start: number) => {
      for (let at = start; at < start + 300; at++)
        adapter.handle(hook('PostToolUse', { tool_use_id: String(at) }, { ...env, at }));
      return store.value('turnAt:hosted')!.length;
    };
    const size = batch(1100);
    expect(batch(1400)).toBeLessThanOrEqual(size);
    adapter.handle(hook('PermissionRequest', { tool_use_id: 'pending' }, { ...env, at: 1700 }));
    batch(1800);
    const restarted = setup(store).adapter;
    restarted.handle(
      hook('PermissionRequest', { tool_use_id: '2099' }, { ...env, at: 2098 }),
      true,
      true,
    );
    expect(store.getSession('hosted')!.state).toBe('needs_you');
    restarted.handle(
      hook('PostToolUse', { tool_use_id: 'pending' }, { ...env, at: 2100 }),
      true,
      true,
    );
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it('moves through working, needs you and idle as the turn goes on', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const env = { sessionEnv: 'hosted' };
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Fix the restore' }, env));
    expect(store.getSession('hosted')!.state).toBe('working');

    adapter.handle(
      hook(
        'PermissionRequest',
        { tool_name: 'Bash', tool_input: { command: 'kubectl apply -f x.yaml' } },
        env,
      ),
    );
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Wants to run Bash: kubectl apply -f x.yaml',
    });

    adapter.handle(hook('PreToolUse', {}, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'working', attention: null });

    adapter.handle(hook('Stop', {}, env));
    expect(store.getSession('hosted')!.state).toBe('idle');
  });

  it.each([false, true])(
    'keeps the artifact request after an owner message (spooled=%s)',
    (spooled) => {
      const { store, adapter } = setup();
      store.insertSession(sessionRecord({ id: 'hosted' }));
      store.setArtifactRequest('hosted', [1], 'Check this.');
      const asked = store.artifactRequest('hosted')!;
      adapter.handle(
        {
          ...hook('UserPromptSubmit', { prompt: 'Looks good' }, { sessionEnv: 'hosted' }),
          at: asked.at + 1,
        },
        spooled,
      );
      expect(store.artifactRequest('hosted')).toEqual(asked);
    },
  );

  it.each([-100, 100])(
    'records a delayed owner prompt once at offset %i from an artifact request',
    (offset) => {
      const { store, adapter } = setup();
      const env = { sessionEnv: 'hosted' };
      store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
      store.setArtifactRequest('hosted', [1], null);
      const asked = store.artifactRequest('hosted')!;
      adapter.handle(hook('Stop', {}, { ...env, at: asked.at + 200 }));
      const prompt = hook(
        'UserPromptSubmit',
        { prompt: 'Looks good' },
        { ...env, at: asked.at + offset },
      );
      adapter.handle(prompt, true, true);
      adapter.handle(prompt, true, true);
      expect(store.getSession('hosted')!.state).toBe('idle');
      expect(store.artifactRequest('hosted')).toEqual(asked);
      expect(store.activityShown('hosted', [], 0)).toMatchObject([
        { text: 'Looks good', at: prompt.at },
      ]);
    },
  );

  it('records the prompts of the owner as messages, and no other prompt', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    for (const prompt of [
      'Fix the restore',
      '[sessionhub comment 3 · a.go line 1] why?',
      '[sessionhub checks on #4] All checks passed.',
      '[sessionhub message from session a1 "Fix API"] Done.',
      '<task-notification>\n<task-id>b1</task-id>',
      'Auto-fix: 1 new entry of review feedback on app #4.',
    ])
      adapter.handle(hook('UserPromptSubmit', { prompt }, { sessionEnv: 'hosted' }));
    expect(store.activityOf(['hosted'])).toMatchObject([
      { kind: 'message', text: 'Fix the restore' },
    ]);
  });

  it.each([
    [undefined, undefined, 15],
    [undefined, 'answer', 15],
    ['question', undefined, 15],
    ['question', undefined, 25],
  ] as const)(
    'matches a replayed question request %s with answer %s at %i',
    (request, answer, at) => {
      const { store, adapter } = setup();
      const env = { sessionEnv: 'hosted' };
      const question = { tool_name: 'AskUserQuestion' };
      store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
      adapter.handle(hook('PreToolUse', { ...question, tool_use_id: request }, { ...env, at: 10 }));
      adapter.handle(hook('PermissionRequest', { tool_use_id: 'p' }, { ...env, at: 20 }));
      adapter.handle(
        hook('PostToolUse', { ...question, tool_use_id: answer }, { ...env, at }),
        true,
        true,
      );
      expect(store.getSession('hosted')!.attentionKind).toBe('permission');
      adapter.handle(hook('PostToolUse', { tool_use_id: 'p' }, { ...env, at: 30 }), true, true);
      expect(store.getSession('hosted')!.state).toBe('working');
    },
  );

  it.each([1500, 2500])(
    'orders a startup prompt at %i against Done without undoing a later Stop',
    (at) => {
      const { store, adapter } = setup();
      const env = { sessionEnv: 'hosted' };
      const done = { delivered: [], leftOut: [], summary: 'Complete', at: 2000, clearedAt: null };
      store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', done }));
      adapter.handle(hook('Stop', {}, { ...env, at: 3000 }));
      adapter.handle(hook('UserPromptSubmit', {}, { ...env, at }), true, true);
      expect(store.getSession('hosted')).toMatchObject({
        state: 'idle',
        done: at > done.at ? null : done,
      });
    },
  );

  it.each(['AskUserQuestion', 'request_user_input'])(
    'keeps distinct anonymous %s requests until both answers arrive',
    (tool_name) => {
      const { store, adapter } = setup();
      const env = {
        sessionEnv: 'hosted',
        agent: tool_name === 'AskUserQuestion' ? 'claude' : 'codex',
      };
      store.insertSession(
        sessionRecord({
          id: 'hosted',
          state: 'working',
          agent: env.agent,
          agentSessionId: 'claude-1',
        }),
      );
      const ask = (question: string) => ({ tool_name, tool_input: { questions: [{ question }] } });
      const first = ask('First?');
      const second = ask('Second?');
      adapter.handle(hook('PreToolUse', first, { ...env, at: 10 }), true, true);
      adapter.handle(hook('PreToolUse', second, { ...env, at: 20 }), true, true);
      adapter.handle(hook('PostToolUse', second, { ...env, at: 30 }), true, true);
      adapter.handle(hook('PostToolUse', second, { ...env, at: 31 }), true, true);
      expect(store.getSession('hosted')).toMatchObject({
        state: 'needs_you',
        attention: 'Asks: First?',
      });
      adapter.handle(hook('PostToolUse', first, { ...env, at: 40 }), true, true);
      expect(store.getSession('hosted')!.state).toBe('working');
    },
  );

  it('matches an ID-less result against the saved question text even when the request had an ID', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const ask = (question: string) => ({
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question }] },
    });
    adapter.handle(hook('PreToolUse', { ...ask('First?'), tool_use_id: 'q' }, env));
    const restarted = setup(store).adapter;
    restarted.handle(hook('PostToolUse', ask('Other?'), { ...env, at: 1100 }), true, true);
    expect(store.getSession('hosted')!.state).toBe('needs_you');
    restarted.handle(hook('PostToolUse', ask('First?'), { ...env, at: 1200 }), true, true);
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it.each(['request', 'result'])('matches a single question when the %s lacks text', (missing) => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const env = { sessionEnv: 'hosted' };
    const question = { tool_name: 'AskUserQuestion' };
    const input = { questions: [{ question: 'Deploy?' }] };
    const request = {
      ...question,
      tool_use_id: 'q',
      tool_input: missing === 'request' ? undefined : input,
    };
    const result = { ...question, tool_input: missing === 'result' ? undefined : input };
    adapter.handle(hook('PreToolUse', request, env));
    setup(store).adapter.handle(hook('PostToolUse', result, { ...env, at: 1100 }), true, true);
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it.each(['PreToolUse', 'PermissionRequest'])(
    'joins question hooks when only %s has a call ID',
    (identified) => {
      const { store, adapter } = setup();
      const env = { sessionEnv: 'hosted' };
      store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
      const question = {
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Deploy?' }] },
      };
      for (const event of ['PreToolUse', 'PermissionRequest'])
        adapter.handle(
          hook(event, { ...question, tool_use_id: identified === event ? 'q' : undefined }, env),
        );
      setup(store).adapter.handle(
        hook('PostToolUse', { ...question, tool_use_id: 'q' }, { ...env, at: 1100 }),
        true,
        true,
      );
      expect(store.getSession('hosted')!.state).toBe('working');
    },
  );

  it('keeps distinct call IDs separate even when the question text matches', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    const question = {
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'Deploy?' }] },
    };
    adapter.handle(hook('PreToolUse', { ...question, tool_use_id: 'a' }, env));
    adapter.handle(hook('PermissionRequest', { ...question, tool_use_id: 'b' }, env));
    setup(store).adapter.handle(
      hook('PostToolUse', { ...question, tool_use_id: 'b' }, { ...env, at: 1100 }),
      true,
      true,
    );
    expect(store.getSession('hosted')!.state).toBe('needs_you');
  });

  it('treats a question and its permission hook as one anonymous call', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    const question = { tool_name: 'AskUserQuestion' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PreToolUse', question, { ...env, at: 10 }), true, true);
    adapter.handle(hook('PermissionRequest', question, { ...env, at: 20 }), true, true);
    adapter.handle(hook('PostToolUse', question, { ...env, at: 30 }), true, true);
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it('keeps indistinguishable question calls pending after a single replayed answer', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    const question = { tool_name: 'AskUserQuestion' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PreToolUse', question, { ...env, at: 10 }), true, true);
    adapter.handle(hook('PreToolUse', question, { ...env, at: 20 }), true, true);
    adapter.handle(hook('PostToolUse', question, { ...env, at: 30 }), true, true);
    expect(store.getSession('hosted')!.state).toBe('needs_you');
  });

  it('does not guess which of two pending questions an anonymous result answered', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    const question = { tool_name: 'AskUserQuestion' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    for (const id of ['one', 'two'])
      adapter.handle(hook('PreToolUse', { ...question, tool_use_id: id }, env));
    adapter.handle(hook('PostToolUse', question, { ...env, at: 1100 }), true, true);
    adapter.handle(
      hook('PostToolUse', { ...question, tool_use_id: 'two' }, { ...env, at: 1200 }),
      true,
      true,
    );
    expect(store.getSession('hosted')!.state).toBe('needs_you');
  });

  it('links a delayed PR while resolving only its own pending tool', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('PermissionRequest', { tool_use_id: 'pr' }, { ...env, at: 10 }));
    adapter.handle(hook('PermissionRequest', { tool_use_id: 'other' }, { ...env, at: 30 }));
    adapter.handle(
      hook(
        'PostToolUse',
        {
          tool_name: 'Bash',
          tool_use_id: 'pr',
          tool_input: { command: 'gh pr create --fill' },
          tool_response: { stdout: 'https://github.com/acme/app/pull/7' },
        },
        { ...env, at: 20 },
      ),
      true,
      true,
    );
    expect(store.artifactsOf(['hosted'])).toMatchObject([{ kind: 'pr', title: 'app #7' }]);
    expect(store.getSession('hosted')!.state).toBe('needs_you');
    adapter.handle(hook('PostToolUse', { tool_use_id: 'other' }, { ...env, at: 40 }), true, true);
    expect(store.getSession('hosted')!.state).toBe('working');
  });

  it('keeps an ended session’s newer completion report when startup discovers an old PR', () => {
    const { store, adapter, agent } = setup();
    agent.running = false;
    const done = { delivered: [], leftOut: [], summary: 'Complete', at: 30, clearedAt: null };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'ended', endedAt: 40, done }));
    adapter.handle(
      hook(
        'PostToolUse',
        {
          tool_name: 'Bash',
          tool_input: { command: 'gh pr create --fill' },
          tool_response: { stdout: 'https://github.com/acme/app/pull/7' },
        },
        { sessionEnv: 'hosted', at: 20 },
      ),
      true,
      true,
    );
    expect(store.artifactsOf(['hosted'])).toMatchObject([{ kind: 'pr', title: 'app #7' }]);
    expect(store.getSession('hosted')).toMatchObject({ state: 'ended', done });
  });

  it('keeps delayed PR links and documents without reopening a completed turn', () => {
    const { store, adapter } = setup();
    const env = { sessionEnv: 'hosted' };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'working' }));
    adapter.handle(hook('Stop', {}, { ...env, at: 30 }));
    const done = { delivered: [], leftOut: [], summary: 'Complete', at: 31, clearedAt: null };
    store.updateSession('hosted', { done });
    const file = join(mkdtempSync(join(tmpdir(), 'notes-')), 'plan.md');
    writeFileSync(file, '# Plan');
    const pr = hook(
      'PostToolUse',
      {
        tool_name: 'Bash',
        tool_input: { command: 'gh pr create --fill' },
        tool_response: { stdout: 'https://github.com/acme/app/pull/7' },
      },
      { ...env, at: 10 },
    );
    adapter.handle(pr, true, true);
    adapter.handle(pr, true, true);
    adapter.handle(
      hook(
        'PostToolUse',
        { tool_name: 'Write', tool_input: { file_path: file } },
        { ...env, at: 20 },
      ),
      true,
      true,
    );
    expect(
      store
        .artifactsOf(['hosted'])
        .map((a) => a.title)
        .sort(),
    ).toEqual(['app #7', 'plan.md']);
    expect(store.getSession('hosted')).toMatchObject({ state: 'idle', done });
  });

  it('links the new pull request once and ignores Claude links in tool input and output', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const event = {
      tool_name: 'Bash',
      tool_input: { command: 'gh pr create --fill --body https://claude.ai/artifact/input' },
      tool_response: {
        stdout:
          'Created https://github.com/acme/app/pull/7 for https://github.com/acme/app/issues/3, see https://claude.ai/artifact/AbC-1',
      },
    };
    adapter.handle(hook('PostToolUse', event, { sessionEnv: 'hosted' }));
    adapter.handle(hook('PostToolUse', event, { sessionEnv: 'hosted' }));
    expect(store.artifactsOf(['hosted'])).toMatchObject([
      { kind: 'pr', title: 'app #7', url: 'https://github.com/acme/app/pull/7' },
    ]);
  });

  describe('issue tracking', () => {
    const issue = (number: number) => `https://github.com/acme/app/issues/${number}`;

    function session() {
      const { store, adapter } = setup();
      store.insertSession(sessionRecord({ id: 'hosted' }));
      const call = (tool_name: string, tool_input: unknown, tool_response: unknown) =>
        adapter.handle(
          hook('PostToolUse', { tool_name, tool_input, tool_response }, { sessionEnv: 'hosted' }),
        );
      return {
        call,
        bash: (command: string, stdout: string) => call('Bash', { command }, { stdout }),
        tracked: () => store.trackedItems().map((entry) => entry.url),
      };
    }

    it('ignores issue links in searches, command arguments, logs and read-only API responses', () => {
      const { call, bash, tracked } = session();
      call('mcp__github__search_issues', {}, { issues: [{ url: issue(1) }, { url: issue(2) }] });
      bash(`gh issue view ${issue(3)}`, 'Title');
      bash('cat test.log', `GitHub update of ${issue(4)} failed`);
      bash(
        'gh api -X GET repos/acme/app/issues -f state=open',
        JSON.stringify([{ html_url: issue(5) }]),
      );
      expect(tracked()).toEqual([]);
    });

    it('refreshes the parent Git view when a child creates an issue', () => {
      const { store, adapter, notifier } = setup();
      store.insertSession(sessionRecord({ id: 'parent' }));
      store.insertSession(sessionRecord({ id: 'child', parentId: 'parent' }));
      const changed = vi.spyOn(notifier, 'changed');
      const event = {
        tool_name: 'Bash',
        tool_input: { command: 'gh issue create --title Fix' },
        tool_response: { stdout: issue(3) },
      };
      adapter.handle(hook('PostToolUse', event, { sessionEnv: 'child' }));
      expect(changed).toHaveBeenCalledWith('git', 'parent');
      expect(store.artifactsOf(['parent'])).toEqual([]);
    });

    it('tracks only the new issue from gh issue create', () => {
      const { bash, tracked } = session();
      bash(`gh issue create --body "See ${issue(1)}"`, `Warning about ${issue(2)}\n${issue(3)}\n`);
      expect(tracked()).toEqual([issue(3)]);
    });

    it('recognizes a successful Codex shell creation and ignores failed commands', () => {
      const { call, tracked } = session();
      const command = { cmd: 'gh issue create --title Fix' };
      call('exec_command', command, { exit_code: 0, output: issue(1) });
      call('exec_command', command, { exit_code: 1, output: issue(2) });
      expect(tracked()).toEqual([issue(1)]);
    });

    it('tracks the issue returned by a POST to the issues endpoint, ignoring links in its body', () => {
      const { bash, tracked } = session();
      bash(
        'gh api repos/acme/app/issues -f title=Fix',
        JSON.stringify({
          html_url: issue(6),
          body: issue(7),
        }),
      );
      bash('gh api -X POST /repos/acme/app/issues --input issue.json --jq .html_url', issue(8));
      bash('gh api -X POST repos/acme/app/issues/8/comments -f body=Hi', issue(9));
      expect(tracked()).toEqual([issue(6), issue(8)]);
    });

    it('tracks only the returned issue from GitHub creation tools', () => {
      const { call, tracked } = session();
      call('mcp__github__create_issue', { body: issue(1) }, [
        { type: 'text', text: JSON.stringify({ html_url: issue(2), body: issue(1) }) },
      ]);
      call(
        'mcp__codex_apps__github_create_issue',
        {},
        { structuredContent: { url: issue(3), body: issue(1) } },
      );
      call('mcp__github__issue_write', { method: 'create' }, { url: issue(4) });
      call('mcp__github__issue_write', { method: 'update' }, { url: issue(5) });
      expect(tracked()).toEqual([issue(2), issue(3), issue(4)]);
    });

    it('ignores errors and ambiguous output from issue creation', () => {
      const { call, bash, tracked } = session();
      bash('gh issue create --title Fix', `Already exists at ${issue(1)}`);
      bash('gh issue list && gh issue create --title Fix', `${issue(2)}\n${issue(3)}`);
      call('mcp__github__create_issue', {}, { isError: true, content: [{ text: issue(4) }] });
      expect(tracked()).toEqual([]);
    });

    it('does not attribute a previous issue query to a creation with no result', () => {
      const { bash, tracked } = session();
      bash('gh issue view 1 --json url --jq .url; gh issue create --title Fix', issue(1));
      bash('cd app && gh issue create --title Fix', issue(2));
      expect(tracked()).toEqual([issue(2)]);
    });

    it('keeps both items when the same command opens an issue and a pull request', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash('gh issue create -t bug -b x && gh pr create --fill', `${issue(1)}\n${pr}\n`);
      expect(tracked().sort()).toEqual([issue(1), pr]);
    });

    it('ignores a URL printed by a fallback query after a failed creation', () => {
      const { bash, tracked } = session();
      bash('gh issue create -t bug -b x || gh issue view 1 --json url -q .url', issue(1));
      expect(tracked()).toEqual([]);
    });

    it('recognizes creation after shell setup and writing a body file', () => {
      const { bash, tracked } = session();
      bash('set -e; gh issue create -t Fix -b "one; two"', issue(1));
      bash("cat > body.md <<'END'\nFix the app\nEND\ngh issue create -t Fix -F body.md", issue(2));
      expect(tracked()).toEqual([issue(1), issue(2)]);
    });

    it('does not mistake an issue body selected by a filter for the creation URL', () => {
      const { bash, tracked } = session();
      const post = `gh api repos/acme/app/issues -f title=Fix -f body=${issue(1)}`;
      bash(`${post} --jq .body`, issue(1));
      bash(`${post} | jq -r .body`, issue(1));
      bash(`${post} | jq -r .html_url`, issue(2));
      expect(tracked()).toEqual([issue(2)]);
    });

    it('recognizes continued commands and repository options', () => {
      const { bash, tracked } = session();
      bash('gh issue create \\\n  --title Fix \\\n  --body text', issue(1));
      bash('gh -R acme/app issue create -t Fix -b text', issue(2));
      bash(
        'gh api repos/{owner}/{repo}/issues -f title=Fix',
        JSON.stringify({ html_url: issue(3) }),
      );
      expect(tracked()).toEqual([issue(1), issue(2), issue(3)]);
    });

    it('keeps API endpoints and methods separate from field values', () => {
      const { bash, tracked } = session();
      bash(
        "gh api repos/acme/app/issues/77/comments -f body='Try GET /repos/acme/app/issues'",
        JSON.stringify({ html_url: issue(77) + '#issuecomment-1' }),
      );
      bash(
        "gh api repos/acme/app/issues -f title='Try -X GET here'",
        JSON.stringify({ html_url: issue(2) }),
      );
      expect(tracked()).toEqual([issue(2)]);
    });

    it('tracks both issue URLs when a shell call creates two issues', () => {
      const { bash, tracked } = session();
      bash('gh issue create -t A -b x && gh issue create -t B -b y', `${issue(1)}\n${issue(2)}`);
      expect(tracked()).toEqual([issue(1), issue(2)]);
    });

    it('recognizes a creation after assigning the issue body to a variable', () => {
      const { bash, tracked } = session();
      bash(`body='Login is disabled'\ngh issue create -t Login -b "$body"`, issue(1));
      expect(tracked()).toEqual([issue(1)]);
    });

    it('accepts API templates for the new URL and skips templates for the body', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash("gh api repos/acme/app/pulls --input pr.json --template '{{.html_url}}'", pr);
      bash("gh api repos/acme/app/issues -f title=Fix -t '{{ .html_url }}'", issue(2));
      bash("gh api repos/acme/app/issues -f title=Fix -t '{{.body}}'", issue(3));
      expect(tracked().sort()).toEqual([issue(2), pr]);
    });

    it('keeps a created pull request when its description contains a quoted fallback operator', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash("git push origin HEAD && gh pr create --title Fix --body 'Handle a || b'", pr);
      expect(tracked()).toEqual([pr]);
    });

    it('reads the new issue from an API response with headers', () => {
      const { bash, tracked } = session();
      const cmd = 'gh api --include repos/acme/app/issues -f title=Fix';
      const json = JSON.stringify({ html_url: issue(1), body: issue(2) });
      bash(cmd, `HTTP/2.0 201 Created\r\nLocation: ${issue(3)}\r\n\r\n${json}`);
      expect(tracked()).toEqual([issue(1)]);
    });

    it('ignores a pull request printed by a fallback after creation fails', () => {
      const { call, tracked } = session();
      const cmd = 'gh -R acme/app pr create --fill || gh -R acme/app pr view --json url -q .url';
      call(
        'exec_command',
        { cmd },
        { exit_code: 0, output: 'https://github.com/acme/app/pull/42' },
      );
      expect(tracked()).toEqual([]);
    });

    it('recognizes full GitHub API creation URLs and rejects other hosts', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash(
        'gh api https://api.github.com/repos/acme/app/pulls --input body.json',
        JSON.stringify({ html_url: pr }),
      );
      bash('gh api https://api.github.com/repos/acme/app/issues -f title=Fix', issue(1));
      bash('gh api https://example.com/repos/acme/app/issues -f title=Fix', issue(2));
      expect(tracked().sort()).toEqual([issue(1), pr]);
    });

    it('keeps a new pull request after an unrelated setup fallback', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash('git fetch origin || true; gh pr create --fill', pr);
      expect(tracked()).toEqual([pr]);
    });

    it('accepts a jq projection only when its input comes from creation', () => {
      const { bash, tracked } = session();
      const post = 'gh api repos/acme/app/issues -f title=Fix';
      bash(`${post} >new.json; jq -r .html_url <old.json`, issue(1));
      bash(`${post} || jq -r .html_url <old.json`, issue(2));
      bash(`${post} | jq -r .html_url <old.json`, issue(3));
      bash(`${post}; jq -r .html_url`, issue(4));
      bash(`${post} | jq -r .html_url`, issue(5));
      bash(`${post}; cd app; jq -r .html_url 0<old.json`, issue(6));
      bash(`${post} | jq -r .html_url 0<old.json`, issue(7));
      bash(`${post} 2>log | jq -r .html_url`, issue(8));
      expect(tracked()).toEqual([issue(5), issue(8)]);
    });

    it('keeps the PR created before a later command fails but skips a failed creation', () => {
      const { call, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      call(
        'exec_command',
        { cmd: 'gh pr create --fill && gh pr checks' },
        { exit_code: 1, output: pr },
      );
      call('exec_command', { cmd: 'gh pr create --fill' }, { exit_code: 1, output: pr + '1' });
      call(
        'exec_command',
        { cmd: 'gh pr create --fill && gh pr checks' },
        { exit_code: 1, output: 'Already exists: ' + pr + '2' },
      );
      call(
        'exec_command',
        { cmd: 'cd app && gh pr create --fill && gh pr checks' },
        { exit_code: 1, output: pr + '3' },
      );
      expect(tracked()).toEqual([pr, pr + '3']);
    });

    it('recognizes issue creation with a hyphenated heredoc delimiter', () => {
      const { bash, tracked } = session();
      bash(
        `gh issue create -t Fix -F - <<'ISSUE-BODY'
See ${issue(1)}
gh issue view 1
ISSUE-BODY`,
        issue(2),
      );
      expect(tracked()).toEqual([issue(2)]);
    });

    it('tracks both URLs when API issue creation and PR creation share stdout', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      const command =
        'gh api repos/acme/app/issues -f title=Fix --jq .html_url && gh pr create --fill';
      bash(command, `${issue(1)}\n${pr}\n`);
      expect(tracked().sort()).toEqual([issue(1), pr]);
    });

    it('skips ambiguous issue URLs in combined creation output', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash(
        'gh api repos/acme/app/issues -f title=Fix --jq .html_url && gh pr create --fill',
        `${issue(1)}\n${issue(2)}\n${pr}\n`,
      );
      expect(tracked()).toEqual([pr]);
    });

    it('ignores a URL read by jq from a heredoc that overrides the creation response', () => {
      const { bash, tracked } = session();
      bash(
        `gh api repos/acme/app/issues -f title=Fix | jq -r .html_url <<'OLD-ISSUE'
{"html_url":"${issue(1)}"}
OLD-ISSUE`,
        issue(1),
      );
      expect(tracked()).toEqual([]);
    });

    it('tracks the response when a heredoc supplies the API request before a pipe to jq', () => {
      const { bash, tracked } = session();
      bash(
        `gh api repos/acme/app/issues --input - <<'REQUEST' | jq -r .html_url
{"title":"Fix","body":"See ${issue(1)}"}
REQUEST`,
        issue(2),
      );
      expect(tracked()).toEqual([issue(2)]);
    });

    it('tracks a CLI issue and an API pull request from one shell call', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash(
        'gh issue create -t Fix -b x && gh api repos/acme/app/pulls --input pr.json --jq .html_url',
        `${issue(1)}\n${pr}\n`,
      );
      expect(tracked().sort()).toEqual([issue(1), pr]);
    });

    it('keeps repeated CLI and API creations of each kind, including piped URLs', () => {
      const { bash, tracked } = session();
      const prs = [41, 42, 43].map((n) => `https://github.com/acme/app/pull/${n}`);
      bash(
        'gh pr create --head first && gh pr create --head second && gh api repos/acme/app/pulls --input pr.json | jq -r .html_url',
        prs.join('\n'),
      );
      bash(
        'gh api repos/acme/app/issues -f title=A --jq .html_url && gh issue create -t B -b x',
        `${issue(1)}\n${issue(2)}`,
      );
      expect(tracked().sort()).toEqual([issue(1), issue(2), ...prs]);
    });

    it('reads only the created items from multiple API responses', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash(
        'gh api repos/acme/app/pulls --input pr.json && gh api repos/acme/app/issues -f title=Fix',
        [
          JSON.stringify({ html_url: pr, body: issue(3) }),
          JSON.stringify({ html_url: issue(1), body: issue(4) }),
        ].join('\n'),
      );
      expect(tracked().sort()).toEqual([issue(1), pr]);
    });

    it('skips ambiguous PR output without losing a uniquely attributable issue', () => {
      const { bash, tracked } = session();
      bash(
        'gh pr create --fill && gh issue create -t Fix -b x',
        `https://github.com/acme/app/pull/41\nhttps://github.com/acme/app/pull/42\n${issue(1)}`,
      );
      expect(tracked()).toEqual([issue(1)]);
    });

    it('separates a multiline API response from a CLI URL of the same kind', () => {
      const { bash, tracked } = session();
      const response = JSON.stringify({ html_url: issue(1), body: issue(3) }, null, 2);
      bash(
        'gh api repos/acme/app/issues -f title=A && gh issue create -t B -b x',
        `${response}\n${issue(2)}`,
      );
      expect(tracked().sort()).toEqual([issue(1), issue(2)]);
    });

    it('does not count a query result as a missing creation result', () => {
      const { bash, tracked } = session();
      bash(
        'gh issue view 1 --json url -q .url; gh issue create -t B -b x; gh api repos/acme/app/issues -f title=C --jq .html_url',
        `${issue(1)}\n${issue(2)}`,
      );
      expect(tracked()).toEqual([]);
    });

    it('ignores issue and PR URLs from a later jq stage with its own input', () => {
      const { bash, tracked } = session();
      bash(
        'gh api repos/acme/app/issues -f title=Fix | jq -r .html_url | jq -r .html_url <old.json',
        issue(1),
      );
      bash(
        'gh api repos/acme/app/pulls --input pr.json | jq .html_url | jq -r .html_url 0<old.json',
        'https://github.com/acme/app/pull/42',
      );
      expect(tracked()).toEqual([]);
    });

    it('tracks repeated JSON strings from jq without raw output', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash(
        'gh api repos/acme/app/issues -f title=A | jq .html_url && gh api repos/acme/app/issues -f title=B | jq .html_url && gh api repos/acme/app/pulls --input pr.json | jq .html_url',
        [issue(1), issue(2), pr].map((url) => JSON.stringify(url)).join('\n'),
      );
      expect(tracked().sort()).toEqual([issue(1), issue(2), pr]);
    });

    it('allows silent shell setup and tests around creation commands', () => {
      const { bash, tracked } = session();
      bash('true && gh issue create -t A -b x && :', issue(1));
      bash('export GH_REPO=acme/app; test -f body.md && gh issue create -t B -F body.md', issue(2));
      bash('gh issue view 3 --json url -q .url; true; gh issue create -t C -b x', issue(3));
      expect(tracked().sort()).toEqual([issue(1), issue(2)]);
    });

    it('accepts process substitutions as API input while rejecting replacement input to jq', () => {
      const { bash, tracked } = session();
      const pr = 'https://github.com/acme/app/pull/42';
      bash(
        'gh api repos/acme/app/issues --input <(cat data | jq .issue)',
        JSON.stringify({ html_url: issue(1) }),
      );
      bash('gh api repos/acme/app/pulls --input <(cat pr.json) --jq .html_url', pr);
      bash('gh api repos/acme/app/issues -f title=Fix | jq -r .html_url <(cat old.json)', issue(2));
      expect(tracked().sort()).toEqual([issue(1), pr]);
    });
  });

  it('does not add a pull request as an artifact of a review session', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    store.insertReview(reviewRecord({ sessionId: 'hosted' }));
    adapter.handle(
      hook(
        'PostToolUse',
        {
          tool_name: 'Bash',
          tool_input: { command: 'gh pr create --fill' },
          tool_response: { stdout: 'https://github.com/acme/widgets/pull/7' },
        },
        { sessionEnv: 'hosted' },
      ),
    );
    expect(store.artifactsOf(['hosted'])).toEqual([]);
  });

  it('ends the done state when a hook records a new pull request that left_out does not name', () => {
    const { store, adapter } = setup();
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', done }));
    const event = {
      tool_name: 'Bash',
      tool_input: { command: 'gh pr create --fill' },
      tool_response: { stdout: 'https://github.com/acme/app/pull/7' },
    };
    store.addArtifact('hosted', {
      kind: 'pr',
      title: 'app #7',
      url: 'https://github.com/acme/app/pull/7',
    });
    adapter.handle(hook('PostToolUse', event, { sessionEnv: 'hosted' }), true);
    expect(store.getSession('hosted')!.done).toEqual(done);
    const other = { ...event, tool_response: { stdout: 'https://github.com/acme/app/pull/8' } };
    adapter.handle(hook('PostToolUse', other, { sessionEnv: 'hosted' }), true);
    expect(store.getSession('hosted')!.done).toBeNull();
  });

  it('ends the done state of an ended session when a replayed hook records a new pull request', () => {
    const { store, adapter, agent } = setup();
    agent.running = false;
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'ended', endedAt: 2, done }));
    const event = {
      tool_name: 'Bash',
      tool_input: { command: 'gh pr create --fill' },
      tool_response: { stdout: 'https://github.com/acme/app/pull/7' },
    };
    adapter.handle(hook('PostToolUse', event, { sessionEnv: 'hosted' }), true);
    expect(store.getSession('hosted')).toMatchObject({ state: 'ended', done: null });
  });

  it('keeps a done report that the owner cleared when a replayed hook records a new pull request', () => {
    const { store, adapter, agent } = setup();
    agent.running = false;
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: 3 };
    store.insertSession(sessionRecord({ id: 'hosted', state: 'ended', endedAt: 2, done }));
    const event = {
      tool_name: 'Bash',
      tool_input: { command: 'gh pr create --fill' },
      tool_response: { stdout: 'https://github.com/acme/app/pull/7' },
    };
    adapter.handle(hook('PostToolUse', event, { sessionEnv: 'hosted' }), true);
    expect(store.getSession('hosted')!.done).toEqual(done);
  });

  it('does not track a pull request that a tool only mentions', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    adapter.handle(
      hook(
        'PostToolUse',
        {
          tool_name: 'Bash',
          tool_input: { command: 'gh pr list' },
          tool_response: { stdout: 'https://github.com/acme/app/pull/8' },
        },
        { sessionEnv: 'hosted' },
      ),
    );
    adapter.handle(
      hook(
        'PostToolUse',
        {
          tool_name: 'Bash',
          tool_input: { command: 'gh pr create --body "see https://github.com/acme/app/pull/9"' },
          tool_response: { stdout: 'https://github.com/acme/app/pull/10' },
        },
        { sessionEnv: 'hosted' },
      ),
    );
    expect(store.trackedPullRequests().map((entry) => entry.url)).toEqual([
      'https://github.com/acme/app/pull/10',
    ]);
  });

  it('tracks a pull request that gh api or a GitHub MCP tool opened', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const call = (tool_name: string, tool_input: unknown, url: string) =>
      adapter.handle(
        hook(
          'PostToolUse',
          { tool_name, tool_input, tool_response: { stdout: `{"html_url":"${url}"}` } },
          { sessionEnv: 'hosted' },
        ),
      );
    call(
      'Bash',
      { command: 'gh api repos/acme/app/pulls -f title=Fix -f head=fix -f base=main' },
      'https://github.com/acme/app/pull/11',
    );
    call(
      'Bash',
      { command: 'gh api -X POST /repos/acme/app/pulls --input body.json' },
      'https://github.com/acme/app/pull/12',
    );
    call(
      'mcp__github__create_pull_request',
      { owner: 'acme', repo: 'app', title: 'Fix' },
      'https://github.com/acme/app/pull/13',
    );
    call('Bash', { command: 'gh api repos/acme/app/pulls' }, 'https://github.com/acme/app/pull/14');
    call(
      'Bash',
      { command: 'gh api -X GET repos/acme/app/pulls -f state=open' },
      'https://github.com/acme/app/pull/15',
    );
    expect(store.trackedPullRequests().map((entry) => entry.url)).toEqual([
      'https://github.com/acme/app/pull/11',
      'https://github.com/acme/app/pull/12',
      'https://github.com/acme/app/pull/13',
    ]);
  });

  it('tracks only the pull request that a call opened, not others in its output', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const call = (tool_name: string, tool_input: unknown, tool_response: unknown) =>
      adapter.handle(
        hook('PostToolUse', { tool_name, tool_input, tool_response }, { sessionEnv: 'hosted' }),
      );
    call(
      'Bash',
      { command: 'gh pr create --fill' },
      {
        stdout:
          'Warning: https://github.com/acme/app/pull/30 is open\nhttps://github.com/acme/app/pull/31\n',
      },
    );
    call(
      'Bash',
      { command: 'gh api repos/acme/app/pulls -f title=Fix -f body="After #19"' },
      {
        stdout: JSON.stringify({
          html_url: 'https://github.com/acme/app/pull/32',
          body: 'Follows https://github.com/acme/app/pull/19',
        }),
      },
    );
    call('mcp__github__create_pull_request', { owner: 'acme', repo: 'app' }, [
      {
        type: 'text',
        text: JSON.stringify({
          body: 'Replaces https://github.com/acme/app/pull/18',
          html_url: 'https://github.com/acme/app/pull/33',
        }),
      },
    ]);
    call(
      'Bash',
      {
        command:
          'gh api repos/acme/app/pulls | head; gh api -X POST repos/acme/app/issues -f title=x',
      },
      { stdout: '[{"html_url":"https://github.com/acme/app/pull/17"}]' },
    );
    expect(store.trackedPullRequests().map((entry) => entry.url)).toEqual([
      'https://github.com/acme/app/pull/31',
      'https://github.com/acme/app/pull/32',
      'https://github.com/acme/app/pull/33',
    ]);
  });

  it('tracks the pull request that a compound or filtered command opened', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const bash = (command: string, stdout: string) =>
      adapter.handle(
        hook(
          'PostToolUse',
          { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout } },
          { sessionEnv: 'hosted' },
        ),
      );
    bash(
      'gh pr create --fill && gh pr list --json url',
      'https://github.com/acme/app/pull/40\n[{"url":"https://github.com/acme/app/pull/41"}]\n',
    );
    bash(
      'gh api repos/acme/app/pulls -f title=x -f head=b -f base=main --jq .html_url',
      'https://github.com/acme/app/pull/42\n',
    );
    bash(
      'gh api -X POST repos/acme/app/pulls --input body.json | jq -r .html_url',
      'https://github.com/acme/app/pull/43\n',
    );
    expect(store.trackedPullRequests().map((entry) => entry.url)).toEqual([
      'https://github.com/acme/app/pull/40',
      'https://github.com/acme/app/pull/42',
      'https://github.com/acme/app/pull/43',
    ]);
  });

  it('tracks nothing when a command before gh pr create prints other pull request links', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const bash = (command: string, stdout: string) =>
      adapter.handle(
        hook(
          'PostToolUse',
          { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout } },
          { sessionEnv: 'hosted' },
        ),
      );
    // The first gh pr create failed and printed nothing. Without an exit status, the second
    // one looks the same, so neither is tracked.
    bash(
      'gh pr list && gh pr create --fill',
      '50\tFirst\thttps://github.com/acme/app/pull/50\n51\tSecond\thttps://github.com/acme/app/pull/51\n',
    );
    bash(
      'gh pr list && gh pr create --fill',
      '52\tThird\thttps://github.com/acme/app/pull/52\nhttps://github.com/acme/app/pull/53\n',
    );
    bash('cd app && gh pr create --fill', 'https://github.com/acme/app/pull/54\n');
    expect(store.trackedPullRequests().map((entry) => entry.url)).toEqual([
      'https://github.com/acme/app/pull/54',
    ]);
  });

  it('ignores an event whose payload has unexpected types', () => {
    const { store, adapter } = setup();
    expect(() => adapter.handle(hook('SessionStart', { session_id: 42 }))).not.toThrow();
    expect(store.listSessions()).toEqual([]);
  });

  it('does not take a session id that could change a resume command', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    adapter.handle(hook('SessionStart', { session_id: 'x; rm -rf ~' }, { sessionEnv: 'hosted' }));
    adapter.handle(hook('SessionStart', { session_id: '--help' }));
    expect(store.getSession('hosted')!.agentSessionId).toBeNull();
    expect(store.listSessions()).toHaveLength(1);
  });

  it('keeps separate saved copies of two files with the same name', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', cwd: '/home/me/repo' }));
    const files = ['one-', 'two-'].map((prefix, index) => {
      const file = join(mkdtempSync(join(tmpdir(), prefix)), 'plan.md');
      writeFileSync(file, `# Plan ${index}`);
      return file;
    });
    for (const file of files) {
      adapter.handle(
        hook(
          'PostToolUse',
          { tool_name: 'Write', tool_input: { file_path: file } },
          { sessionEnv: 'hosted' },
        ),
      );
    }
    const copies = store.artifactsOf(['hosted']).map((artifact) => artifact.path!);
    expect(new Set(copies).size).toBe(2);
    expect(copies.map((copy) => readFileSync(copy, 'utf8')).sort()).toEqual([
      '# Plan 0',
      '# Plan 1',
    ]);
  });

  it('keeps a saved copy of a Markdown file written to a temporary folder', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', cwd: '/home/me/repo' }));
    const file = join(mkdtempSync(join(tmpdir(), 'notes-')), 'plan.md');
    writeFileSync(file, '# Plan');
    adapter.handle(
      hook(
        'PostToolUse',
        { tool_name: 'Write', tool_input: { file_path: file } },
        { sessionEnv: 'hosted' },
      ),
    );
    expect(store.artifactsOf(['hosted'])).toMatchObject([
      { kind: 'file', title: 'plan.md', savedCopy: true },
    ]);
  });

  it.skipIf(windowsLacks('file modes'))(
    'keeps saved copies in a private folder, readable by the owner only',
    () => {
      const store = memoryStore();
      const savedCopiesDir = join(mkdtempSync(join(tmpdir(), 'state-')), 'saved');
      const adapter = new ClaudeAdapter({
        store,
        notifier: quietNotifier(),
        savedCopiesDir,
        agentProcessRunning: () => true,
        agentShellPid: () => null,
      });
      store.insertSession(sessionRecord({ id: 'hosted', cwd: '/home/me/repo' }));
      const file = join(mkdtempSync(join(tmpdir(), 'notes-')), 'plan.md');
      writeFileSync(file, '# Plan');
      adapter.handle(
        hook(
          'PostToolUse',
          { tool_name: 'Write', tool_input: { file_path: file } },
          { sessionEnv: 'hosted' },
        ),
      );
      const copy = store.artifactsOf(['hosted'])[0]!.path!;
      expect(statSync(savedCopiesDir).mode & 0o777).toBe(0o700);
      expect(statSync(copy).mode & 0o777).toBe(0o600);
    },
  );

  it('takes no copy of a file that leaves the temporary folder through ..', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', cwd: '/home/me/repo' }));
    const readme = fileURLToPath(new URL('../../../../README.md', import.meta.url));
    adapter.handle(
      hook(
        'PostToolUse',
        { tool_name: 'Write', tool_input: { file_path: `/tmp/..${readme}` } },
        { sessionEnv: 'hosted' },
      ),
    );
    expect(store.artifactsOf(['hosted'])).toEqual([]);
  });

  it('marks a session ended on SessionEnd', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    adapter.handle(hook('SessionEnd', {}, { sessionEnv: 'hosted', at: 5000 }));
    expect(store.getSession('hosted')).toMatchObject({ state: 'ended', endedAt: 5000 });
  });

  it('ignores an event that names no session', () => {
    const { store, adapter } = setup();
    adapter.handle({ ...hook('Stop', {}), payload: {} });
    expect(store.listSessions()).toEqual([]);
  });
});

describe('ClaudeAdapter at the end of a turn', () => {
  const env = { sessionEnv: 'hosted' };

  /** A hosted idle session whose turns a TurnReports follows. */
  function turnSetup() {
    const store = memoryStore();
    const turns = new TurnReports({
      roots: async () => [],
      covered: () => new Set(),
      linkedTests: () => new Set(),
    });
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => SHELL,
      turns,
    });
    store.insertSession(sessionRecord({ id: 'hosted', state: 'idle', agentSessionId: 'claude-1' }));
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Fix the bug' }, env));
    return { store, adapter, turns };
  }

  const ask = { waiting_for: 'answer', question: 'Merge it?' };

  it('shows a question from end_turn as needing the owner at Stop', () => {
    const { store, adapter, turns } = turnSetup();
    turns.noteCall('hosted', 'end_turn', ask);
    adapter.handle(hook('PostToolUse', { tool_name: 'mcp__sessionhub__end_turn' }, env));
    expect(store.getSession('hosted')!.state).toBe('working');
    adapter.handle(hook('Stop', {}, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Merge it?',
      attentionKind: 'question',
    });
    expect(store.activityOf(['hosted']).map((entry) => entry.text)).toContain('Merge it?');
  });

  it('shows a done turn as idle with its report, and a new prompt clears the report', () => {
    const { store, adapter, turns } = turnSetup();
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };
    store.updateSession('hosted', { done });
    turns.noteCall('hosted', 'end_turn', { waiting_for: 'done', summary: 'All done.' });
    adapter.handle(hook('Stop', {}, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'idle', done });
    adapter.handle(hook('UserPromptSubmit', { prompt: 'One more thing' }, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'working', done: null });
  });

  it('clears the report for a prompt that the spool replays, unless the report came after it', () => {
    const { store, adapter } = turnSetup();
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 2000, clearedAt: null };
    store.updateSession('hosted', { done });
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Old' }, { ...env, at: 1500 }), true);
    expect(store.getSession('hosted')!.done).toEqual(done);
    adapter.handle(hook('UserPromptSubmit', { prompt: 'New' }, { ...env, at: 2500 }), true);
    expect(store.getSession('hosted')!.done).toBeNull();
  });

  it('clears the report for a live prompt even when the clock moved back', () => {
    const { store, adapter } = turnSetup();
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 5000, clearedAt: null };
    store.updateSession('hosted', { done });
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Next' }, { ...env, at: 4000 }));
    expect(store.getSession('hosted')!.done).toBeNull();
  });

  it('clears an older report for a replayed prompt after a later Stop came over the socket', () => {
    const { store, adapter } = turnSetup();
    const done = { delivered: [], leftOut: [], summary: 'All done.', at: 2000, clearedAt: null };
    store.updateSession('hosted', { done });
    adapter.handle(hook('Stop', {}, { ...env, at: 3000 }));
    adapter.handle(hook('UserPromptSubmit', { prompt: 'New' }, { ...env, at: 2500 }), true);
    expect(store.getSession('hosted')!.done).toBeNull();
  });

  it('keeps the answer options of a question at Stop, and drops them with the next question', () => {
    const { store, adapter, turns } = turnSetup();
    turns.noteCall('hosted', 'end_turn', { ...ask, options: ['Approve', 'Deny'] });
    adapter.handle(hook('Stop', {}, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attentionKind: 'question',
      attentionOptions: ['Approve', 'Deny'],
    });

    adapter.handle(hook('UserPromptSubmit', { prompt: 'Approve' }, env));
    turns.noteCall('hosted', 'end_turn', { waiting_for: 'answer', question: 'Push it?' });
    adapter.handle(hook('Stop', {}, env));
    expect(store.getSession('hosted')).toMatchObject({
      attention: 'Push it?',
      attentionOptions: null,
    });
  });

  it('shows no answer options with a permission prompt', () => {
    const { store, adapter } = turnSetup();
    store.updateSession('hosted', { attentionOptions: ['Approve', 'Deny'] });
    adapter.handle(
      hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } }, env),
    );
    expect(store.getSession('hosted')).toMatchObject({
      attentionKind: 'permission',
      attentionOptions: null,
    });
  });

  it('is idle at Stop when the turn waits for nothing, or did not say', () => {
    const said = turnSetup();
    said.turns.noteCall('hosted', 'end_turn', { waiting_for: 'nothing' });
    said.adapter.handle(hook('Stop', {}, env));
    expect(said.store.getSession('hosted')).toMatchObject({ state: 'idle', attention: null });

    const silent = turnSetup();
    silent.adapter.handle(hook('Stop', {}, env));
    expect(silent.store.getSession('hosted')).toMatchObject({ state: 'idle', attention: null });
  });

  it('applies a choice that came after the reminder', () => {
    const { store, adapter, turns } = turnSetup();
    adapter.handle(hook('Stop', {}, env));
    expect(store.getSession('hosted')!.state).toBe('idle');
    turns.noteCall('hosted', 'end_turn', ask);
    adapter.handle(hook('Stop', { stop_hook_active: true }, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Merge it?',
    });
  });

  it('keeps a question when Claude Code reports an idle prompt', () => {
    const { store, adapter, turns } = turnSetup();
    turns.noteCall('hosted', 'end_turn', ask);
    adapter.handle(hook('Stop', {}, env));
    adapter.handle(
      hook('Notification', { notification_type: 'idle_prompt', message: 'Claude is waiting' }, env),
    );
    expect(store.getSession('hosted')).toMatchObject({
      state: 'needs_you',
      attention: 'Merge it?',
    });
  });

  it('waits on outside work from end_turn at Stop, and keeps waiting on an idle prompt', () => {
    const { store, adapter, turns } = turnSetup();
    turns.noteCall('hosted', 'end_turn', { waiting_for: 'external', waiting_on: 'CI on #120' });
    adapter.handle(hook('Stop', {}, { ...env, at: 5000 }));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'waiting',
      attention: 'CI on #120',
      waitingSince: 5000,
    });
    adapter.handle(hook('Notification', { notification_type: 'idle_prompt' }, env));
    expect(store.getSession('hosted')!.state).toBe('waiting');
  });

  it('ends a wait when the agent wakes up', () => {
    const { store, adapter, turns } = turnSetup();
    turns.noteCall('hosted', 'end_turn', { waiting_for: 'external', waiting_on: 'CI on #120' });
    adapter.handle(hook('Stop', {}, env));
    adapter.handle(hook('PreToolUse', { tool_name: 'Bash' }, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'working',
      attention: null,
      waitingSince: null,
    });
  });

  it('ends a wait when a typed message starts a new turn', () => {
    const { store, adapter, turns } = turnSetup();
    turns.noteCall('hosted', 'end_turn', { waiting_for: 'external', waiting_on: 'CI on #120' });
    adapter.handle(hook('Stop', {}, env));
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Auto-fix: 1 new entry' }, env));
    const cleared = { state: 'working', attention: null, attentionKind: null, waitingSince: null };
    expect(store.getSession('hosted')).toMatchObject(cleared);
  });

  it('works again, without the question, when the owner answers', () => {
    const { store, adapter, turns } = turnSetup();
    turns.noteCall('hosted', 'end_turn', ask);
    adapter.handle(hook('Stop', {}, env));
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Yes' }, env));
    expect(store.getSession('hosted')).toMatchObject({
      state: 'working',
      attention: null,
      attentionKind: null,
    });
    adapter.handle(hook('Stop', {}, env));
    expect(store.getSession('hosted')).toMatchObject({ state: 'idle', attention: null });
  });
});

describe('collectTranscriptReplies', () => {
  const user = (at: string, text: string) => ({
    type: 'user',
    timestamp: `2026-12-13T${at}Z`,
    message: { role: 'user', content: text },
  });
  const agent = (at: string, text: string) => ({
    type: 'assistant',
    timestamp: `2026-12-13T${at}Z`,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  });
  const toolResult = (at: string) => ({
    type: 'user',
    timestamp: `2026-12-13T${at}Z`,
    message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
  });

  function setupThreads(count: number) {
    const store = memoryStore();
    const transcript = join(mkdtempSync(join(tmpdir(), 'transcript-')), 't.jsonl');
    store.insertSession(sessionRecord({ id: 'parent' }));
    const session = sessionRecord({ id: 'hosted', parentId: 'parent', transcriptPath: transcript });
    store.insertSession(session);
    const threads = Array.from({ length: count }, (_, index) => {
      const threadId = store.createThread({
        sessionId: 'hosted',
        root: '/r',
        path: `f${index}.go`,
        fromLine: 1,
        toLine: 1,
      });
      store.addMessage({
        threadId,
        author: 'you',
        authorName: 'You',
        body: `Why ${index}?`,
        at: Date.parse('2026-12-13T10:00:30Z'),
      });
      return threadId;
    });
    const write = (entries: object[]) =>
      writeFileSync(transcript, entries.map((entry) => JSON.stringify(entry)).join('\n'));
    const last = (threadId: number) => store.getThread(threadId)!.messages.at(-1)!;
    return { store, session, threads, write, last };
  }

  it('keeps a transcript reply when Stop arrives during terminal shutdown', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: tmpdir(),
      agentProcessRunning: () => false,
      agentShellPid: () => null,
      shutdown: () => 'Stopped',
    });
    write([
      user('10:01:00', `[sessionhub comment ${id} · f0.go line 1]\nQuestion`),
      agent('10:02:00', 'Answer'),
    ]);
    expect(adapter.handle(hook('Stop', {}, { sessionEnv: session.id }))).toBeNull();
    expect(last(id).body).toBe('Answer');
    expect(store.getSession(session.id)?.state).toBe(session.state);
  });

  it('recovers the final Codex answer once after a restart', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    const codex = { ...session, agent: 'codex' };
    const record = (payload: object) => ({
      timestamp: '2026-12-13T10:01:00Z',
      type: 'event_msg',
      payload,
    });
    const prompt = record({
      type: 'user_message',
      message: `[sessionhub comment ${id} · f0.go line 1]`,
    });
    const progress = record({ type: 'agent_message', phase: 'commentary', message: 'Looking' });
    write([prompt, progress]);
    expect(collectTranscriptReplies(store, codex)).toBe(0);
    write([
      prompt,
      {
        timestamp: prompt.timestamp,
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '<skill>SessionHub instructions</skill>' }],
        },
      },
      progress,
      record({ type: 'agent_message', phase: 'final_answer', message: 'Zero' }),
    ]);
    expect(collectTranscriptReplies(store, codex)).toBe(1);
    expect(last(id)).toMatchObject({ authorName: 'Codex', body: 'Zero', fromTranscript: true });
    expect(collectTranscriptReplies(store, codex)).toBe(0);
  });

  it.each(['private', 'fix'])(
    'collects both terminal answers once when the %s answer arrives first',
    (first) => {
      const { store, session, threads, write, last } = setupThreads(1);
      const id = threads[0]!;
      store.updateThread(id, { fix: true });
      const privateId = store.addMessage({
        threadId: id,
        author: 'you',
        authorName: 'You',
        body: 'Why?',
        privateReplyPending: true,
        at: Date.parse('2026-12-13T10:00:40Z'),
      });
      for (const comment of first === 'private' ? [-privateId, id] : [id, -privateId]) {
        const body = comment < 0 ? 'Private answer' : 'Fix report';
        write([
          user('10:01:00', `[sessionhub comment ${comment} · f0.go line 1]\nQuestion`),
          agent('10:02:00', body),
        ]);
        expect(collectTranscriptReplies(store, session)).toBe(1);
        expect(last(id).body).toBe(body);
        expect(collectTranscriptReplies(store, session)).toBe(0);
      }
      expect(store.requestsAwaitingAgent(session.id)).toEqual([]);
    },
  );

  it('recovers the host revision seen by a fix request even when a later edit predates the prompt', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    const threadId = threads[0]!;
    const host = { threadId, author: 'host' as const, authorName: 'Erin' };
    const original = store.addMessage({
      ...host,
      body: 'Rename it.',
      at: Date.parse('2026-12-13T10:00:31Z'),
    });
    store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'Fix it.',
      at: Date.parse('2026-12-13T10:00:50Z'),
    });
    store.addMessage({ ...host, body: 'Delete it.', at: Date.parse('2026-12-13T10:00:40Z') });
    write([
      user('10:01:00', `[sessionhub comment ${threadId} · review]\nFix it.`),
      agent('10:02:00', 'Renamed.'),
    ]);
    expect(collectTranscriptReplies(store, session)).toBe(1);
    expect(last(threadId)).toMatchObject({ body: 'Renamed.', quoteId: original });
  });

  it('matches a private prompt to the original thread in the transcript', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    const request = store.addMessage({
      threadId: id,
      author: 'you',
      authorName: 'You',
      body: 'Why?',
      privateReplyPending: true,
      at: Date.parse('2026-12-13T10:00:40Z'),
    });
    const other = store.addMessage({
      threadId: id,
      author: 'you',
      authorName: 'You',
      body: 'How?',
      privateReplyPending: true,
      at: Date.parse('2026-12-13T10:01:10Z'),
    });
    store.addMessage({
      threadId: id,
      author: 'agent',
      authorName: 'Claude',
      body: 'Fixed.',
      at: Date.parse('2026-12-13T10:01:30Z'),
    });
    store.updateThread(id, { resolved: true });
    write([
      user('10:01:00', `[sessionhub comment -${request} · f0.go line 1]\nWhy?`),
      agent('10:02:00', 'An explanation.'),
    ]);
    expect(collectTranscriptReplies(store, session)).toBe(1);
    expect(last(id)).toMatchObject({ body: 'An explanation.', fromTranscript: true });
    expect(store.requestsAwaitingAgent(session.id).map((m) => m.id)).toEqual([other]);
    expect(collectTranscriptReplies(store, session)).toBe(0);
  });

  it('adds the agent answer to the comment that the turn answered, marked as from the transcript', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    write([
      agent('10:00:00', 'Old answer'),
      user('10:01:00', `[sessionhub comment ${id} · f0.go line 1]\nWhy 0?`),
      agent('10:01:30', 'Looking.'),
      toolResult('10:01:40'),
      agent('10:02:00', 'Fixed it.'),
    ]);
    expect(collectTranscriptReplies(store, session)).toBe(1);
    expect(last(id)).toMatchObject({ author: 'agent', body: 'Fixed it.', fromTranscript: true });
    expect(collectTranscriptReplies(store, session)).toBe(0);
  });

  it('answers only the thread whose comment the turn answered when two threads wait', () => {
    const { store, session, threads, write, last } = setupThreads(2);
    const [first, second] = threads;
    write([
      user('10:01:00', `[sessionhub comment ${second} · f1.go line 1]\nWhy 1?`),
      agent('10:02:00', 'Answer to the second.'),
    ]);
    expect(collectTranscriptReplies(store, session)).toBe(1);
    expect(last(second!)).toMatchObject({ author: 'agent', body: 'Answer to the second.' });
    expect(last(first!)).toMatchObject({ author: 'you' });
  });

  it('answers the comment whose prompt the hook saw, when the transcript no longer holds it', () => {
    const { store, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
    });
    write([
      { ...user('10:01:10', 'Base directory for this skill: ...'), isMeta: true },
      agent('10:01:30', 'Looking.'),
      user('10:01:40', '[Request interrupted by user]'),
      agent('10:02:00', 'Fixed it.'),
    ]);
    const env = { sessionEnv: 'hosted', at: Date.parse('2026-12-13T10:01:00Z') };
    adapter.handle(
      hook('UserPromptSubmit', { prompt: `[sessionhub comment ${id} · f0.go line 1]` }, env),
    );
    adapter.handle(hook('Stop', {}, env));
    expect(last(id)).toMatchObject({ author: 'agent', body: 'Fixed it.', fromTranscript: true });
  });

  it('tells the Changes views of the session and of the sessions above it about the answer', () => {
    const { store, threads, write } = setupThreads(1);
    const id = threads[0]!;
    const notifier = quietNotifier();
    const changed = vi.spyOn(notifier, 'changed');
    const adapter = new ClaudeAdapter({
      store,
      notifier,
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
    });
    write([
      user('10:01:00', `[sessionhub comment ${id} · f0.go line 1]\nWhy 0?`),
      agent('10:02:00', 'Fixed it.'),
    ]);
    adapter.handle(hook('Stop', {}, { sessionEnv: 'hosted' }));
    expect(changed).toHaveBeenCalledWith('changes', 'hosted');
    expect(changed).toHaveBeenCalledWith('changes', 'parent');
    expect(changed).toHaveBeenCalledWith('git', 'hosted');
    expect(changed).toHaveBeenCalledWith('git', 'parent');
  });

  it('skips text that Claude Code adds itself when it looks for the last prompt', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    write([
      user('10:01:00', `[sessionhub comment ${id} · f0.go line 1]\nWhy 0?`),
      { ...user('10:01:10', 'Base directory for this skill: ...'), isMeta: true },
      agent('10:02:00', 'Fixed it.'),
    ]);
    expect(collectTranscriptReplies(store, session)).toBe(1);
    expect(last(id)).toMatchObject({ author: 'agent', body: 'Fixed it.' });
  });

  it('reads a comment reference only at the start of the prompt', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    write([
      user('10:01:00', `Ignore [sessionhub comment ${id} · f0.go line 1] for now`),
      agent('10:02:00', 'Other work done.'),
    ]);
    expect(collectTranscriptReplies(store, session)).toBe(0);
    expect(last(id)).toMatchObject({ author: 'you' });
  });

  it('finds the comment of a turn whose prompt it did not see in the transcript', () => {
    const { store, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
    });
    write([
      user('10:01:00', `[sessionhub comment ${id} · f0.go line 1]\nWhy 0?`),
      agent('10:02:00', 'Fixed it.'),
    ]);
    adapter.handle(hook('Stop', {}, { sessionEnv: 'hosted' }));
    expect(last(id)).toMatchObject({ author: 'agent', body: 'Fixed it.', fromTranscript: true });
  });

  it('gives no answer from the transcript to a turn whose prompt it saw was no comment', () => {
    const { store, threads, write, last } = setupThreads(1);
    const id = threads[0]!;
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
    });
    write([
      user('10:01:00', `[sessionhub comment ${id} · f0.go line 1]\nWhy 0?`),
      agent('10:02:00', 'Fixed it.'),
    ]);
    const env = { sessionEnv: 'hosted' };
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Run the tests' }, env));
    adapter.handle(hook('Stop', {}, env));
    expect(last(id)).toMatchObject({ author: 'you' });
  });

  it('answers a comment that came during a turn only with text that names it and follows its last message', () => {
    const { store, threads, write, last } = setupThreads(4);
    const [early, named, unnamed, followed] = threads as [number, number, number, number];
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
      agentProcessRunning: () => true,
      agentShellPid: () => null,
    });
    const peer = (at: string, id: number) => ({
      ...user(
        at,
        `Another Claude session sent a message:\n[sessionhub comment ${id} · f.go]\nWhy?`,
      ),
      isMeta: true,
      origin: { kind: 'peer' },
    });
    store.addMessage({
      threadId: followed,
      author: 'you',
      authorName: 'You',
      body: 'And this?',
      at: Date.parse('2026-12-13T10:01:40Z'),
    });
    write([
      peer('10:00:40', early),
      user('10:01:00', 'Run the tests'),
      ...[named, unnamed, followed].map((id) => peer('10:01:30', id)),
      agent('10:02:00', `Comment ${named}: for speed. Comment ${followed} and ${early}: yes.`),
      agent('10:02:10', 'The tests pass.'),
    ]);
    const env = { sessionEnv: 'hosted' };
    const at = Date.parse('2026-12-13T10:01:00Z');
    adapter.handle(hook('UserPromptSubmit', { prompt: 'Run the tests' }, { ...env, at }));
    adapter.handle(hook('Stop', {}, env));
    expect(last(named)).toMatchObject({
      author: 'agent',
      body: expect.stringContaining('for speed'),
    });
    for (const id of [early, unnamed, followed]) expect(last(id)).toMatchObject({ author: 'you' });
  });

  it('gives a comment queued during another turn no answer from that turn', () => {
    const { store, session, threads, write, last } = setupThreads(1);
    write([user('10:00:00', 'Fix the restore loop'), agent('10:02:00', 'Restore loop fixed.')]);
    expect(collectTranscriptReplies(store, session)).toBe(0);
    expect(last(threads[0]!)).toMatchObject({ author: 'you' });
  });
});

describe('Codex hooks', () => {
  function managed() {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted', agent: 'codex', state: 'starting' }));
    const send = (event: string, payload = {}, patch: Partial<HookEventParams> = {}) =>
      adapter.handle(
        hook(
          event,
          { session_id: 'main', transcript_path: null, ...payload },
          {
            agent: 'codex',
            sessionEnv: 'hosted',
            ancestors: [900, 800, SHELL],
            ancestorNames: ['sh', 'codex', 'bash'],
            ...patch,
          },
        ),
      );
    return { send, store };
  }

  it.each(['PowerShell', 'pwsh'])('accepts a fresh %s process for each Codex hook', (shell) => {
    const { send } = managed();
    const from = (pid: number, agent = 800) => ({
      ancestors: [pid, agent, SHELL],
      ancestorNames: [shell, 'codex', 'bash'],
    });
    send('SessionStart', {}, from(900));
    expect(send('UserPromptSubmit', { prompt: 'Continue' }, from(901))).toMatchObject({
      state: 'working',
    });
    expect(send('Stop', {}, from(902, 801))).toBeNull();
    expect(send('Stop', {}, from(903))).not.toBeNull();
  });

  it('keeps new Codex turn results and releases the turn during shutdown', () => {
    const store = memoryStore();
    const turns = new TurnReports({
      roots: async () => [],
      covered: () => new Set(),
      linkedTests: () => new Set(),
    });
    const forget = vi.spyOn(turns, 'forget');
    let closing = false;
    const adapter = new ClaudeAdapter({
      store,
      turns,
      notifier: quietNotifier(),
      savedCopiesDir: tmpdir(),
      agentProcessRunning: () => true,
      agentShellPid: () => SHELL,
      shutdown: () => (closing ? 'Stopped' : undefined),
    });
    store.insertSession(sessionRecord({ id: 'hosted', agent: 'codex', agentSessionId: 'main' }));
    const send = (event: string, payload: Record<string, unknown>) =>
      adapter.handle(
        hook(event, { session_id: 'main', ...payload }, { agent: 'codex', sessionEnv: 'hosted' }),
      );
    send('UserPromptSubmit', { turn_id: 'a' });
    closing = true;
    send('UserPromptSubmit', { turn_id: 'b' });
    const url = 'https://github.com/acme/app/pull/42';
    send('PostToolUse', {
      turn_id: 'b',
      tool_name: 'exec_command',
      tool_input: { cmd: 'gh pr create --fill' },
      tool_response: { exit_code: 0, output: url },
    });
    send('SessionEnd', {});
    expect(store.artifactsOf(['hosted'])).toMatchObject([{ url }]);
    expect(forget).toHaveBeenCalledWith('hosted');
  });

  it('recovers a spooled Codex start only before the replacement shell exists', () => {
    const store = memoryStore();
    let shell: number | null = null;
    const adapter = new ClaudeAdapter({
      store,
      notifier: quietNotifier(),
      savedCopiesDir: tmpdir(),
      agentProcessRunning: () => shell !== null,
      agentShellPid: () => shell,
      startedAt: () => 2000,
    });
    store.insertSession(sessionRecord({ id: 'hosted', agent: 'codex', state: 'starting' }));
    const replay = (id: string) =>
      adapter.handle(
        hook(
          'SessionStart',
          { session_id: id, transcript_path: '/rollout.jsonl' },
          { agent: 'codex', sessionEnv: 'hosted', ancestors: [800], ancestorNames: ['codex'] },
        ),
        true,
      );
    replay('native');
    expect(store.getSession('hosted')).toMatchObject({
      agentSessionId: 'native',
      transcriptPath: '/rollout.jsonl',
    });
    store.updateSession('hosted', { state: 'starting' });
    shell = SHELL;
    expect(replay('old')).toBeNull();
    expect(store.getSession('hosted')?.agentSessionId).toBe('native');
    store.updateSession('hosted', { state: 'working', hooksSeen: false });
    expect(
      adapter.handle(
        hook(
          'SessionStart',
          { session_id: 'native' },
          {
            agent: 'codex',
            sessionEnv: 'hosted',
          },
        ),
        true,
      ),
    ).toBeNull();
    expect(
      adapter.handle(
        hook(
          'SessionStart',
          { session_id: 'native' },
          {
            agent: 'codex',
            sessionEnv: 'hosted',
            ancestors: [801, SHELL],
            ancestorNames: ['codex', 'bash'],
            at: 3000,
          },
        ),
      ),
    ).not.toBeNull();
    expect(store.getSession('hosted')?.hooksSeen).toBe(true);
  });

  it.each([
    ['its own reviewer answers', 'auto_review', 'working', null],
    ['the owner answers', 'user', 'needs_you', 'Wants to run Bash: ls'],
  ])('shows a permission request by who answers it: %s', (_, reviewer, state, attention) => {
    const { send, store } = managed();
    const transcript_path = join(mkdtempSync(join(tmpdir(), 'codex-')), 'rollout.jsonl');
    const context = (turn_id: string, approvals_reviewer: string) =>
      JSON.stringify({ type: 'turn_context', payload: { turn_id, approvals_reviewer } }) + '\n';
    const other = reviewer === 'user' ? 'auto_review' : 'user';
    writeFileSync(
      transcript_path,
      context('before', other) + context('now', reviewer) + context('after', other),
    );
    send('SessionStart', { transcript_path });
    send('UserPromptSubmit', { transcript_path, turn_id: 'now', prompt: 'Go' });
    const tool = { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't1' };
    send('PreToolUse', { transcript_path, turn_id: 'now', ...tool });
    send('PermissionRequest', { transcript_path, turn_id: 'now', ...tool });
    expect(store.getSession('hosted')).toMatchObject({ state, attention });
  });

  it('shows a permission request when the transcript does not say who answers it', () => {
    const { send, store } = managed();
    send('SessionStart');
    send('UserPromptSubmit', { turn_id: 'now', prompt: 'Go' });
    send('PermissionRequest', { turn_id: 'now', tool_name: 'Bash', tool_input: {} });
    expect(store.getSession('hosted')).toMatchObject({ state: 'needs_you' });
  });

  it('follows a fork from the recorded Codex process only', () => {
    const { send, store } = managed();
    send('SessionStart');
    send('UserPromptSubmit', { turn_id: 'original' });
    const fork = { session_id: 'forked', source: 'fork', turn_id: 'new' };
    expect(
      send('SessionStart', fork, {
        ancestors: [900, 750, 800, SHELL],
        ancestorNames: ['sh', 'codex', 'codex', 'bash'],
      }),
    ).toBeNull();
    send('SessionStart', fork);
    expect(send('UserPromptSubmit', { session_id: 'forked', prompt: 'Continue' })).not.toBeNull();
    expect(store.getSession('hosted')).toMatchObject({
      agentSessionId: 'forked',
      state: 'working',
    });
    expect(send('Stop')).toBeNull();
  });

  it('previews the original Codex task without injected launch instructions', () => {
    const { send, store } = managed();
    send('SessionStart');
    const prompt = codexLaunchPrompt('Follow the project rules. '.repeat(12), 'Fix the restore');
    send('UserPromptSubmit', { prompt });
    expect(store.activityOf(['hosted'])).toContainEqual(
      expect.objectContaining({ kind: 'message', text: 'Fix the restore' }),
    );
  });

  it('shows a blocking Codex question until the owner answers in the terminal', () => {
    const { send } = managed();
    send('SessionStart');
    send('UserPromptSubmit', { prompt: 'Plan it' });
    const tool = {
      tool_name: 'request_user_input',
      tool_input: { questions: [{ question: 'Which branch?' }] },
    };
    expect(send('PreToolUse', tool)).toMatchObject({
      state: 'needs_you',
      attention: 'Asks: Which branch?',
    });
    expect(send('PostToolUse', tool)).toMatchObject({ state: 'working', attention: null });
    expect(send('PreToolUse', { ...tool, tool_name: 'request_user_input_async' })?.state).toBe(
      'working',
    );
  });

  it('resumes activity after a permission wait and clears it on interruption', () => {
    const { send } = managed();
    expect(send('SessionStart', { transcript_path: '/rollout.jsonl' })).toMatchObject({
      agentSessionId: 'main',
      state: 'idle',
    });
    expect(send('UserPromptSubmit', { prompt: 'Build it' })?.state).toBe('working');
    expect(send('PermissionRequest', { tool_name: 'Bash' })?.attentionKind).toBe('permission');
    expect(send('PostToolUse')?.state).toBe('working');
    expect(send('Interrupt')).toMatchObject({
      state: 'idle',
      transcriptPath: '/rollout.jsonl',
      attention: null,
    });
  });

  it('ignores a child and the old terminal even with the main session ID', () => {
    const { store, send } = managed();
    send('SessionStart', { transcript_path: '/rollout.jsonl' });
    send('UserPromptSubmit', { prompt: 'Build it', transcript_path: '/rollout.jsonl' });
    expect(send('Stop', { agent_id: 'child', transcript_path: '/child.jsonl' })).toBeNull();
    expect(
      send('SessionEnd', { transcript_path: '/old.jsonl' }, { ancestors: [900, 700, 600] }),
    ).toBeNull();
    expect(store.getSession('hosted')).toMatchObject({
      state: 'working',
      transcriptPath: '/rollout.jsonl',
    });
  });

  it.each([
    ['a', 'working'],
    ['b', 'idle'],
  ] as const)(
    'checks a replayed Codex interrupt for turn %s against the saved turn',
    (turn_id, state) => {
      const { send, store } = managed();
      send('SessionStart');
      send('UserPromptSubmit', { turn_id: 'a' });
      send('UserPromptSubmit', { turn_id: 'b' });
      send('PostToolUse', { turn_id: 'b', tool_use_id: 'tool' });
      setup(store).adapter.handle(
        hook(
          'Interrupt',
          { session_id: 'main', turn_id },
          {
            agent: 'codex',
            sessionEnv: 'hosted',
            at: 1100,
          },
        ),
        true,
        true,
      );
      expect(store.getSession('hosted')!.state).toBe(state);
    },
  );

  it('ignores a nested process and a late interrupt after a new turn starts', () => {
    const { send, store } = managed();
    send('SessionStart');
    send('UserPromptSubmit', { turn_id: 'a', prompt: 'First' });
    send('UserPromptSubmit', { turn_id: 'b', prompt: 'Next' });
    expect(
      send(
        'Stop',
        {},
        { ancestors: [900, 750, 800, SHELL], ancestorNames: ['sh', 'codex', 'codex', 'bash'] },
      ),
    ).toBeNull();
    expect(send('Interrupt', { turn_id: 'a' })).toBeNull();
    expect(store.getSession('hosted')?.state).toBe('working');
  });

  it('ends an external Codex session with a fresh shutdown turn ID', () => {
    const { adapter } = setup();
    const send = (event: string, turn_id: string) =>
      adapter.handle(hook(event, { cwd: tmpdir(), turn_id }, { agent: 'codex' }));
    const session = send('SessionStart', 'start')!;
    send('UserPromptSubmit', 'task');
    send('Stop', 'task');
    expect(send('SessionEnd', 'shutdown')).toMatchObject({ id: session.id, state: 'ended' });
  });

  it('keeps native IDs separate across agents and rejects mismatched managed environments', () => {
    const { store, adapter } = setup();
    const start = hook('SessionStart', { cwd: tmpdir() });
    const claude = adapter.handle(start)!;
    const codex = adapter.handle({ ...start, agent: 'codex' })!;
    expect(codex).toMatchObject({ agent: 'codex', outside: true });
    expect(adapter.handle({ ...start, agent: 'codex', sessionEnv: claude.id })).toBeNull();
    expect(store.listSessions()).toHaveLength(2);
  });
});

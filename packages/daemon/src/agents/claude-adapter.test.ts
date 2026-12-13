import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HookEventParams } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { ClaudeAdapter, collectTranscriptReplies } from './claude-adapter.ts';

function setup() {
  const store = memoryStore();
  const adapter = new ClaudeAdapter({
    store,
    notifier: quietNotifier(),
    savedCopiesDir: mkdtempSync(join(tmpdir(), 'saved-')),
  });
  return { store, adapter };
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
  it('registers a session that started outside sessionhub on its first hook', () => {
    const { store, adapter } = setup();
    adapter.handle(
      hook(
        'SessionStart',
        { cwd: '/home/me/notes' },
        { configDir: '/home/me/.claude-work', ancestors: [40, 30] },
      ),
    );
    const [session] = store.listSessions();
    expect(session).toMatchObject({
      outside: true,
      title: 'notes',
      cwd: '/home/me/notes',
      agentSessionId: 'claude-1',
      configDir: '/home/me/.claude-work',
      ancestors: [40, 30],
      hooksSeen: true,
    });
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

  it('records the prompt as activity, but not a comment typed by sessionhub', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    adapter.handle(
      hook('UserPromptSubmit', { prompt: 'Fix the restore' }, { sessionEnv: 'hosted' }),
    );
    adapter.handle(
      hook(
        'UserPromptSubmit',
        { prompt: '[sessionhub comment 3 · a.go line 1] why?' },
        { sessionEnv: 'hosted' },
      ),
    );
    expect(store.activityOf(['hosted']).map((entry) => entry.text)).toEqual([
      'You asked: Fix the restore',
    ]);
  });

  it('links pull requests, issues and Claude artifacts found in tool output, once each', () => {
    const { store, adapter } = setup();
    store.insertSession(sessionRecord({ id: 'hosted' }));
    const output = {
      stdout:
        'Created https://github.com/acme/app/pull/7 for https://github.com/acme/app/issues/3, see https://claude.ai/artifact/AbC-1',
    };
    adapter.handle(
      hook('PostToolUse', { tool_name: 'Bash', tool_response: output }, { sessionEnv: 'hosted' }),
    );
    adapter.handle(
      hook('PostToolUse', { tool_name: 'Bash', tool_response: output }, { sessionEnv: 'hosted' }),
    );
    expect(
      store
        .artifactsOf(['hosted'])
        .map((artifact) => [artifact.kind, artifact.title])
        .sort(),
    ).toEqual([
      ['claude', 'Claude artifact'],
      ['issue', 'app #3'],
      ['pr', 'app #7'],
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

describe('collectTranscriptReplies', () => {
  it('adds the agent answer written after the comment, marked as from the transcript', () => {
    const store = memoryStore();
    const transcript = join(mkdtempSync(join(tmpdir(), 'transcript-')), 't.jsonl');
    writeFileSync(
      transcript,
      [
        {
          type: 'assistant',
          timestamp: '2026-12-13T10:00:00Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Old answer' }] },
        },
        {
          type: 'user',
          timestamp: '2026-12-13T10:01:00Z',
          message: { role: 'user', content: 'comment' },
        },
        {
          type: 'assistant',
          timestamp: '2026-12-13T10:02:00Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed it.' }] },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n'),
    );
    const session = sessionRecord({ id: 'hosted', transcriptPath: transcript });
    store.insertSession(session);
    const threadId = store.createThread({
      sessionId: 'hosted',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 1,
    });
    store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'Why?',
      at: Date.parse('2026-12-13T10:01:00Z'),
    });

    expect(collectTranscriptReplies(store, session)).toBe(1);
    expect(store.getThread(threadId)!.messages.at(-1)).toMatchObject({
      author: 'agent',
      body: 'Fixed it.',
      fromTranscript: true,
    });
    expect(collectTranscriptReplies(store, session)).toBe(0);
  });
});

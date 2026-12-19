import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { HookEventParams } from '@sessionhub/protocol';
import { sessionRecord } from '../../test/helpers.ts';
import { ClaudeInbox } from './claude-inbox.ts';
import { CodexInbox } from './codex-inbox.ts';
import { codexLaunchArgs } from './codex-launch.ts';
import { inboxOf, type InboxFields } from './inbox-of.ts';

const event = (agent: string, patch: Partial<HookEventParams> = {}): HookEventParams => ({
  agent,
  event: 'SessionStart',
  payload: {},
  sessionEnv: 'S',
  configDir: null,
  ancestors: [],
  inbox: { address: '/run/a.sock', token: 't' },
  searchPath: '/session/bin',
  at: 1,
  ...patch,
});
const of = (command: string, from: HookEventParams, hook: InboxFields) =>
  inboxOf(sessionRecord({ id: 'S', cwd: '/r' }), { command, hasMessageRule: true }, from, hook, {
    HOME: '/home/me',
  });

it('gives the message socket of a Claude Code session that delivers at once', () => {
  expect(
    of('claude', event('claude', { configDir: '/none' }), { permission_mode: 'default' }),
  ).toBeInstanceOf(ClaudeInbox);
  expect(of('claude', event('claude'), { permission_mode: 'plan' })).toBeNull();
  expect(of('claude', event('claude'), {})).toBeUndefined();
});

it('gives no inbox while the settings of the owner hold messages', () => {
  const configDir = mkdtempSync(join(tmpdir(), 'claude-'));
  writeFileSync(join(configDir, 'settings.json'), '{"crossSessionInbound":"hold"}');
  const from = event('claude', { configDir });
  expect(of('claude', from, { permission_mode: 'default' })).toBeNull();
});

it('gives no inbox to a Claude whose system prompt does not explain the messages', () => {
  const launch = { command: 'claude', hasMessageRule: false };
  const session = sessionRecord({ id: 'S', cwd: '/r' });
  const from = event('claude', { configDir: '/none' });
  expect(inboxOf(session, launch, from, { permission_mode: 'default' }, {})).toBeNull();
});

it('takes the inbox away for a hook event without the address', () => {
  const from = event('claude', { configDir: '/none', inbox: undefined });
  expect(of('claude', from, { permission_mode: 'plan' })).toBeNull();
  expect(of('claude', from, { permission_mode: 'default' })).toBeUndefined();
});

it('gives no inbox for a Claude that another agent started', () => {
  expect(of('gemini', event('claude'), { permission_mode: 'default' })).toBeUndefined();
});

it('runs the Codex program of the session, with its PATH and its folder', () => {
  const inbox = of('~/bin/codex --search', event('codex', { configDir: '/codex' }), {
    session_id: 'T',
  });
  expect(inbox).toBeInstanceOf(CodexInbox);
  expect(inbox).toMatchObject({
    options: {
      program: join('/home/me', 'bin/codex'),
      threadId: 'T',
      cwd: '/r',
      env: { PATH: '/session/bin', CODEX_HOME: '/codex' },
    },
  });
});

it('uses the drive of a Git Bash Codex profile for its Windows queue', () => {
  const { platform } = process;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const inbox = of("'/d/Agent Tools/codex.exe'", event('codex'), { session_id: 'T' });
    expect(inbox).toMatchObject({ options: { program: 'D:\\Agent Tools\\codex.exe' } });
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it('gives no Codex inbox before the event tells the session id and the PATH', () => {
  expect(of('codex', event('codex'), {})).toBeUndefined();
  expect(of('codex', event('codex', { searchPath: undefined }), { session_id: 'T' })).toBe(
    undefined,
  );
});

it.each([
  ['codex', ['--no-daemon', '--no-alt-screen']],
  ['\n  \n codex --no-alt-screen', ['--no-daemon']],
  ['>output\ncodex', []],
  ['codex resume x', ['--no-daemon', '--no-alt-screen']],
  ['codex --no-daemon', ['--no-alt-screen']],
  ['codex --no-alt-screen', ['--no-daemon']],
  ['codex "--no-alt-screen"', ['--no-daemon']],
  ['codex --no-alt-screen&& echo done', ['--no-daemon']],
  ['codex # --no-alt-screen', ['--no-daemon', '--no-alt-screen']],
  ['codex --no-alt-screen>log', ['--no-daemon']],
  ['codex 2> --no-alt-screen', ['--no-daemon', '--no-alt-screen']],
  ['codex --profile $(echo --no-alt-screen | cat)', ['--no-daemon', '--no-alt-screen']],
  ['codex "--" --no-alt-screen', ['--no-daemon', '--no-alt-screen']],
  ['codex --no-alt-screen --no-daemon', []],
  ['>codex claude', []],
  ['PROFILE=$(<profile.txt) codex', ['--no-daemon', '--no-alt-screen']],
  ['2>claude codex', ['--no-daemon', '--no-alt-screen']],
  ['PROFILE=$(cat profile 2>/dev/null) codex', ['--no-daemon', '--no-alt-screen']],
  ['codex > \\\n  --no-alt-screen', ['--no-daemon', '--no-alt-screen']],
  ['codex \\\n# ignore --no-alt-screen', ['--no-daemon', '--no-alt-screen']],
  ['codex>codex.log', ['--no-daemon', '--no-alt-screen']],
  ['codex "Explain $(printf "text --no-alt-screen text")"', ['--no-daemon', '--no-alt-screen']],
  ['codex ${PROMPT:-explain --no-alt-screen here}', ['--no-daemon', '--no-alt-screen']],
  ['codex --remote=$(cat endpoint)', ['--no-alt-screen']],
  ['codex --re\\\nmote=unix:///x', ['--no-alt-screen']],
  ['codex "--no-alt-\\\nscreen"', ['--no-daemon']],
  ['codex prompt\\>& echo --no-alt-screen', ['--no-daemon', '--no-alt-screen']],
  ['codex --remote=unix:///x', ['--no-alt-screen']],
  ["codex $'--remote' unix:///x", ['--no-alt-screen']],
  ["codex $'--re\\x6dote'=unix:///x", ['--no-alt-screen']],
  ["codex $'--' --no-alt-screen", ['--no-daemon', '--no-alt-screen']],
  ['codex $(case x in x) echo --remote;; esac) --no-alt-screen', ['--no-daemon']],
  ['claude', []],
])('adds missing scrollback and session flags to %s', (command, args) => {
  expect(codexLaunchArgs(command)).toEqual(args);
});

it('sees existing options after an escaped apostrophe in Fish', () => {
  expect(codexLaunchArgs("codex 'it\\'s a prompt' --no-alt-screen", 'fish')).toEqual([
    '--no-daemon',
  ]);
});

it('keeps a backslash literal at the end of a single-quoted Bash argument', () => {
  expect(codexLaunchArgs("codex 'a\\' --remote=unix:///x", 'bash')).toEqual(['--no-alt-screen']);
});

it('ignores flags on the receiving side of a Fish stderr pipe', () => {
  expect(codexLaunchArgs('codex "a | pipe" 2>| sink --no-alt-screen', 'fish')).toEqual([
    '--no-daemon',
    '--no-alt-screen',
  ]);
});

it('creates the Codex inbox for a Fish profile containing a literal backtick', () => {
  const launch = { command: 'PROFILE=a`b codex', shell: 'fish', hasMessageRule: false };
  expect(
    inboxOf(sessionRecord({ id: 'S', cwd: '/r' }), launch, event('codex'), { session_id: 'T' }, {}),
  ).toBeInstanceOf(CodexInbox);
});

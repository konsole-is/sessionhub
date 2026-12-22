import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Like Codex, one native process starts a fresh shell for each hook and writes JSON to stdin.
const { hooks } = JSON.parse(readFileSync(join(process.cwd(), '.codex', 'hooks.json'), 'utf8'));
function hook(event) {
  const { command, timeout } = hooks[event][0].hooks[0];
  const input = JSON.stringify({
    session_id: 'thread',
    hook_event_name: event,
    cwd: process.cwd(),
    prompt: 'Fix it',
  });
  const windows = process.platform === 'win32';
  const shell = windows
    ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '/bin/sh';
  const args = windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command];
  try {
    // The Windows runner can spend over five seconds starting PowerShell and Node.
    execFileSync(shell, args, {
      input,
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: Math.max(10_000, timeout * 1000),
    });
  } catch (cause) {
    throw new Error(`Codex hook ${event} failed`, { cause });
  }
  console.log(`Sent ${event}`);
}

const lines = createInterface({ input: process.stdin });
const modelIndex = process.argv.indexOf('--model');
if (modelIndex !== -1) console.log('Model received:', process.argv[modelIndex + 1]);
hook('SessionStart');
hook('UserPromptSubmit');
lines.on('line', (line) => {
  if (line === 'stop') hook('Stop');
});

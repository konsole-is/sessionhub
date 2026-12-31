import { execFileSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, URL } from 'node:url';

const cli = fileURLToPath(new URL('../../packages/cli/bin/sessionhub.js', import.meta.url));
const lines = createInterface({ input: process.stdin, terminal: false });
const sessionId = process.env.SESSIONHUB_SESSION;
const prompts = [];

function hook(event, fields = {}) {
  return execFileSync(process.execPath, [cli, 'hook', 'claude', event], {
    input: JSON.stringify({
      hook_event_name: event,
      session_id: sessionId,
      cwd: process.cwd(),
      ...fields,
    }),
    timeout: 10000,
  });
}

function submit(prompt) {
  prompts.push(prompt);
  writeFileSync(
    join(process.env.SESSIONHUB_STATE_DIR, sessionId + '.prompts'),
    JSON.stringify(prompts),
  );
  hook('UserPromptSubmit', { prompt });
}

if (process.argv[2]) submit(process.argv[2]);
console.log('fake agent ready');
lines.on('line', (line) => {
  if (line === 'stop') {
    hook('Stop');
    writeFileSync(join(process.env.SESSIONHUB_STATE_DIR, sessionId + '.stopped'), '');
    return;
  }
  const request = /^tool (\d+) (.+)$/.exec(line);
  if (!request) {
    if (prompts.length && line.trim()) submit(line);
    return;
  }
  const [, id, tool] = request;
  const toolUse = { tool_use_id: id, tool_name: tool, tool_input: {} };
  hook('PreToolUse', toolUse);
  const answer = hook('PostToolUse', toolUse);
  const file = join(process.env.SESSIONHUB_STATE_DIR, `hook-${sessionId}-${id}`);
  writeFileSync(file + '.tmp', answer);
  renameSync(file + '.tmp', file);
});

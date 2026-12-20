import { execFileSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, URL } from 'node:url';

const cli = fileURLToPath(new URL('../../packages/cli/bin/sessionhub.js', import.meta.url));
const lines = createInterface({ input: process.stdin });
console.log('project agent ready');
lines.on('line', (line) => {
  const request = /^tool (\d+) (.+)$/.exec(line);
  if (!request) return;
  const [, id, tool] = request;
  const input = JSON.stringify({
    hook_event_name: 'PostToolUse',
    tool_name: tool,
    tool_input: {},
    cwd: process.cwd(),
  });
  const answer = execFileSync(process.execPath, [cli, 'hook', 'claude', 'PostToolUse'], {
    input,
    timeout: 5000,
  });
  const file = join(
    process.env.SESSIONHUB_STATE_DIR,
    `hook-${process.env.SESSIONHUB_SESSION}-${id}`,
  );
  writeFileSync(file + '.tmp', answer);
  renameSync(file + '.tmp', file);
});

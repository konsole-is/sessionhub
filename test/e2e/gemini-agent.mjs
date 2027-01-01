import { execSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';

const args = process.argv.slice(2);
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
if (args[0] === 'server') {
  console.log('Status: running\nMode: local\nVersion: 1.6.4\nAuth: ok');
  process.exit(0);
}
if (args[0] === '--version') {
  console.log('1.6.4');
  process.exit(0);
}
if (args[0] === 'login') process.exit(0);
if (!args.includes('--server')) throw new Error('Expected the shared server');

const home = process.env.HOME;
const resume = value('--conversation');
const conversationId = resume ?? 'original';
const transcript = join(home, conversationId + '.jsonl');
const message = value('--prompt-interactive');
if (message) {
  if (!resume || process.env.SESSIONHUB_SESSION) throw new Error('Expected a separate sender');
  const entry = {
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
    content: '<USER_REQUEST>\n' + message + '\n</USER_REQUEST>',
  };
  appendFileSync(transcript, JSON.stringify(entry) + '\n');
  process.exit(0);
}

const run = (command, payload) =>
  execSync(command, { input: JSON.stringify(payload), stdio: ['pipe', 'pipe', 'inherit'] });
const { statusLine } = JSON.parse(value('--settings'));
const hooks = JSON.parse(readFileSync(join(home, '.gemini/config/hooks.json'), 'utf8')).sessionhub;
const hook = (event, payload) =>
  run(hooks[event][0].command, {
    hookEventName: event,
    conversationId,
    rootConversationId: conversationId,
    ...payload,
  });
appendFileSync(transcript, '');
run(statusLine.command, {
  conversation_id: conversationId,
  agent_state: 'idle',
  transcript_path: transcript,
});
if (resume) {
  writeFileSync(join(home, 'resumed'), JSON.stringify([resume, value('--model')]));
} else {
  hook('PreInvocation', { lastUserInput: 'Inspect this folder', invocationNum: 0 });
  while (!existsSync(join(home, 'finish-turn'))) await setTimeout(25);
  hook('Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL', continuationActive: false });
}
for await (const line of createInterface({ input: process.stdin })) {
  writeFileSync(join(home, 'submitted'), line);
  process.exit(0);
}

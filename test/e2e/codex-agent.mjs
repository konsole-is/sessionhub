import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { codexHookTimeout } from '../timeouts.ts';

const transcript = join(process.cwd(), 'rollout.jsonl');
function record(item) {
  const event = {
    timestamp: new Date().toISOString(),
    type: 'event_msg',
    payload: { type: 'item_completed', thread_id: 'thread', turn_id: 'turn', item },
  };
  appendFileSync(transcript, JSON.stringify(event) + '\n');
}

// Like Codex, one native process starts a fresh shell for each hook and writes JSON to stdin.
const { hooks } = JSON.parse(readFileSync(join(process.cwd(), '.codex', 'hooks.json'), 'utf8'));
function hook(event) {
  const { command, timeout } = hooks[event][0].hooks[0];
  const input = JSON.stringify({
    session_id: 'thread',
    transcript_path: transcript,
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
    execFileSync(shell, args, {
      input,
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: Math.max(codexHookTimeout, timeout * 1000),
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
  if (line === 'ask') {
    record({
      type: 'AgentMessage',
      id: 'call',
      delivery: 'async',
      questions: [{ title: 'Where?', options: ['Here', 'There'] }],
    });
  }
  if (line === 'there') {
    const questionItemId = JSON.stringify(['request_user_input_async', 'call', 0]);
    const reply = JSON.stringify([{ questionItemId, answer: 'There' }]);
    const text = `<send_user_message_question_reply>\n${reply}\n</send_user_message_question_reply>`;
    record({ type: 'UserMessage', content: [{ type: 'text', text }] });
  }
  if (line === 'stop') hook('Stop');
});

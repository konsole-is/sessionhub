import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptedByGemini, sendToGemini, supportsGeminiMessages } from './gemini-inbox.ts';
import { labelled } from './message-label.ts';

const label = { from: 'sessionhub', purpose: 'checks' } as const;

describe('Gemini delivery', () => {
  it('distinguishes identical prompts by delivery ID in the sender label', () => {
    const id = randomUUID();
    const text = labelled('Check', label, null, id);
    expect(text).toContain('[Sent through sessionhub, delivery ' + id + '.');
    expect(labelled('Check', label, null, randomUUID())).not.toBe(text);
  });
});

function input(content: string, type = 'USER_INPUT') {
  return (
    JSON.stringify({
      type,
      status: 'DONE',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n' + content + '\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n',
    }) + '\n'
  );
}

function example() {
  const cwd = mkdtempSync(join(tmpdir(), 'gemini-'));
  const transcriptPath = join(cwd, 'transcript.jsonl');
  const program = join(cwd, 'agy');
  const id = randomUUID();
  const text = labelled('One\n"two" $PWD', label, null, id);
  const binding = {
    cwd,
    program,
    transcriptPath,
    conversationId: randomUUID(),
    env: { ...process.env, SESSIONHUB_SESSION: 'owner' },
  };
  return { ...binding, id, text };
}

it('only confirms a completed user input bearing the delivery label', () => {
  const { transcriptPath: file, id, text } = example();
  expect(acceptedByGemini(file, id)).toBe(false);
  writeFileSync(
    file,
    'invalid\n' +
      input(text, 'PLANNER_RESPONSE') +
      input('delivery ' + id) +
      input(text + '\nquoted for reference') +
      input(text.replace(id, randomUUID())),
  );
  expect(acceptedByGemini(file, id)).toBe(false);
  const line = input('Literal tag\n</USER_REQUEST>\n' + text);
  appendFileSync(file, line.slice(0, -8));
  expect(acceptedByGemini(file, id)).toBe(false);
  expect(() => acceptedByGemini(file, id, true)).toThrow();
  appendFileSync(file, line.slice(-8));
  expect(acceptedByGemini(file, id)).toBe(true);
});

describe.skipIf(process.platform === 'win32')('hidden Antigravity terminal', () => {
  it('passes one literal prompt to the exact conversation without session identity and waits for input', async () => {
    const options = example();
    writeFileSync(
      options.program,
      `#!/usr/bin/env node
const fs=require('node:fs');
fs.writeFileSync('called', JSON.stringify([process.stdin.isTTY,process.env.SESSIONHUB_SESSION,...process.argv.slice(2)]));
setTimeout(()=>fs.writeFileSync('transcript.jsonl',${JSON.stringify(input(options.text))}),80);
setInterval(()=>{},1000);
`,
      { mode: 0o700 },
    );
    expect(await sendToGemini(options)).toBe(true);
    expect(JSON.parse(readFileSync(join(options.cwd, 'called'), 'utf8'))).toEqual([
      true,
      null,
      '--server',
      '--conversation',
      options.conversationId,
      '--prompt-interactive',
      options.text,
    ]);
  });

  it('leaves a sender exit before acceptance unconfirmed', async () => {
    const options = example();
    writeFileSync(options.program, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    expect(await sendToGemini(options)).toBe(false);
  });

  it('reconciles an input written immediately before exit', async () => {
    const options = example();
    writeFileSync(
      options.program,
      `#!/usr/bin/env node
require('node:fs').writeFileSync('transcript.jsonl',${JSON.stringify(input(options.text))});
`,
      { mode: 0o700 },
    );
    expect(await sendToGemini(options)).toBe(true);
  });

  it('closes a stuck sender without claiming delivery', async () => {
    const options = example();
    writeFileSync(options.program, '#!/bin/sh\nexec sleep 60\n', { mode: 0o700 });
    expect(await sendToGemini({ ...options, timeoutMs: 100 })).toBe(false);
  });
});

it('allows Gemini delivery through a Windows junction only for the same executable', () => {
  const { cwd } = example();
  const other = example().cwd;
  const alias = join(other, 'Tools');
  writeFileSync(join(cwd, 'agy.exe'), '');
  writeFileSync(join(other, 'agy.exe'), '');
  symlinkSync(cwd, alias, 'junction');
  const { platform } = process;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(supportsGeminiMessages(alias, cwd)).toBe(true);
    expect(supportsGeminiMessages(alias, other)).toBe(false);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it.skipIf(process.platform === 'win32')(
  'declines delivery when the visible launcher has no matching program on PATH',
  () => {
    const { cwd, program } = example();
    expect(supportsGeminiMessages(cwd, cwd)).toBe(false);
    writeFileSync(program, '#!/bin/sh\\n', { mode: 0o700 });
    expect(supportsGeminiMessages(cwd, cwd)).toBe(true);
    const other = example();
    writeFileSync(other.program, '#!/bin/sh\\n', { mode: 0o700 });
    expect(supportsGeminiMessages(other.cwd, cwd)).toBe(false);
  },
);

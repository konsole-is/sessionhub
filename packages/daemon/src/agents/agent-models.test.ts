import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { writeProgram } from '../../test/fake-program.ts';
import { listAgentModels } from './agent-models.ts';

/** Put a test CLI on PATH that answers one JSON message at a time. */
function withAgent(agent: string, handler: string) {
  const home = mkdtempSync(join(tmpdir(), 'models-'));
  const script = join(home, agent + '.cjs');
  writeFileSync(
    script,
    `#!/usr/bin/env node
    const reply = (value) => console.log(JSON.stringify(value));
    const args = process.argv.slice(2);
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const msg = JSON.parse(line);
      ${handler}
    });`,
    { mode: 0o755 },
  );
  if (process.platform === 'win32')
    writeFileSync(join(home, agent + '.cmd'), '@node "%~dp0' + agent + '.cjs" %*\r\n');
  else
    writeFileSync(join(home, agent), `#!/bin/sh\nexec node "$HOME/${agent}.cjs" "$@"\n`, {
      mode: 0o755,
    });
  return { ...process.env, HOME: home, PATH: home + delimiter + process.env.PATH };
}

it('reads Claude aliases at initialization without a prompt or a duplicate default', async () => {
  const env = withAgent(
    'claude',
    `
    if (msg.type !== 'control_request' || msg.request.subtype !== 'initialize'
        || !args.includes('--safe-mode') || !args.includes('--no-session-persistence')) process.exit(1);
    reply({type:'control_response', response:{subtype:'success', request_id:msg.request_id, response:{models:[
      {value:'default',displayName:'Default'}, {value:'opus',displayName:'Opus'},
      {value:'--bad',displayName:'Bad'}, {value:'opus',displayName:'Duplicate'}
    ]}}});
  `,
  );
  expect(await listAgentModels('claude', env)).toEqual([{ value: 'opus', label: 'Opus' }]);
});

it('lists visible Codex models across pages and ignores notifications', async () => {
  const env = withAgent(
    'codex',
    `
    if (args[0] !== 'app-server') process.exit(1);
    const id = msg.id;
    if (msg.method === 'initialize') return reply({id,result:{}});
    if (msg.method === 'initialized') return;
    if (msg.method !== 'model/list' || msg.params.includeHidden) process.exit(1);
    reply({method:'notice'});
    if (msg.params.cursor === 'next') return reply({id,result:{data:[{model:'b',displayName:'B'}], nextCursor:null}});
    reply({id,result:{data:[{id:'other',model:'a',displayName:'A'}, {model:'c',hidden:true,displayName:'C'}], nextCursor:'next'}});
  `,
  );
  expect(await listAgentModels('codex', env)).toEqual([
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ]);
});

it('rejects unknown agents without running a user command', async () => {
  await expect(listAgentModels('other', {})).rejects.toMatchObject({ code: 'invalid' });
});

it('fails when the CLI does not return a usable list', async () => {
  const env = withAgent('codex', 'reply({id:msg.id,result:{data:[]}})');
  await expect(listAgentModels('codex', env)).rejects.toMatchObject({ code: 'unavailable' });
});

it('stops waiting for an unresponsive agent', async () => {
  const env = withAgent('claude', 'setInterval(() => {}, 1000)');
  await expect(listAgentModels('claude', env, { timeout: 100 })).rejects.toThrow('timed out');
});

it.each(['PATH=/opt/work/bin:$PATH codex', 'codex --remote=unix:///x', 'codex --profile work'])(
  'skips local model discovery for %s',
  async (command) => {
    const env = withAgent(
      'codex',
      `
      if (msg.method === 'initialize') reply({id:msg.id,result:{}});
      if (msg.method === 'model/list') reply({id:msg.id,result:{data:[{model:'local',displayName:'Local'}]}});
    `,
    );
    await expect(listAgentModels('codex', env, { command })).rejects.toMatchObject({
      code: 'unavailable',
    });
  },
);

function withAgy(script: string) {
  const home = mkdtempSync(join(tmpdir(), 'models-'));
  writeProgram(home, 'agy', script);
  return { ...process.env, HOME: home, PATH: home + delimiter + process.env.PATH };
}

it('reads distinct Gemini model IDs and labels from agy models outside the repository', async () => {
  const env = withAgy(`
    test "$*" = models && test . -ef "$HOME" || exit 1
    printf 'Loading…\\nother\\tOther\\ngemini-pro\\tGemini Pro\\ngemini-fast\\tFast\\ngemini-pro\\tDuplicate\\n'
  `);
  expect(await listAgentModels('gemini', env)).toEqual([
    { value: 'gemini-pro', label: 'Gemini Pro' },
    { value: 'gemini-fast', label: 'Fast' },
  ]);
});

it('reads space-padded Gemini labels alongside tab-separated rows', async () => {
  const env = withAgy(
    `printf 'gemini-pro    Gemini Pro (High)  \\r\\ngemini-fast\\t Fast Model\\ngemini-pro  Duplicate\\n'`,
  );
  expect(await listAgentModels('gemini', env)).toEqual([
    { value: 'gemini-pro', label: 'Gemini Pro (High)' },
    { value: 'gemini-fast', label: 'Fast Model' },
  ]);
});

it.each(['exit 1', 'echo Loading…', "printf 'gemini-a\\tA\\n'; exit 1"])(
  'reports unavailable when agy models fails (%s)',
  async (script) => {
    await expect(listAgentModels('gemini', withAgy(script))).rejects.toMatchObject({
      code: 'unavailable',
    });
  },
);

it.skipIf(process.platform === 'win32')(
  'allows retry when agy models ignores SIGTERM',
  async () => {
    const env = withAgy("trap '' TERM; exec sleep 3");
    await expect(listAgentModels('gemini', env, { timeout: 250 })).rejects.toMatchObject({
      code: 'unavailable',
    });
    writeProgram(env.HOME, 'agy', 'echo "gemini-pro  Pro"');
    await expect(listAgentModels('gemini', env)).resolves.toEqual([
      { value: 'gemini-pro', label: 'Pro' },
    ]);
  },
  2000,
);

it('skips model discovery for a custom Gemini command', async () => {
  await expect(
    listAgentModels('gemini', withAgy("printf 'gemini-a\\tA\\n'"), { command: 'gemini' }),
  ).rejects.toMatchObject({ code: 'unavailable' });
});

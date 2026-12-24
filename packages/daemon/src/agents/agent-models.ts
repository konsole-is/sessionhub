import { homedir } from 'node:os';
import { z } from 'zod';
import {
  DEFAULT_AGENTS,
  FrameDecoder,
  VERSION,
  claudeCommand,
  codexCommand,
  fillTemplate,
  modelNameSchema,
  RpcError,
  type ResultOf,
} from '@sessionhub/protocol';
import { literalFolder } from '../config.ts';
import { commandFor, run } from '../processes/command.ts';
import { spawnTree, stopTree } from '../processes/stop-tree.ts';
import { childEnv } from '../sessions/child-process.ts';

const claudeArgs = [
  '--safe-mode',
  '--setting-sources',
  'user',
  '--strict-mcp-config',
  '--no-session-persistence',
  '-p',
  '--verbose',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
];

const claudeResponse = z.object({
  type: z.literal('control_response'),
  response: z.object({
    request_id: z.literal('models'),
    response: z.object({
      models: z.array(z.object({ value: z.string(), displayName: z.string() })),
    }),
  }),
});

const codexResponse = z.object({ id: z.number(), result: z.unknown().optional() });
const codexPage = z.object({
  data: z.array(
    z.object({ model: z.string(), displayName: z.string(), hidden: z.boolean().optional() }),
  ),
  nextCursor: z.string().nullish(),
});

const localFlags = new Set([
  '--dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--no-alt-screen',
  '--no-daemon',
  '--verbose',
]);

/** List the choices from the installed CLI. An unavailable or incompatible CLI rejects the lookup. */
export async function listAgentModels(
  agent: string,
  env: NodeJS.ProcessEnv,
  {
    command = agent === 'gemini' ? DEFAULT_AGENTS.gemini!.command : agent,
    shell,
    timeout = 10000,
  }: { command?: string; shell?: string; timeout?: number } = {},
): Promise<ResultOf<'agents.models'>> {
  const models = new Map<string, string>();
  const add = (value: string, label: string) => {
    const name = modelNameSchema.safeParse(value);
    if (name.success && !models.has(name.data)) models.set(name.data, label.trim() || name.data);
  };
  if (agent === 'gemini') {
    if (command !== DEFAULT_AGENTS.gemini!.command)
      throw new RpcError('Cannot determine the model source outside a session.', 'unavailable');
    const { stdout } = await run('agy', ['models'], {
      cwd: env.HOME || homedir(),
      env: childEnv(env),
      timeout,
      killSignal: 'SIGKILL',
    }).catch(() => {
      throw new RpcError('Could not load models from Antigravity.', 'unavailable');
    });
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^[ \t]*(gemini-\S+)[ \t]+(\S.*)$/.exec(line);
      if (match) add(match[1]!, match[2]!);
    }
    if (!models.size) throw new RpcError('Antigravity listed no Gemini models.', 'unavailable');
    return Array.from(models, ([value, label]) => ({ value, label }));
  }
  if (agent !== 'claude' && agent !== 'codex')
    throw new RpcError('Unknown model provider', 'invalid');

  const parse = agent === 'codex' ? codexCommand : claudeCommand;
  const { program, home, programAt, argumentsAt } = parse(command, shell);
  const executable =
    program &&
    (/^(claude|codex)(\.exe|\.cmd)?$/i.test(program) ? program : literalFolder(program, env.HOME));
  if (!executable) throw new RpcError('Cannot locate the agent outside a session.', 'unavailable');
  const variable = agent === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
  const prefix = fillTemplate(command.slice(0, programAt), {});
  if (prefix[0] === 'env') prefix.shift();
  const flags = fillTemplate(command.slice(argumentsAt), {});
  if (
    prefix.some((word) => !word.startsWith(variable + '=')) ||
    flags.some((flag) => !localFlags.has(flag))
  )
    throw new RpcError('Cannot determine the model source outside a session.', 'unavailable');
  if (home !== undefined) {
    const dir = home && literalFolder(home, env.HOME);
    if (!dir) throw new RpcError('The agent chooses its folder at launch.', 'unavailable');
    env = { ...env, [variable]: dir };
  }
  const cwd = env.HOME || homedir();
  const args = agent === 'claude' ? claudeArgs : ['app-server', '--listen', 'stdio://'];
  const start = commandFor(executable, args, { cwd, env });
  const child = spawnTree(start.command, start.args, {
    cwd,
    env: childEnv(env),
    stdio: ['pipe', 'pipe', 'ignore'],
    ...start.options,
  });
  const input = child.stdin!;
  const output = child.stdout!;
  const send = (request: unknown) => input.write(JSON.stringify(request) + '\n');
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () =>
        reject(new RpcError(`Could not load models from ${agent}.`, 'unavailable'));
      timer = setTimeout(
        () => reject(new RpcError(`Model lookup for ${agent} timed out.`, 'unavailable')),
        timeout,
      );
      child.on('error', fail);
      child.on('close', fail);
      input.on('error', fail);
      output.on('error', fail);

      let id = 1;
      function receive(message: unknown) {
        if (agent === 'claude') {
          const result = claudeResponse.safeParse(message);
          if (!result.success) return;
          for (const { value, displayName } of result.data.response.response.models)
            if (value !== 'default') add(value, displayName);
          return models.size ? resolve() : fail();
        }

        const reply = codexResponse.safeParse(message);
        if (!reply.success || reply.data.id !== id) return;
        if (!reply.data.result) return fail();
        let cursor: string | undefined;
        if (id === 1) {
          send({ method: 'initialized', params: {} });
        } else {
          const page = codexPage.parse(reply.data.result);
          for (const model of page.data) if (!model.hidden) add(model.model, model.displayName);
          if (!page.nextCursor) return models.size ? resolve() : fail();
          cursor = page.nextCursor;
        }
        send({ id: ++id, method: 'model/list', params: { includeHidden: false, cursor } });
      }

      const decoder = new FrameDecoder();
      let size = 0;
      output.setEncoding('utf8');
      output.on('data', (chunk: string) => {
        size += chunk.length;
        if (size > 2_000_000) return fail();
        try {
          for (const message of decoder.push(chunk)) receive(message);
        } catch {
          fail();
        }
      });
      if (agent === 'claude') {
        send({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } });
        input.end();
      } else {
        send({
          method: 'initialize',
          id,
          params: { clientInfo: { name: 'sessionhub', title: 'Sessionhub', version: VERSION } },
        });
      }
    });
    return Array.from(models, ([value, label]) => ({ value, label }));
  } finally {
    clearTimeout(timer);
    input.destroy();
    output.destroy();
    stopTree(child);
  }
}

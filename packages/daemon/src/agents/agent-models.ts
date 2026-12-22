import { homedir } from 'node:os';
import { z } from 'zod';
import {
  FrameDecoder,
  VERSION,
  modelNameSchema,
  RpcError,
  type ResultOf,
} from '@sessionhub/protocol';
import { commandFor } from '../processes/command.ts';
import { spawnTree, stopTree } from '../processes/stop-tree.ts';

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

/** List the choices from the installed CLI. An unavailable or incompatible CLI rejects the lookup. */
export async function listAgentModels(
  agent: string,
  env: NodeJS.ProcessEnv,
  timeout = 10000,
): Promise<ResultOf<'agents.models'>> {
  if (agent !== 'claude' && agent !== 'codex')
    throw new RpcError('Unknown model provider', 'invalid');

  const cwd = env.HOME || homedir();
  const args = agent === 'claude' ? claudeArgs : ['app-server', '--listen', 'stdio://'];
  const start = commandFor(agent, args, { cwd, env });
  const child = spawnTree(start.command, start.args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    ...start.options,
  });
  const input = child.stdin!;
  const output = child.stdout!;
  const models = new Map<string, string>();
  const add = (value: string, label: string) => {
    const name = modelNameSchema.safeParse(value);
    if (name.success && !models.has(name.data)) models.set(name.data, label.trim() || name.data);
  };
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

import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { hookCommand } from './commands/hook.ts';
import { mcpCommand } from './commands/mcp.ts';
import { cliCommand, ensureDaemon, spawnDaemon, waitForDaemon } from './daemon-control.ts';

const usage = `sessionhub: one window for every agent session

Usage:
  sessionhub open [folder] [--agent <name>] [--prompt <text>] [--title <text>]
  sessionhub status
  sessionhub install [--config-dir <folder>]
  sessionhub daemon start|stop|status|run
  sessionhub hook <agent> <event>     (run by agent hooks)
  sessionhub mcp                      (run by agents as an MCP server)
`;

async function withDaemon<T>(
  work: (client: Awaited<ReturnType<typeof ensureDaemon>>) => Promise<T>,
): Promise<T> {
  const client = await ensureDaemon();
  try {
    return await work(client);
  } finally {
    client.close();
  }
}

async function daemonCommand(action: string | undefined): Promise<number> {
  const paths = resolvePaths();
  switch (action) {
    case 'run':
      process.env.SESSIONHUB_CLI ??= cliCommand();
      await import('@sessionhub/daemon/main');
      await new Promise(() => {});
      return 0;
    case 'start':
      try {
        (await connectToDaemon(paths.socket, 800)).close();
        process.stdout.write('The daemon already runs.\n');
        return 0;
      } catch {
        spawnDaemon(paths);
        (await waitForDaemon(paths)).close();
        process.stdout.write('Started the daemon.\n');
        return 0;
      }
    case 'stop':
      try {
        const client = await connectToDaemon(paths.socket, 800);
        await client.request('daemon.stop', {});
        client.close();
        process.stdout.write('Stopped the daemon. Its sessions stopped with it.\n');
      } catch {
        process.stdout.write('The daemon does not run.\n');
      }
      return 0;
    case 'status':
      try {
        const client = await connectToDaemon(paths.socket, 800);
        const { version, pid } = await client.request('hello', { client: 'cli' });
        client.close();
        process.stdout.write(
          `The daemon ${version} runs with process id ${pid} on ${paths.socket}.\n`,
        );
        return 0;
      } catch {
        process.stdout.write('The daemon does not run.\n');
        return 1;
      }
    default:
      process.stderr.write(usage);
      return 2;
  }
}

/** Runs one CLI command and returns its exit code. An error prints one line and exits 1. */
export async function main(argv: string[]): Promise<number> {
  try {
    return await run(argv);
  } catch (error) {
    process.stderr.write(`sessionhub: ${(error as Error).message}\n`);
    return 1;
  }
}

async function run(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'hook':
      return hookCommand(rest[0] ?? 'claude', rest[1] ?? 'unknown');
    case 'mcp':
      return mcpCommand();
    case 'daemon':
      return daemonCommand(rest[0]);
    case 'open': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          agent: { type: 'string' },
          prompt: { type: 'string' },
          title: { type: 'string' },
        },
      });
      const session = await withDaemon((client) =>
        client.request('sessions.create', {
          cwd: resolve(positionals[0] ?? process.cwd()),
          ...(values.agent ? { agent: values.agent } : {}),
          ...(values.prompt ? { prompt: values.prompt } : {}),
          ...(values.title ? { title: values.title } : {}),
        }),
      );
      process.stdout.write(`Started "${session.title}" in ${session.cwd}.\n`);
      return 0;
    }
    case 'status': {
      const sessions = await withDaemon((client) => client.request('sessions.list', {}));
      const live = sessions.filter((session) => session.state !== 'archived');
      if (live.length === 0) process.stdout.write('No sessions.\n');
      for (const session of live) {
        const flags = [session.outside ? 'outside' : '', session.needsReopen ? 'reopen' : '']
          .filter(Boolean)
          .join(', ');
        process.stdout.write(
          `${session.state.padEnd(10)} ${session.title}  ${session.cwd}${flags ? `  (${flags})` : ''}\n`,
        );
      }
      return 0;
    }
    case 'install': {
      const { values } = parseArgs({ args: rest, options: { 'config-dir': { type: 'string' } } });
      const configDir = values['config-dir'] ?? process.env.CLAUDE_CONFIG_DIR ?? '~/.claude';
      const status = await withDaemon((client) => client.request('install.run', { configDir }));
      process.stdout.write(
        `Installed into ${status.configDir}: hooks ${status.hooks ? 'yes' : 'no'}, MCP server ${status.mcp ? 'yes' : 'no'}.\n`,
      );
      return status.hooks && status.mcp ? 0 : 1;
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(usage);
      return 0;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${usage}`);
      return 2;
  }
}

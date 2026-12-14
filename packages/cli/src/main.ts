import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { cliCommand, ensureDaemon, startDaemon } from './daemon-control.ts';

// The hook and MCP commands load their modules on demand: an agent runs the hook on
// every event, and it must not wait for the MCP SDK to load.

const usage = `sessionhub: one window for every agent session

Usage:
  sessionhub open [folder] [--agent <name>] [--prompt <text>] [--title <text>]
  sessionhub status
  sessionhub install [--config-dir <folder>]
  sessionhub uninstall [--config-dir <folder>]
  sessionhub daemon start|stop|status|run
  sessionhub hook <agent> <event>     (run by agent hooks)
  sessionhub mcp                      (run by agents as an MCP server)
`;

/** The --config-dir of `args`, or $CLAUDE_CONFIG_DIR, or ~/.claude. */
function configDirArg(args: string[]): string {
  const { values } = parseArgs({ args, options: { 'config-dir': { type: 'string' } } });
  // The daemon runs in another folder, so a relative path is resolved here.
  const given = values['config-dir'] ?? process.env.CLAUDE_CONFIG_DIR;
  return given && !given.startsWith('~') ? resolve(given) : (given ?? '~/.claude');
}

/** Runs `work` on a connection to the daemon. Each request fails after `timeoutMs`. */
async function withDaemon<T>(
  work: (client: RpcClient) => Promise<T>,
  timeoutMs = 30_000,
): Promise<T> {
  const client = await ensureDaemon(undefined, undefined, { timeoutMs });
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
      process.env.SESSIONHUB_CLI_COMMAND = JSON.stringify(cliCommand());
      await import('@sessionhub/daemon/main');
      await new Promise(() => {});
      return 0;
    case 'start':
      try {
        (await connectToDaemon(paths.socket, 800)).close();
        process.stdout.write('The daemon already runs.\n');
        return 0;
      } catch {
        (await startDaemon(paths)).close();
        process.stdout.write('Started the daemon.\n');
        return 0;
      }
    case 'stop': {
      let client: RpcClient;
      try {
        client = await connectToDaemon(paths.socket, 800, { timeoutMs: 5000 });
      } catch {
        process.stdout.write('The daemon does not run.\n');
        return 0;
      }
      // The daemon can end before its answer arrives.
      await client.request('daemon.stop', {}).catch(() => {});
      client.close();
      if (!(await stopsAnswering(paths.socket, 10_000))) {
        process.stderr.write('The daemon did not stop.\n');
        return 1;
      }
      process.stdout.write('Stopped the daemon. Its sessions stopped with it.\n');
      return 0;
    }
    case 'status':
      try {
        const client = await connectToDaemon(paths.socket, 800, { timeoutMs: 5000 });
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

/** Whether the daemon on `socket` stops answering within `timeoutMs`. */
async function stopsAnswering(socket: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      (await connectToDaemon(socket, 500)).close();
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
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
    case 'hook': {
      const { hookCommand } = await import('./commands/hook.ts');
      return hookCommand(rest[0] ?? 'claude', rest[1] ?? 'unknown');
    }
    case 'mcp': {
      const { mcpCommand } = await import('./commands/mcp.ts');
      return mcpCommand();
    }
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
      const configDir = configDirArg(rest);
      // The install runs up to three `claude mcp` commands, each with a 30 s limit.
      const status = await withDaemon(
        (client) => client.request('install.run', { configDir }),
        120_000,
      );
      process.stdout.write(
        `Installed into ${status.configDir}: hooks ${status.hooks ? 'yes' : 'no'}, MCP server ${status.mcp ? 'yes' : 'no'}.\n`,
      );
      return status.hooks && status.mcp ? 0 : 1;
    }
    case 'uninstall': {
      const configDir = configDirArg(rest);
      const { uninstall, mcpRemoveCommand } = await import('@sessionhub/daemon/install');
      const result = await uninstall(configDir);
      if (!result.found) {
        process.stderr.write(
          `sessionhub: ${result.configDir} does not exist. Nothing to remove.\n`,
        );
        return 1;
      }
      const removed = [
        result.hooks && 'the hooks',
        result.skill && 'the skill',
        result.mcp && 'the MCP server',
      ].filter(Boolean);
      process.stdout.write(
        removed.length > 0
          ? `Removed from ${result.configDir}: ${removed.join(', ')}.\n`
          : `Nothing ${result.mcpLeftIn ? 'else ' : ''}to remove in ${result.configDir}.\n`,
      );
      if (!result.mcpLeftIn) return 0;
      const reason = result.mcpError ?? 'claude was not found';
      process.stderr.write(
        `sessionhub: ${reason}, so the MCP server is still registered in ${result.mcpLeftIn}. To remove it, run:\n  ${mcpRemoveCommand(result.configDir)}\n`,
      );
      return result.mcpError ? 1 : 0;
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

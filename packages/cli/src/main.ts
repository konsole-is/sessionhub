import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { geminiSignInHint, integrationConfigured, type RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths, type Paths } from '@sessionhub/protocol/node';
import { windowsProcessExit } from '@sessionhub/protocol/windows';
import {
  agentNames,
  chooseInstall,
  codexReminder,
  interactive,
  prepareSession,
} from './commands/setup.ts';
import { cliCommand, ensureDaemon, startDaemon } from './daemon-control.ts';

// The hook and MCP commands load their modules on demand: an agent runs the hook on
// every event, and it must not wait for the MCP SDK to load.

const usage = `sessionhub: one window for every agent session

Usage:
  sessionhub open [folder] [--agent <name>] [--prompt <text>] [--title <text>]
  sessionhub status
  sessionhub install [--agent claude|codex|gemini|both] [--config-dir <folder>] [--status]
  sessionhub uninstall [--agent claude|codex|gemini|both] [--config-dir <folder>]
  sessionhub daemon start|stop|status|run
  sessionhub theme reset              (back to the default look)
  sessionhub hook <agent> <event>     (run by agent hooks)
  sessionhub mcp                      (run by agents as an MCP server)

In a terminal, sessionhub install offers setup for detected agents.
Use --agent both for Claude and Codex.
For scripts, use --agent to avoid a prompt. Noninteractive installs default to Claude.
`;

async function removeClaude(configDir: string): Promise<number> {
  const { uninstall, mcpRemoveCommand } = await import('@sessionhub/daemon/install');
  const result = await uninstall(configDir);
  if (!result.found) {
    process.stderr.write(`sessionhub: ${result.configDir} does not exist. Nothing to remove.\n`);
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

async function setup(command: 'install' | 'uninstall', args: string[]): Promise<number> {
  if (command === 'install' && args[0] === 'codex') args = ['--agent', ...args];
  const { values } = parseArgs({
    args,
    options: {
      agent: { type: 'string' },
      'config-dir': { type: 'string' },
      status: { type: 'boolean' },
    },
  });
  const selected =
    command === 'install' &&
    !values.status &&
    values.agent === undefined &&
    values['config-dir'] === undefined &&
    interactive()
      ? await chooseInstall()
      : (values.agent ?? 'claude');
  if (selected === undefined) return 1;
  if (selected !== 'claude' && selected !== 'codex' && selected !== 'gemini' && selected !== 'both')
    throw new Error('--agent must be claude, codex, gemini or both');
  if (selected === 'both' && values['config-dir'] !== undefined)
    throw new Error('Use CLAUDE_CONFIG_DIR and CODEX_HOME with --agent both');
  if (command === 'uninstall' && values.status)
    throw new Error('Use install --status to check the installation');

  let failed = false;
  const agents = selected === 'both' ? (['claude', 'codex'] as const) : ([selected] as const);
  const homes = {
    claude: process.env.CLAUDE_CONFIG_DIR || '~/.claude',
    codex: process.env.CODEX_HOME || '~/.codex',
    gemini: '~/.gemini/config',
  };
  for (const agent of agents) {
    const given = values['config-dir'] || homes[agent];
    const configDir = given.startsWith('~') ? given : resolve(given);
    try {
      if (command === 'uninstall' && agent === 'claude') {
        if (await removeClaude(configDir)) failed = true;
        continue;
      }
      const params = agent === 'claude' ? { configDir } : { agent, configDir };
      const status = await withDaemon(async (client) => {
        if (values.status || agent !== 'claude') {
          // Older daemons ignore the agent and would write Claude files into another agent’s folder.
          const [current] = await client.request('install.status', params);
          if (!current || (agent !== 'claude' && current.agent !== agent))
            throw new Error('Restart the daemon to use this integration.');
          if (values.status) return current;
          if (agent === 'gemini' && command === 'install') {
            const result = await client.request('install.run', params);
            return {
              ...result,
              auth: current.auth,
              available: current.available,
              loginHome: current.loginHome,
              loginCommand: current.loginCommand,
            };
          }
        }
        return client.request(command === 'install' ? 'install.run' : 'install.remove', params);
      }, 120_000);
      const label = agentNames[agent];
      const action =
        agent === 'claude' && selected !== 'both' && !values.status ? 'Installed into' : label;
      const skills =
        status.skills !== undefined || agent !== 'claude'
          ? `, skills ${status.skills ? 'yes' : 'no'}`
          : '';
      process.stdout.write(
        `${action} ${status.configDir}: hooks ${status.hooks ? 'yes' : 'no'}, MCP server ${status.mcp ? 'yes' : 'no'}${skills}.\n`,
      );
      if (status.problem) {
        process.stderr.write(`${label}: ${status.problem}\n`);
        failed = true;
      }
      if (command === 'install') {
        const hint = geminiSignInHint(status);
        if (hint) process.stdout.write(hint + '\n');
        if (!integrationConfigured(status)) failed = true;
        if (agent === 'codex' && status.hooks) process.stdout.write(codexReminder);
      }
    } catch (error) {
      if (selected !== 'both') throw error;
      process.stderr.write(`${agent}: ${(error as Error).message}\n`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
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
        (await connectToDaemon(paths, 800)).close();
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
        client = await connectToDaemon(paths, 800, { timeoutMs: 5000 });
      } catch {
        process.stdout.write('The daemon does not run.\n');
        return 0;
      }
      let stopped: boolean;
      try {
        // The named pipe closes before SQLite releases its files. Take a handle while
        // the daemon still answers so a later process cannot reuse its id.
        using daemon =
          process.platform === 'win32'
            ? windowsProcessExit((await client.request('hello', { client: 'cli' })).pid)
            : null;
        // The daemon can end before its answer arrives.
        await client.request('daemon.stop', {}).catch(() => {});
        stopped = daemon ? daemon.wait(10_000) : await stopsAnswering(paths, 10_000);
      } finally {
        client.close();
      }
      if (!stopped) {
        process.stderr.write('The daemon did not stop.\n');
        return 1;
      }
      process.stdout.write('Stopped the daemon. Its sessions stopped with it.\n');
      return 0;
    }
    case 'status':
      try {
        const client = await connectToDaemon(paths, 800, { timeoutMs: 5000 });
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

/** Whether the daemon of `paths` stops answering within `timeoutMs`. */
async function stopsAnswering(paths: Paths, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      (await connectToDaemon(paths, 500)).close();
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
    case 'gemini-status': {
      const { geminiStatusCommand } = await import('./commands/gemini-status.ts');
      return geminiStatusCommand(rest[0]);
    }
    case 'hook': {
      const { hookCommand } = await import('./commands/hook.ts');
      return hookCommand(rest[0] ?? 'claude', rest[1] ?? 'unknown');
    }
    case 'mcp': {
      const { mcpCommand } = await import('./commands/mcp.ts');
      const { values } = parseArgs({ args: rest, options: { agent: { type: 'string' } } });
      return mcpCommand(values.agent);
    }
    case 'daemon':
      return daemonCommand(rest[0]);
    case 'theme': {
      if (rest[0] !== 'reset' || rest.length > 1) {
        process.stderr.write(usage);
        return 2;
      }
      const { midnight } = await import('@sessionhub/protocol/themes');
      await withDaemon(async (client) => {
        const config = await client.request('config.get', {});
        const theme = { ...config.theme, use: midnight.id };
        await client.request('config.set', { config: { ...config, theme } });
      });
      process.stdout.write(`sessionhub uses the theme ${midnight.name} again.\n`);
      return 0;
    }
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
      const session = await withDaemon(async (client) => {
        if (interactive() && !(await prepareSession(client, values.agent ?? ''))) return;
        return client.request('sessions.create', {
          cwd: resolve(positionals[0] ?? process.cwd()),
          ...(values.agent ? { agent: values.agent } : {}),
          ...(values.prompt ? { prompt: values.prompt } : {}),
          ...(values.title ? { title: values.title } : {}),
        });
      });
      if (!session) return 1;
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
    case 'install':
    case 'uninstall':
      return setup(command, rest);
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

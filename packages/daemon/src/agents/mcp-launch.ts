import { isDeepStrictEqual } from 'node:util';
import { claudeCommand, codexCommand, fillTemplate } from '@sessionhub/protocol';
import type { CliCommand } from '@sessionhub/protocol/node';
import { literalFolder } from '../config.ts';
import { readRegularFile } from '../fs/regular-file.ts';
import { claudeJsonFile, sessionhubMcpServer } from '../install/claude-install.ts';
import { hasHostedCodex } from '../install/codex-install.ts';

/** Use only the registered CLI. A custom MCP server belongs to the owner. */
function hasClaude(dir: string, cli: CliCommand): boolean {
  const file = readRegularFile(claudeJsonFile(dir), 4 * 1024 * 1024, { followSymlinks: true });
  if (!file || file.truncated) return false;
  const server = JSON.parse(file.bytes.toString('utf8')).mcpServers?.sessionhub;
  if (!server) return false;
  const expected = sessionhubMcpServer(cli);
  return isDeepStrictEqual({ type: 'stdio', env: {}, ...server }, { env: {}, ...expected });
}

function mayProxyLoopback(env: NodeJS.ProcessEnv): boolean {
  const hasProxy = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].some(
    (name) => env[name] || env[name.toLowerCase()],
  );
  if (!hasProxy) return false;
  const exclusions = [env.no_proxy, env.NO_PROXY].filter((value) => value !== undefined);
  return (
    !exclusions.length ||
    exclusions.some(
      (value) => !value.split(',').some((item) => ['*', '127.0.0.1'].includes(item.trim())),
    )
  );
}

interface Launch {
  command: string;
  shell: string;
  env: NodeJS.ProcessEnv;
  cli: CliCommand;
  url: string;
  configDir: string | null;
  model: string;
  prompt: string;
  instructions: string;
}

/** Empty for custom launchers, remote agents and profiles without a matching install. */
export function hostedMcpArgs({
  command,
  shell,
  env,
  cli,
  url,
  configDir,
  model,
  prompt,
  instructions,
}: Launch): string[] {
  if (mayProxyLoopback(env)) return [];
  if (model && model !== ' --model "$SESSIONHUB_MODEL"') return [];
  if (prompt && prompt !== ' "$SESSIONHUB_PROMPT"' && prompt !== ' -- "$SESSIONHUB_PROMPT"')
    return [];
  if (/[;&|<>$`!*?()\n]/.test(command)) return [];
  const codex = codexCommand(command, shell);
  // Claude takes every word following --mcp-config up to the next option.
  if (!codex.matches && !instructions) return [];
  const agent = codex.matches ? codex : claudeCommand(command, shell);
  if (!agent.matches || agent.home === null || agent.argumentsAt === undefined) return [];
  if (
    !agent.program ||
    (!/^(codex|claude)(\.exe)?$/.test(agent.program) && !literalFolder(agent.program))
  )
    return [];
  const prefix = fillTemplate(command.slice(0, agent.argumentsAt), {});
  if (prefix[0] === 'env') prefix.shift();
  if (prefix[0]?.startsWith(codex.matches ? 'CODEX_HOME=' : 'CLAUDE_CONFIG_DIR=')) prefix.shift();
  if (prefix.length !== 1 || prefix[0] !== agent.program) return [];
  const profile = codex.matches ? configDir || env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
  // Only an interactive launch or resume can use a credential for this terminal.
  const args = command.slice(agent.argumentsAt).trim();
  if (args && !(codex.matches ? /^(?:resume [\w-]+|--no-daemon)$/ : /^--resume [\w-]+$/).test(args))
    return [];
  const dir = literalFolder(
    agent.home ?? (profile || (codex.matches ? '~/.codex' : '~/.claude')),
    env.HOME,
  );
  if (!dir) return [];
  try {
    if (codex.matches) {
      if (!hasHostedCodex(dir, cli)) return [];
      return [
        '-c',
        'mcp_servers.sessionhub.enabled=false',
        '-c',
        `mcp_servers.sessionhub_hosted={enabled=true,url="${url}",bearer_token_env_var="SESSIONHUB_MCP_TOKEN",tool_timeout_sec=120}`,
      ];
    }
    if (!hasClaude(dir, cli)) return [];
    const sessionhub = {
      type: 'http',
      url,
      headers: { Authorization: 'Bearer ${SESSIONHUB_MCP_TOKEN}' },
    };
    return ['--mcp-config', JSON.stringify({ mcpServers: { sessionhub } })];
  } catch {
    return [];
  }
}

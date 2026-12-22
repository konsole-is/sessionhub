import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { claudeCommand, codexCommand, fillTemplate } from '@sessionhub/protocol';
import { shellQuote, type CliCommand } from '@sessionhub/protocol/node';
import { literalFolder } from '../config.ts';
import { readRegularFile } from '../fs/regular-file.ts';
import { claudeJsonFile, sessionhubMcpServer } from '../install/claude-install.ts';
import { hasHostedCodex } from '../install/codex-install.ts';
import { makePrivateDir } from '../private-dir.ts';

/** Use only the registered CLI. A custom MCP server belongs to the owner. */
function hasClaude(json: string, cli: CliCommand): boolean {
  const server = JSON.parse(json).mcpServers?.sessionhub;
  if (!server) return false;
  const expected = sessionhubMcpServer(cli);
  return isDeepStrictEqual({ type: 'stdio', env: {}, ...server }, { env: {}, ...expected });
}

export interface HostedLaunch {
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

interface Connection {
  args: string[];
  program: string;
  profile: string;
  profileVariable: string;
  prefix: string;
  argumentsAt: number;
  config: string;
  configSize: number;
  configHash: string;
}

/** Undefined for custom launchers, remote agents and profiles without a matching install. */
function hostedMcpLaunch({
  command,
  shell,
  env,
  cli,
  url,
  configDir,
  model,
  prompt,
  instructions,
}: HostedLaunch): Connection | undefined {
  if (!['sh', 'bash', 'dash', 'zsh'].includes(shell)) return;
  if (model && model !== ' --model "$SESSIONHUB_MODEL"') return;
  if (prompt && prompt !== ' "$SESSIONHUB_PROMPT"' && prompt !== ' -- "$SESSIONHUB_PROMPT"') return;
  if (/[;&|<>$`!*?()\n]/.test(command)) return;
  const codex = codexCommand(command, shell);
  // Claude takes every word following --mcp-config up to the next option.
  if (!codex.matches && !instructions) return;
  const agent = codex.matches ? codex : claudeCommand(command, shell);
  if (!agent.matches || agent.home === null || agent.argumentsAt === undefined) return;
  if (
    !agent.program ||
    (!/^(codex|claude)(\.exe)?$/.test(agent.program) && !literalFolder(agent.program))
  )
    return;
  const prefix = fillTemplate(command.slice(0, agent.argumentsAt), {});
  if (prefix[0] === 'env') prefix.shift();
  const profileVariable = codex.matches ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
  if (prefix[0]?.startsWith(profileVariable + '=')) prefix.shift();
  if (prefix.length !== 1 || prefix[0] !== agent.program) return;
  const profile = codex.matches ? configDir || env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
  // Only an interactive launch or resume can use a credential for this terminal.
  const args = command.slice(agent.argumentsAt).trim();
  if (args && !(codex.matches ? /^(?:resume [\w-]+|--no-daemon)$/ : /^--resume [\w-]+$/).test(args))
    return;
  const dir = literalFolder(
    agent.home ?? (profile || (codex.matches ? '~/.codex' : '~/.claude')),
    env.HOME,
  );
  if (!dir) return;
  try {
    const config = codex.matches ? join(dir, 'config.toml') : claudeJsonFile(dir);
    const file = readRegularFile(config, 4 * 1024 * 1024, { followSymlinks: true });
    if (!file || file.truncated) return;
    const launch = {
      program: agent.program,
      profile: dir,
      profileVariable,
      prefix: command.slice(0, agent.programAt),
      argumentsAt: agent.argumentsAt,
      config,
      configSize: file.bytes.length,
      configHash: createHash('sha256').update(file.bytes).digest('hex'),
    };
    if (codex.matches) {
      if (!hasHostedCodex(file.bytes.toString('utf8'), cli)) return;
      return {
        ...launch,
        args: [
          '-c',
          'mcp_servers.sessionhub.enabled=false',
          '-c',
          `mcp_servers.sessionhub_hosted={enabled=true,url="${url}",bearer_token_env_var="SESSIONHUB_MCP_TOKEN",tool_timeout_sec=120}`,
        ],
      };
    }
    if (!hasClaude(file.bytes.toString('utf8'), cli)) return;
    const sessionhub = {
      type: 'http',
      url,
      headers: { Authorization: 'Bearer ${SESSIONHUB_MCP_TOKEN}' },
    };
    return { ...launch, args: ['--mcp-config', JSON.stringify({ mcpServers: { sessionhub } })] };
  } catch {
    return;
  }
}

const inShell = (path: string) => shellQuote(path.replaceAll('\\', '/'));

function launcher(launch: Connection, token: string, state: string | undefined) {
  const { profileVariable, profile, args } = launch;
  const defaultDir = profileVariable === 'CODEX_HOME' ? '.codex' : '.claude';
  const directory = '"${' + profileVariable + '-$HOME/' + defaultDir + '}"';
  const effective = state ? `"$(/usr/bin/cygpath -am ${directory})"` : directory;
  const mark = state ? `printf mcp >| ${inShell(state)}` : 'printf %s "$$" > "$0.pid"';
  const hash =
    process.platform === 'darwin' ? '/usr/bin/shasum -b -a 256' : '/usr/bin/sha256sum -b';
  // This child sees the exported profile and proxies after the interactive shell's startup.
  // On Unix exec keeps its PID as the process group. Git Bash resets its marker at the prompt.
  return `set +x +v +u +e -C
unset SESSIONHUB_MCP_TOKEN
program=$1
shift
bypasses_proxy() {
  [ -z "$http_proxy$HTTP_PROXY$https_proxy$HTTPS_PROXY$all_proxy$ALL_PROXY" ] && return 0
  for list in "\${no_proxy-\${NO_PROXY-}}" "\${NO_PROXY-\${no_proxy-}}"; do
    case ",$list," in *,127.0.0.1,*|*,\\*,*) ;; *) return 1 ;; esac
  done
}
{
  if /bin/rm -f -- "$0" && [ ${effective} = ${inShell(profile)} ] && bypasses_proxy &&
    [ -f ${inShell(launch.config)} ] &&
    sessionhub_mcp_digest=$(/usr/bin/head -c ${launch.configSize + 1} ${inShell(launch.config)} 2>/dev/null | ${hash} 2>/dev/null) &&
    [ "\${sessionhub_mcp_digest%% *}" = ${launch.configHash} ] && ${mark}; then
    export SESSIONHUB_MCP_TOKEN=${token}
    exec "$program" ${args.map(shellQuote).join(' ')} "$@"
  fi
  exec "$program" "$@"
}
`;
}

function remove(file: string) {
  try {
    rmSync(file, { force: true });
  } catch {
    // A daemon restart retries files that a busy shell still has open.
  }
}

export function removeOldMcpLaunches(dir: string): void {
  let files;
  try {
    files = readdirSync(dir);
  } catch {
    return;
  }
  for (const file of files) if (/^[\da-f-]{36}\.mcp(?:\.pid)?$/.test(file)) remove(join(dir, file));
}

/** Use the original command on failure. Remove the launch file when the terminal closes. */
export function prepareMcpLaunch(
  options: HostedLaunch,
  command: string,
  dir: string,
  terminalId: string,
  state: string | undefined,
) {
  const launch = hostedMcpLaunch(options);
  if (!launch) return;
  const file = join(dir, terminalId + '.mcp');
  const token = randomBytes(32).toString('base64url');
  try {
    makePrivateDir(dir);
    writeFileSync(file, launcher(launch, token, state), { mode: 0o600, flag: 'wx' });
  } catch {
    remove(file);
    return;
  }
  const path = inShell(file);
  const program = `"$(command -v ${shellQuote(launch.program)})"`;
  const jobControl = state ? 'true' : 'case "$-" in *m*) true ;; *) false ;; esac';
  const external = `case ${program} in /*|?:/*) true ;; *) false ;; esac`;
  const run = `${launch.prefix}/bin/sh ${path} ${program}${command.slice(launch.argumentsAt)}`;
  const cleanup = `(code=$?; /bin/rm -f -- ${path} ${path}.pid; exit "$code")`;
  const fallback = `/bin/rm -f -- ${path}; ${command}`;
  const expiry = setTimeout(() => remove(file), 30_000).unref();
  return {
    command: `if [ -r ${path} ] && ${jobControl} && ${external}; then ${run}; ${cleanup}; else ${fallback}; fi`,
    token,
    remove() {
      clearTimeout(expiry);
      remove(file);
      remove(file + '.pid');
    },
    /** On null, deny this request and check again on the next one. */
    matches(group: number | null): boolean | null {
      clearTimeout(expiry);
      if (state) {
        const marker = readRegularFile(state, 4);
        return marker ? marker.bytes.toString() === 'mcp' : null;
      }
      if (group === null) return null;
      return String(group) === readRegularFile(file + '.pid', 16)?.bytes.toString();
    },
  };
}

export type McpLaunch = NonNullable<ReturnType<typeof prepareMcpLaunch>>;

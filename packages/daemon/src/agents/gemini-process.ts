import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { isAgyCheck, isAgyExecutableName } from '@sessionhub/protocol';
import { macProcessArgs } from '@sessionhub/protocol/node';
import { windowsProcessCommand } from '@sessionhub/protocol/windows';

function processArgs(pid: number) {
  if (process.platform === 'darwin') return macProcessArgs(pid);
  if (process.platform === 'win32') {
    const line = windowsProcessCommand(pid)?.trim();
    // Backslashes before a quote can change where a Windows argument ends.
    if (!line || /[\r\n]|\\"/.test(line)) return;
    const word = /((?:[^"\s]+=)?"[^"]*"|[^"\s]+)(?:[ \t]+|$)/y;
    const args: string[] = [];
    while (word.lastIndex < line.length) {
      const match = word.exec(line);
      if (!match) return;
      args.push(match[1]!.replaceAll('"', ''));
    }
    return args;
  }
  const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  if (argv.pop() === '') return argv;
}

/** Compares interpreter invocations without keeping prompt text. Null means unreadable. */
export function interpreterIdentity(pid: number): string | null {
  try {
    const argv = processArgs(pid);
    return argv?.[0] ? hash('sha256', argv.join('\0')) : null;
  } catch {
    return null;
  }
}

/** Looks for --version or --help before -- in the arguments after the program name. */
export function hasCheckOption(args: string[]): boolean {
  for (const option of args) {
    if (option === '--') break;
    if (option === '--version' || option === '--help') return true;
  }
  return false;
}

/** True for a live --version or --help check. Undefined if the arguments are unreadable. */
export function isProfileCheck(pid: number): boolean | undefined {
  try {
    const argv = processArgs(pid);
    if (!argv?.[0]) return;
    return hasCheckOption(argv.slice(1));
  } catch {
    return;
  }
}

/** A shell with unreadable arguments could still be running the terminal's MCP launcher. */
export function mayRunMcpLauncher(pid: number, terminalId: string): boolean {
  const file = terminalId + '.mcp';
  try {
    if (process.platform === 'win32') return windowsProcessCommand(pid)?.includes(file) ?? true;
    const argv = processArgs(pid);
    if (!argv?.[0] || !/^(?:sh|dash|bash)$/.test(basename(argv[0]))) return true;
    return basename(argv[1] ?? '') === file;
  } catch {
    return true;
  }
}

/** A launcher can forward input over a pipe. Require a headless command as well. */
export function isHeadlessClient(pid: number, name: 'claude' | 'codex'): boolean {
  try {
    const argv = processArgs(pid);
    if (!argv?.[0]) return false;
    const start = basename(argv[0]) === name ? 1 : 2;
    if (start === 2 && basename(argv[1] ?? '') !== name) return false;
    if (name === 'codex') return argv[start] === 'exec' || argv[start] === 'e';
    for (const arg of argv.slice(start)) {
      if (arg === '--') break;
      if (arg === '-p' || arg === '--print') return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** A client can keep git cat-file open for repeated object queries. */
export function isGitBatch(pid: number): boolean {
  try {
    const argv = processArgs(pid);
    if (!argv?.includes('cat-file')) return false;
    return argv.some((arg) => /^--batch(?:-check|-command)?(?:=|$)/.test(arg));
  } catch {
    return false;
  }
}

/** Unreadable arguments cannot rule out a client that leaves work on the server. */
export function isGeminiCheck(pid: number): boolean {
  try {
    const argv = processArgs(pid);
    if (!argv?.[0]) return false;
    const program = basename(argv[0]);
    if (isAgyExecutableName(program)) return isAgyCheck(argv, 1);
    return (
      /^(?:sh|bash|dash|zsh|node)$/.test(program) &&
      isAgyExecutableName(basename(argv[1] ?? '')) &&
      isAgyCheck(argv, 2)
    );
  } catch {
    return false;
  }
}

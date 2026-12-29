import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { isAgyCheck, isAgyExecutableName } from '@sessionhub/protocol';
import { macProcessArgs } from '@sessionhub/protocol/node';
import { windowsProcessCommand } from '@sessionhub/protocol/windows';

function processArgs(pid: number) {
  if (process.platform === 'darwin') return macProcessArgs(pid);
  if (process.platform === 'win32') {
    const line = windowsProcessCommand(pid);
    const match = /^(?:"([^"]+)"|([^"\s]+))[ \t]+([^"\r\n]+)$/.exec(line ?? '');
    if (!match) return;
    return [match[1] ?? match[2]!, ...match[3]!.split(/[ \t]+/)];
  }
  const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  if (argv.pop() === '') return argv;
}

/** True for a live --version or --help check. Undefined if the arguments are unreadable. */
export function isProfileCheck(pid: number): boolean | undefined {
  try {
    const argv = processArgs(pid);
    if (!argv?.[0]) return;
    if (argv.includes('--')) return false;
    const option = argv.at(-1);
    return option === '--version' || option === '--help';
  } catch {
    return;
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

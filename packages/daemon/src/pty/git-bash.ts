import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { RpcError } from '@sessionhub/protocol';
import { commandFor } from '../processes/command.ts';

let found: string | undefined;

/**
 * The `bash.exe` of Git for Windows, which every session on Windows runs in. Throws when Git
 * for Windows is not installed.
 */
export function findGitBash(env: NodeJS.ProcessEnv = process.env): string {
  if (found && existsSync(found)) return found;
  const folders = [
    ...gitFolders(env),
    ...[env.ProgramFiles, env['ProgramFiles(x86)']].map((dir) => dir && join(dir, 'Git')),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Git'),
  ];
  for (const folder of folders) {
    // This one sets up PATH and MSYSTEM, and then runs the bash in usr\bin. A Windows
    // computer can also have the bash of WSL, which runs another system.
    const bash = folder && join(folder, 'bin', 'bash.exe');
    if (bash && existsSync(bash) && existsSync(join(folder, 'usr', 'bin', 'bash.exe')))
      return (found = bash);
  }
  throw new RpcError(
    'sessions on Windows run in Git Bash, which sessionhub did not find. Install Git for Windows from https://git-scm.com/download/win',
    'invalid',
  );
}

/** The folders above the programs of the git on PATH, nearest first. */
function gitFolders(env: NodeJS.ProcessEnv): string[] {
  let current: string;
  try {
    const start = commandFor('git', ['--exec-path'], { env });
    const options = {
      env,
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      ...start.options,
    } as const;
    current = normalize(execFileSync(start.command, start.args, options).trim());
  } catch {
    return [];
  }
  const folders: string[] = [];
  for (; dirname(current) !== current; current = dirname(current)) folders.push(current);
  return folders;
}

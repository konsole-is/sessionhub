import { execFileSync } from 'node:child_process';

const MARK = '__sessionhub_path__';

/**
 * The PATH of the user's login shell. An app that starts from the Dock, Finder or a
 * desktop menu gets a short system PATH, without the folders where `claude`, `gh`,
 * `git` and editors live. Null when the shell does not answer within five seconds.
 */
export function loginShellPath(shell = process.env.SHELL || '/bin/sh'): string | null {
  try {
    const output = execFileSync(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = new RegExp(`${MARK}(.*)${MARK}`).exec(output);
    return match?.[1] || null;
  } catch {
    return null;
  }
}

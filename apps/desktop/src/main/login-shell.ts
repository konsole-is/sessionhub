import { spawn } from 'node:child_process';

const MARK = '__sessionhub_path__';

/**
 * The PATH of the user's login shell. An app that starts from the Dock, Finder or a
 * desktop menu gets a short system PATH, without the folders where `claude`, `gh`,
 * `git` and editors live. Resolves to null when the shell fails or prints no PATH
 * within `timeoutMs`. After `timeoutMs`, the shell and what it started are killed.
 */
export function loginShellPath(
  shell = process.env.SHELL || '/bin/sh',
  timeoutMs = 5000,
): Promise<string | null> {
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const path = () => new RegExp(`${MARK}(.*)${MARK}`).exec(output)?.[1] || null;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(path());
    };
    // Its own process group, so that the kill also reaches what the shell's startup
    // files start. An interactive shell ignores SIGTERM, so the kill is SIGKILL.
    const child = spawn(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // It ended in the meantime.
      }
      finish();
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    // A shell whose startup files leave a program running can stay open after it printed
    // the PATH; the timer still kills it then.
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      if (path() !== null) finish();
    });
    child.on('error', finish);
    child.on('close', () => {
      clearTimeout(timer);
      finish();
    });
  });
}

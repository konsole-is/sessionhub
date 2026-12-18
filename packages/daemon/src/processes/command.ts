import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';

/** What to pass to `spawn` or `execFile` to run a program. */
export interface Command {
  command: string;
  args: string[];
  options: { windowsVerbatimArguments?: boolean; windowsHide?: boolean };
}

/** The extensions that Windows runs, in the order that it looks for them. */
const EXTENSIONS = ['.com', '.exe', '.bat', '.cmd'];

/** The program files that a name led to, by the PATH and the name. */
const found = new Map<string, string>();

/**
 * How to start the program `command`, a name on PATH or a path, with `args`. Only Windows
 * changes the command, for two reasons. It looks for a name in the current folder before
 * PATH, so a repository with a `git.exe` in it could run its own program. And only
 * `cmd.exe` can run a batch file, such as the `claude.cmd` and `code.cmd` on PATH. Throws
 * for an argument that a batch file cannot take.
 */
export function commandFor(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Command {
  if (platform !== 'win32') return { command, args, options: {} };
  const file = programFile(command, env);
  // No file can have this name, so the start fails with ENOENT and looks in no folder.
  if (!file) return { command: `${command} <not found>`, args, options: {} };
  if (!/\.(bat|cmd)$/i.test(file)) return { command: file, args, options: {} };
  const line = [escapeMeta(file), ...args.map(batchArgument)].join(' ');
  return {
    command: join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'),
    args: ['/d', '/s', '/c', `"${line}"`],
    options: { windowsVerbatimArguments: true, windowsHide: true },
  };
}

/** The file that the program name or path `command` stands for, or null when there is none. */
function programFile(command: string, env: NodeJS.ProcessEnv): string | null {
  const isFile = (file: string) => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  };
  const names = (file: string) =>
    EXTENSIONS.includes(extname(file).toLowerCase())
      ? [file]
      : EXTENSIONS.map((extension) => file + extension);
  if (/[\\/]/.test(command)) return names(resolve(command)).find(isFile) ?? null;
  // A copy of process.env keeps the case of each name, and Windows writes "Path".
  const path = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '';
  const key = `${path}\0${command}`;
  const known = found.get(key);
  if (known && isFile(known)) return known;
  for (const entry of path.split(';')) {
    const folder = entry.replaceAll('"', '');
    if (!isAbsolute(folder)) continue;
    const file = names(join(folder, command)).find(isFile);
    if (!file) continue;
    found.set(key, file);
    return file;
  }
  return null;
}

const escapeMeta = (text: string) => text.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&');

/**
 * An argument for a batch file. `cmd.exe` reads it twice, once on the command line and once
 * where the batch file passes `%*` on, so each special character is escaped twice.
 */
function batchArgument(text: string): string {
  if (/[\r\n\0]/.test(text)) throw new Error('a batch file cannot take an argument of two lines');
  // The quoting that programs on Windows undo: a backslash counts only before a quote.
  const quoted = `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return escapeMeta(escapeMeta(quoted));
}

/** Runs a program without a shell and resolves with its output. */
export function run(
  command: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    killSignal?: NodeJS.Signals;
    maxBuffer?: number;
  } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const start = commandFor(command, args, options.env);
    const settings = { ...options, windowsHide: true, ...start.options };
    execFile(start.command, start.args, settings, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

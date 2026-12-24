import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { windowsJob } from '@sessionhub/protocol/windows';

/** What to pass to `spawn` or `execFile` to run a program. */
export interface Command {
  command: string;
  args: string[];
  options: { windowsVerbatimArguments?: boolean; windowsHide?: boolean };
}

/** The extensions that Windows runs, in the order that it looks for them. */
const EXTENSIONS = ['.com', '.exe', '.bat', '.cmd'];

/** The program files that a name led to, by the PATH and the name, and when. */
const found = new Map<string, { file: string; at: number }>();
/** An install can put another file earlier on PATH, so a file is looked up again after this time. */
const FOUND_MS = 60_000;

/**
 * How to start the program `command`, a name on PATH or a path, with `args`, in the `env`
 * and `cwd` that it gets. Only Windows changes the command: it looks for a name in the
 * current folder before PATH, so a repository with a `git.exe` in it could run its own
 * program, and only `cmd.exe` can run a batch file, such as the `claude.cmd` and `code.cmd`
 * on PATH. Throws for an argument that a batch file cannot take.
 */
export function commandFor(
  command: string,
  args: string[],
  {
    env = process.env,
    cwd = process.cwd(),
    platform = process.platform,
  }: { env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform } = {},
): Command {
  if (platform !== 'win32') return { command, args, options: {} };
  const file = programFile(command, env, cwd);
  // No file can have this name, so the start fails with ENOENT and looks in no folder.
  if (!file) return { command: `${command} <not found>`, args, options: {} };
  if (!/\.(bat|cmd)$/i.test(file)) return { command: file, args, options: {} };
  const forwards = readFileSync(file, 'latin1').includes('%*');
  const line = [escapeMeta(file), ...args.map((arg) => batchArgument(arg, forwards))].join(' ');
  return {
    command: join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'),
    // A batch file can start a program by its name, as the one of npm starts `node`. Without
    // this variable, `cmd.exe` takes that program from the current folder first.
    args: ['/d', '/s', '/v:off', '/c', `"set NoDefaultCurrentDirectoryInExePath=1&${line}"`],
    options: { windowsVerbatimArguments: true, windowsHide: true },
  };
}

/** The file that the program name or path `command` stands for, or null when there is none. */
function programFile(command: string, env: NodeJS.ProcessEnv, cwd: string): string | null {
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
  if (/[\\/]/.test(command)) return names(resolve(cwd, command)).find(isFile) ?? null;
  // A copy of process.env keeps the case of each name, and Windows writes "Path". Of two
  // such names, Node.js gives the program the first one in sorted order.
  const name = Object.keys(env)
    .sort()
    .find((each) => each.toUpperCase() === 'PATH');
  const path = (name && env[name]) ?? '';
  const key = `${path}\0${command}`;
  const known = found.get(key);
  if (known && Date.now() - known.at < FOUND_MS && isFile(known.file)) return known.file;
  for (const entry of path.split(';')) {
    const folder = entry.replaceAll('"', '');
    if (!isAbsolute(folder)) continue;
    const file = names(join(folder, command)).find(isFile);
    if (!file) continue;
    found.set(key, { file, at: Date.now() });
    return file;
  }
  return null;
}

export class BatchArgumentError extends Error {}

const escapeMeta = (text: string) => text.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&');

/**
 * An argument for a batch file. When the batch file passes `%*` on to another program
 * (`forwards`), `cmd.exe` reads the argument a second time there, so each special character
 * is escaped twice. Another batch file reads `%1` itself and gets it escaped once. A quote
 * in it could then end the argument early and start another program, so it is refused.
 */
function batchArgument(text: string, forwards: boolean): string {
  if (/[\r\n\0]/.test(text))
    throw new BatchArgumentError('a batch file cannot take an argument of two lines');
  // The quoting that programs on Windows undo: a backslash counts only before a quote.
  const quoted = `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  if (forwards) return escapeMeta(escapeMeta(quoted));
  if (text.includes('"'))
    throw new BatchArgumentError('this batch file cannot take an argument with a quote');
  return escapeMeta(quoted);
}

/** Runs a program without a shell and resolves with its output. */
export function run(
  command: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    timeout?: number;
    killSignal?: NodeJS.Signals;
    maxBuffer?: number;
  } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const start = commandFor(command, args, options);
    const { timeout, ...rest } = options;
    const settings = { ...rest, windowsHide: true, ...start.options };
    const job = process.platform === 'win32' ? windowsJob() : null;
    const child = execFile(start.command, start.args, settings, (error, stdout, stderr) => {
      clearTimeout(timer);
      // At the output limit, `execFile` kills only the program itself.
      if (error) job?.end();
      job?.close();
      if (timedOut)
        reject(Object.assign(new Error(`${command} timed out`), { killed: true, stdout, stderr }));
      else if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    if (child.pid) job?.add(child.pid);
    let timedOut = false;
    // With its own timeout, `execFile` reports success when the program ended in time and a
    // helper still holds the output.
    const timer =
      timeout === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill(options.killSignal);
            job?.end();
            child.stdout?.destroy();
            child.stderr?.destroy();
          }, timeout);
  });
}

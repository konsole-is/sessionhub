import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Marks a folder as the temporary folder of a test run, so that a later run may delete it.
 * Folders without it are never deleted, whatever their name.
 */
const MARK = '.sessionhub-test-run';

/** Whether a process with this id runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const removalOptions = { recursive: true, force: true, maxRetries: 3 };

function reportRemovalError(folder: string, error: unknown): void {
  process.stderr.write(`could not delete the test folder ${folder}: ${String(error)}\n`);
}

function remove(folder: string): void {
  try {
    rmSync(folder, removalOptions);
  } catch (error) {
    reportRemovalError(folder, error);
  }
}

/**
 * Gives the test run one folder for temporary files, and deletes it when the run ends,
 * also after Ctrl-C. Tests make folders with mkdtemp and do not delete them, and some hold
 * whole git repositories, so runs without this fill /tmp. The test workers, and the
 * programs that inherit their environment, find the folder through TMPDIR, or through TEMP
 * and TMP on Windows.
 *
 * The folder name stays short: daemon sockets go below it, and macOS allows 104 bytes for
 * a socket path, of which its temporary folder already takes about 48. A folder that a run
 * left when it was killed is deleted by the next run, once no process has its id.
 */
export default function setup(): () => Promise<void> {
  const windows = process.platform === 'win32';
  // Windows can give a short name such as RUNNER~1, which git prints as the long name.
  const base = windows ? realpathSync.native(tmpdir()) : tmpdir();
  for (const name of readdirSync(base)) {
    const match = /^sh-t(\d+)$/.exec(name);
    if (match && !alive(Number(match[1])) && existsSync(join(base, name, MARK)))
      remove(join(base, name));
  }
  const folder = join(base, `sh-t${process.pid}`);
  if (existsSync(join(folder, MARK))) remove(folder);
  mkdirSync(folder, { mode: 0o700 });
  writeFileSync(join(folder, MARK), '');
  const variables: Record<string, string> = windows
    ? // The system configuration of Git for Windows changes the line ends of text files.
      { TEMP: folder, TMP: folder, GIT_CONFIG_NOSYSTEM: '1' }
    : { TMPDIR: folder };
  const before = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
  // Vitest can exit without awaiting teardown after Ctrl-C or SIGTERM.
  const onExit = () => remove(folder);
  process.once('exit', onExit);
  return async () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    // Vitest still needs the event loop to receive worker exits during global teardown.
    try {
      await rm(folder, removalOptions);
    } catch (error) {
      reportRemovalError(folder, error);
    } finally {
      process.off('exit', onExit);
    }
  };
}

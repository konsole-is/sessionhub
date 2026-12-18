import { writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Runs the script `$0` in `sh` with the arguments that the variable FAKE_ARGUMENTS quotes.
 * Git changes arguments on a command line that look like a path, a pattern or a quote.
 */
const RUN_SCRIPT = `
const { spawnSync } = require('node:child_process');
const [script, ...args] = process.argv.slice(2);
const quoted = args.map((arg) => "'" + arg.replaceAll("'", "'\\\\''") + "'").join(' ');
const start = 'eval "set -- $FAKE_ARGUMENTS"; unset FAKE_ARGUMENTS; . "$0"';
const env = { ...process.env, FAKE_ARGUMENTS: quoted };
const { status } = spawnSync('sh', ['-c', start, script], { env, stdio: 'inherit' });
process.exit(status ?? 1);
`;

/**
 * Writes the `sh` script `script` as the program `name` in the folder `bin`. On Windows, a
 * batch file next to it runs the script with the `sh` of Git, which must be on PATH.
 */
export function writeProgram(bin: string, name: string, script: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  if (process.platform !== 'win32') return;
  writeFileSync(join(bin, 'run-script.cjs'), RUN_SCRIPT);
  writeFileSync(
    join(bin, `${name}.cmd`),
    `@"${process.execPath}" "%~dp0run-script.cjs" "%~dp0${name}" %*\r\n`,
  );
}

/** Runs `work` with the folder `bin` first on PATH. */
export async function withFirstOnPath<T>(bin: string, work: () => Promise<T>): Promise<T> {
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    return await work();
  } finally {
    process.env.PATH = path;
  }
}

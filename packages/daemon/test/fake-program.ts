import { writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Writes the `sh` script `script` as the program `name` in the folder `bin`. On Windows, a
 * batch file next to it runs the script with the `sh` of Git, which must be on PATH.
 */
export function writeProgram(bin: string, name: string, script: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  if (process.platform !== 'win32') return;
  // Without these settings, Git changes arguments that look like a path or a pattern.
  const settings = '@set MSYS=noglob\r\n@set MSYS2_ARG_CONV_EXCL=*\r\n';
  writeFileSync(join(bin, `${name}.cmd`), `${settings}@sh "%~dp0${name}" %*\r\n`);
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

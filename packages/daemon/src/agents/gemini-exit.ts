import { rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { resolve } from 'node:path';
import { shellQuote } from '@sessionhub/protocol/node';
import { readRegularFile } from '../fs/regular-file.ts';
import { makePrivateDir } from '../private-dir.ts';

/** The shell stays open after agy exits. Append the suffix to its command and close the watch with the terminal. */
export function watchGeminiExit(dir: string, terminalId: string, onExit: () => void) {
  makePrivateDir(dir);
  const file = resolve(dir, terminalId + '.agy');
  writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  const path = shellQuote(process.platform === 'win32' ? file.replaceAll('\\', '/') : file);
  let observer: FSWatcher;
  const remove = () => {
    try {
      rmSync(file, { force: true });
    } catch (error) {
      process.stderr.write(`Cannot remove the Antigravity exit file. ${error}\n`);
    }
  };
  const read = () => {
    const status = readRegularFile(file, 16)?.bytes.toString().trim();
    if (status !== 'ok' && status !== 'failed') return;
    observer.close();
    result.failed = status === 'failed';
    onExit();
  };
  try {
    observer = watch(file, { persistent: false }, read);
    observer.on('error', (error) => {
      process.stderr.write(`Cannot watch for Antigravity exit. ${error}\n`);
    });
  } catch (error) {
    remove();
    throw error;
  }
  const result = {
    suffix: ` && echo ok >> ${path} || echo failed >> ${path}`,
    failed: false,
    close() {
      observer.close();
      remove();
    },
  };
  return result;
}

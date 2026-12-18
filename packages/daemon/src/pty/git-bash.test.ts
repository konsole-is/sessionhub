import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** A folder that holds the bash programs of a Git for Windows. */
function gitFolder(root: string, ...parts: string[]): string {
  const folder = join(root, ...parts);
  for (const bin of [join(folder, 'bin'), join(folder, 'usr', 'bin')]) {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'bash.exe'), '');
  }
  return join(folder, 'bin', 'bash.exe');
}

const newFolder = () => mkdtempSync(join(tmpdir(), 'sessionhub-bash-'));

/** The module with nothing found yet. */
async function load() {
  vi.resetModules();
  return (await import('./git-bash.ts')).findGitBash;
}

afterEach(() => vi.resetModules());

describe('findGitBash', () => {
  it('finds the Git that is installed for one user, when no git is on PATH', async () => {
    const local = newFolder();
    const bash = gitFolder(local, 'Programs', 'Git');
    expect((await load())({ PATH: '', LOCALAPPDATA: local })).toBe(bash);
  });

  it('prefers the Git that is installed for all users', async () => {
    const [programs, local] = [newFolder(), newFolder()];
    const bash = gitFolder(programs, 'Git');
    gitFolder(local, 'Programs', 'Git');
    expect((await load())({ PATH: '', ProgramFiles: programs, LOCALAPPDATA: local })).toBe(bash);
  });

  it('says where to get Git when it finds none', async () => {
    const find = await load();
    expect(() => find({ PATH: '', ProgramFiles: newFolder() })).toThrow(
      'https://git-scm.com/download/win',
    );
  });

  it.runIf(process.platform === 'win32')('finds the Git of this computer', async () => {
    expect((await load())()).toMatch(/Git\\bin\\bash\.exe$/i);
  });
});

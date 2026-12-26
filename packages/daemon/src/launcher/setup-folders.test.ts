import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConfig, type SetupFolder } from '@sessionhub/protocol';
import { Launcher } from './launcher.ts';
import { setupFolders } from './setup-folders.ts';

/** A home folder with these folders in it. */
function homeWith(...folders: string[]): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-setup-')));
  for (const folder of folders) mkdirSync(join(home, folder), { recursive: true });
  return home;
}

const folders = (home: string, roots: string[]) =>
  setupFolders({ ...defaultConfig(), roots }, home);
const configured = (path: string, repositories: number, added = repositories): SetupFolder => ({
  path,
  configured: true,
  exists: true,
  repositories,
  added,
});
const suggested = (path: string, repositories: number, added = repositories): SetupFolder => ({
  path,
  configured: false,
  exists: true,
  repositories,
  added,
});

describe('setupFolders', () => {
  it('lists the configured folders first, in their order, also a missing and an empty one', async () => {
    const home = homeWith('Documents/shop/.git', 'empty', 'src/api/.git');
    expect(await folders(home, ['~/gone', '~/empty', join(home, 'Documents')])).toEqual([
      { path: '~/gone', configured: true, exists: false, repositories: 0, added: 0 },
      configured('~/empty', 0),
      configured(join(home, 'Documents'), 1),
      suggested('~/src', 1),
    ]);
  });

  it('suggests only common folders that hold a repository', async () => {
    const home = homeWith('dev/a/.git', 'dev/b/.git', 'projects/notes', 'music/c/.git');
    expect(await folders(home, [])).toEqual([suggested('~/dev', 2)]);
  });

  it('finds a common folder below another folder', async () => {
    const home = homeWith('source/repos/shop/.git');
    expect(await folders(home, [])).toEqual([suggested('~/source/repos', 1)]);
  });

  it('does not suggest a folder that a configured one is or holds, also through a link', async () => {
    const home = homeWith('disk/code/a/.git', 'dev/b/.git');
    symlinkSync(join(home, 'disk/code'), join(home, 'code'), 'junction');
    expect(await folders(home, ['~/disk', '~/dev'])).toEqual([
      configured('~/disk', 1),
      configured('~/dev', 1),
    ]);
  });

  it('suggests a folder that holds a configured one', async () => {
    const home = homeWith('work/shop/api/.git', 'work/site/.git');
    expect(await folders(home, ['~/work/shop'])).toEqual([
      configured('~/work/shop', 1),
      suggested('~/work', 2, 1),
    ]);
  });

  it('suggests one real folder once', async () => {
    const home = homeWith('repos/a/.git');
    symlinkSync(join(home, 'repos'), join(home, 'git'), 'junction');
    symlinkSync(join(home, 'repos'), join(home, 'work'), 'junction');
    expect(await folders(home, [])).toEqual([suggested('~/repos', 1)]);
  });

  it('knows a configured folder in another case, on a disk where both names open it', async (context) => {
    const home = homeWith('dev/a/.git');
    if (!existsSync(join(home, 'DEV'))) return context.skip();
    expect(await folders(home, ['~/DEV'])).toEqual([configured('~/DEV', 1)]);
  });

  it('adds a repository of two folders once, as the launcher lists it', async () => {
    const home = homeWith('code/shop/.git', 'code/api/.git');
    expect(await folders(home, ['~/code', '~/code/api'])).toEqual([
      configured('~/code', 2),
      configured('~/code/api', 1, 0),
    ]);
    expect(await folders(home, ['~/code/api'])).toEqual([
      configured('~/code/api', 1),
      suggested('~/code', 2, 1),
    ]);
  });

  it('counts what the launcher lists', async () => {
    const home = homeWith('all/a/.git', 'all/b/deep/c/.git', 'all/b/deep/too/deep/.git');
    symlinkSync(join(home, 'all/a'), join(home, 'all/again'), 'junction');
    const config = { ...defaultConfig(), roots: [join(home, 'all')], scanDepth: 3 };
    const [all] = await setupFolders(config, home);
    expect(all!.repositories).toBe((await new Launcher(() => config).search('')).length);
    expect(all!.repositories).toBe(3);
  });

  it('says that a file is no folder', async () => {
    const home = homeWith('a/.git');
    expect(await folders(home, [import.meta.filename])).toMatchObject([
      { configured: true, exists: false, repositories: 0, added: 0 },
    ]);
  });
});

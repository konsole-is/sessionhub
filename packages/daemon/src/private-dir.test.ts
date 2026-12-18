import { chmodSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../test/platform.ts';
import { resolvePaths } from '@sessionhub/protocol/node';
import { closeOwnFolders, makePrivateDir } from './private-dir.ts';

const mode = (dir: string) => statSync(dir).mode & 0o777;

describe('makePrivateDir', () => {
  it.skipIf(windowsLacks('file modes'))(
    'leaves the mode of a folder that existed, also one named sessionhub',
    () => {
      const dir = join(mkdtempSync(join(tmpdir(), 'sessionhub-dir-')), 'sessionhub');
      mkdirSync(dir);
      chmodSync(dir, 0o755);
      makePrivateDir(dir);
      expect(mode(dir)).toBe(0o755);
    },
  );
});

describe('closeOwnFolders', () => {
  it.skipIf(windowsLacks('file modes'))(
    'closes the default folders and leaves a state folder that the owner chose',
    () => {
      const home = mkdtempSync(join(tmpdir(), 'sessionhub-dir-'));
      const chosen = join(home, 'chosen', 'sessionhub');
      for (const env of [{ HOME: home }, { HOME: home, SESSIONHUB_STATE_DIR: chosen }]) {
        const paths = resolvePaths(env);
        for (const dir of [paths.runtimeDir, paths.stateDir]) {
          mkdirSync(dir, { recursive: true });
          chmodSync(dir, 0o755);
        }
        closeOwnFolders(paths, env);
        expect(mode(paths.runtimeDir)).toBe(0o700);
      }
      expect(mode(join(home, '.local', 'state', 'sessionhub'))).toBe(0o700);
      expect(mode(chosen)).toBe(0o755);

      // Paths that do not come from env: the state folder is still not the default.
      closeOwnFolders(resolvePaths({ HOME: home, SESSIONHUB_STATE_DIR: chosen }), { HOME: home });
      expect(mode(chosen)).toBe(0o755);
    },
  );

  it.skipIf(windowsLacks('file modes'))(
    'leaves a shared runtime folder that the owner chose',
    () => {
      const home = mkdtempSync(join(tmpdir(), 'sessionhub-dir-'));
      const shared = join(home, 'shared');
      mkdirSync(shared);
      chmodSync(shared, 0o755);
      const env = { HOME: home, SESSIONHUB_RUNTIME_DIR: shared };
      closeOwnFolders(resolvePaths(env), env);
      expect(mode(shared)).toBe(0o755);
    },
  );
});

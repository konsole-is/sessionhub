import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sourceArgs } from './start-source.ts';
import { X11_SWITCH } from './x11-setting.ts';

describe('source launches', () => {
  const wayland = { WAYLAND_DISPLAY: 'wayland-0', ELECTRON_CLI_ARGS: '["--trace-warnings"]' };

  it('uses the same switch as the restart fallback and keeps existing flags', () => {
    const args = sourceArgs('linux', wayland, true);
    expect(args).toEqual(['--trace-warnings', X11_SWITCH]);
    expect(
      sourceArgs('linux', { ...wayland, ELECTRON_CLI_ARGS: JSON.stringify(args) }, true),
    ).toEqual(args);
  });

  it('honors native Wayland and leaves other platforms alone', () => {
    expect(sourceArgs('linux', wayland, false)).toEqual(['--trace-warnings']);
    expect(sourceArgs('linux', {}, true)).toEqual([]);
    expect(sourceArgs('win32', wayland, true)).toEqual(['--trace-warnings']);
    expect(sourceArgs('darwin', wayland, true)).toEqual(['--trace-warnings']);
  });

  it.skipIf(process.platform !== 'linux')(
    'replaces the launcher and reads the setting before starting Electron',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'sessionhub-source-'));
      const entry = join(dir, 'electron.mjs');
      writeFileSync(
        entry,
        'console.log(JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }))',
      );
      for (const enabled of [true, false]) {
        writeFileSync(join(dir, 'config.json'), JSON.stringify({ floatingPanelX11: enabled }));
        const child = spawnSync(process.execPath, [join(import.meta.dirname, 'start-source.ts')], {
          env: {
            ...process.env,
            ...wayland,
            SESSIONHUB_CONFIG_DIR: dir,
            ELECTRON_EXEC_PATH: process.execPath,
            ELECTRON_ENTRY: entry,
            NO_SANDBOX: '0',
          },
          encoding: 'utf8',
        });
        expect(child.status, child.stderr).toBe(0);
        expect(JSON.parse(child.stdout)).toEqual({
          pid: child.pid,
          args: enabled ? ['--trace-warnings', X11_SWITCH] : ['--trace-warnings'],
        });
      }
    },
  );
});

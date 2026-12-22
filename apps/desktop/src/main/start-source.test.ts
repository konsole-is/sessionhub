import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { sourceArgs, startSource } from './start-source.ts';
import { X11_SWITCH } from './x11-setting.ts';

const vite = vi.hoisted(() => ({ preview: vi.fn(), createServer: vi.fn() }));
vi.mock('electron-vite', () => vite);

describe('source launches', () => {
  const wayland = { WAYLAND_DISPLAY: 'wayland-0', ELECTRON_CLI_ARGS: '["--trace-warnings"]' };

  it('uses the preview server on Windows even when Node exposes execve', async () => {
    await startSource('win32', { ELECTRON_EXEC_PATH: '/missing/executable' }, false);
    expect(vite.preview).toHaveBeenCalledWith({}, { skipBuild: true });
  });

  it('keeps the development server running for hot reload', async () => {
    await startSource('linux', {}, true);
    expect(vite.createServer).toHaveBeenCalledOnce();
  });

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

  it.each([{ args: ['--ozone-platform=wayland'] }, { args: ['--ozone-platform', 'wayland'] }])(
    'keeps the explicit backend in $args when X11 is enabled',
    ({ args }) => {
      const flags = ['--trace-warnings', ...args];
      const env = { ...wayland, ELECTRON_CLI_ARGS: JSON.stringify(flags) };
      expect(sourceArgs('linux', env, true)).toEqual(flags);
    },
  );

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

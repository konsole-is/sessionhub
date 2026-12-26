import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSetting, readThemeSettings, readZoom, windowBackground } from './settings.ts';

let folder: string;
const write = (text: string) => writeFileSync(join(folder, 'config.json'), text);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'settings-'));
  vi.stubEnv('SESSIONHUB_CONFIG_DIR', folder);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe('the settings that the app reads without the daemon', () => {
  it('open the window in the color of the theme', () => {
    write('{"theme":{"use":"daylight"}}');
    const daylight = windowBackground(readThemeSettings());
    expect(daylight).toMatch(/^#[e-f][0-9a-f][e-f]/);
    write('{"theme":{"use":"midnight"}}');
    expect(windowBackground(readThemeSettings())).toBe('#0e0e10');
  });

  it.each(['', '{"theme":', 'null', '[]', '{"theme":3}'])('survive a file with %j', (text) => {
    write(text);
    expect(windowBackground(readThemeSettings())).toBe('#0e0e10');
    expect(readSetting('panelOnMinimize')).toBe(true);
  });

  it('turn a switch off only for false', () => {
    write('{"panelOnMinimize":false}');
    expect(readSetting('panelOnMinimize')).toBe(false);
    expect(readSetting('floatingPanelX11')).toBe(true);
  });

  it('give the zoom, and 100 for a value that the app cannot use', () => {
    write('{"zoom":125}');
    expect(readZoom()).toBe(125);
    write('{"zoom":5000}');
    expect(readZoom()).toBe(100);
    write('{');
    expect(readZoom()).toBe(100);
  });
});

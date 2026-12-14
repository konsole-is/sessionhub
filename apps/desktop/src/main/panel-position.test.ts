import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { panelPosition, readPanelPosition, savePanelPosition } from './panel-position.ts';

const primary = { x: 0, y: 32, width: 1920, height: 1048 };
const right = { x: 1920, y: 0, width: 2560, height: 1440 };

describe('panelPosition', () => {
  it('opens in the top-left corner of the primary work area when nothing is saved', () => {
    expect(panelPosition(null, primary, [primary, right])).toEqual({ x: 16, y: 48 });
  });

  it('opens where the owner left it', () => {
    expect(panelPosition({ x: 2400, y: 300 }, primary, [primary, right])).toEqual({
      x: 2400,
      y: 300,
    });
  });

  it('goes back to the corner when the saved position is on no screen, as after a monitor is unplugged', () => {
    expect(panelPosition({ x: 2400, y: 300 }, primary, [primary])).toEqual({ x: 16, y: 48 });
  });
});

describe('readPanelPosition and savePanelPosition', () => {
  it('reads back a saved position, also in a folder that did not exist', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'panel-')), 'state', 'panel.json');
    savePanelPosition(file, { x: 40, y: 80 });
    expect(readPanelPosition(file)).toEqual({ x: 40, y: 80 });
  });

  it('reads no position from a missing or broken file', () => {
    const folder = mkdtempSync(join(tmpdir(), 'panel-'));
    expect(readPanelPosition(join(folder, 'missing.json'))).toBeNull();
    writeFileSync(join(folder, 'broken.json'), '{"x": "left"}');
    expect(readPanelPosition(join(folder, 'broken.json'))).toBeNull();
  });
});

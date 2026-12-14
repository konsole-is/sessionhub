import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openAction } from './open-path.ts';

const dir = mkdtempSync(join(tmpdir(), 'sessionhub-open-'));

function file(name: string, mode = 0o644): string {
  const path = join(dir, name);
  writeFileSync(path, 'content');
  chmodSync(path, mode);
  return path;
}

describe('openAction', () => {
  it('opens a document and a folder', () => {
    expect(openAction(file('report.md'))).toBe('open');
    expect(openAction(dir)).toBe('open');
  });

  it('reveals a file with an execute bit instead of running it', () => {
    expect(openAction(file('build', 0o755))).toBe('reveal');
  });

  it('reveals launchers and app bundles, whatever their mode', () => {
    expect(openAction(file('start.desktop'))).toBe('reveal');
    expect(openAction(file('run.COMMAND'))).toBe('reveal');
    expect(openAction(file('setup.sh'))).toBe('reveal');
    const bundle = join(dir, 'Widgets.app');
    mkdirSync(bundle);
    expect(openAction(bundle)).toBe('reveal');
  });

  it('reports a path that does not exist', () => {
    expect(openAction(join(dir, 'gone.txt'))).toBe('missing');
  });
});

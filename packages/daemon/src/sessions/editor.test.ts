import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { launchEditor } from './editor.ts';

it('passes the configured editor a single file argument with spaces and the requested line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'editor-'));
  const file = join(dir, 'design notes.md');
  writeFileSync(
    join(dir, 'record.cjs'),
    "require('node:fs').writeFileSync('args', JSON.stringify(process.argv.slice(2)))",
  );
  await launchEditor(
    `"${process.execPath}" record.cjs -g {file}:{line}`,
    file,
    1,
    dir,
    process.env,
  );
  await vi.waitFor(() => {
    expect(JSON.parse(readFileSync(join(dir, 'args'), 'utf8'))).toEqual(['-g', file + ':1']);
  });
});

it('reports an empty editor command', async () => {
  await expect(launchEditor('', 'README', 1, process.cwd(), process.env)).rejects.toThrow(
    'editor command is empty',
  );
});

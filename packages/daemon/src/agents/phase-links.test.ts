import { win32 } from 'node:path';
import type { Phase } from '@sessionhub/protocol';
import { expect, it } from 'vitest';
import { resolveDriveLinks } from './phase-links.ts';

it('resolves drive-relative phase and step links in the daemon', () => {
  const cwd = 'C:/work/repo';
  const file = (path: string) => ({ kind: 'file' as const, path });
  const phase: Phase = {
    title: 'Review',
    state: 'doing',
    links: [file('c:docs/../plan.md'), file('docs/plan.md')],
    items: [{ title: 'Report', state: 'next', links: [file('D:report.md'), file('D:/plan.md')] }],
  };
  resolveDriveLinks(cwd, [phase]);
  expect(phase.links).toEqual([file('c:\\work\\repo\\plan.md'), file('docs/plan.md')]);
  expect(phase.items?.[0]?.links).toEqual([
    file(win32.resolve(cwd, 'D:report.md')),
    file('D:/plan.md'),
  ]);
});

it('preserves a Unix filename with a drive-like prefix', () => {
  const link = { kind: 'file' as const, path: 'C:plan.md' };
  resolveDriveLinks('/work/repo', [{ title: 'Plan', state: 'doing', links: [link] }]);
  expect(link.path).toBe('C:plan.md');
});

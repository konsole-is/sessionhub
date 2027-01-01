import { win32 } from 'node:path';
import type { Phase } from '@sessionhub/protocol';
import { expect, it } from 'vitest';
import { resolveOverviewLinks, savedCopySuffix } from './phase-links.ts';

it('hides old source links in the overview and leaves the delivery report alone', () => {
  const code = { kind: 'file' as const, path: 'src/app.ts#L42' };
  const spec = { kind: 'file' as const, path: 'docs/api.yaml' };
  const phase: Phase = {
    title: 'API',
    state: 'done',
    items: [{ title: 'Publish', state: 'done', links: [code, spec] }],
  };
  const delivery = { item: 'API', delivered: 'Ready', links: [code] };
  resolveOverviewLinks('/work/repo', [phase], [delivery], [], []);
  expect(phase.items![0]!.links).toEqual([spec]);
  expect(delivery.links).toEqual([code]);
});

it('resolves drive-relative phase and step links in the daemon', () => {
  const cwd = 'C:/work/repo';
  const file = (path: string) => ({ kind: 'file' as const, path });
  const phase: Phase = {
    title: 'Review',
    state: 'doing',
    links: [file('c:docs/../plan.md'), file('docs/plan.md')],
    items: [{ title: 'Report', state: 'next', links: [file('D:report.md'), file('D:/plan.md')] }],
  };
  const delivery = { item: 'Notes', delivered: 'Ready', links: [file('C:notes.md')] };
  resolveOverviewLinks(cwd, [phase], [delivery], [], []);
  expect(delivery.links).toEqual([file(win32.resolve(cwd, 'C:notes.md'))]);
  expect(phase.links).toEqual([file('c:\\work\\repo\\plan.md'), file('docs/plan.md')]);
  expect(phase.items?.[0]?.links).toEqual([
    file(win32.resolve(cwd, 'D:report.md')),
    file('D:/plan.md'),
  ]);
});

it('preserves a Unix filename with a drive-like prefix', () => {
  const link = { kind: 'file' as const, path: 'C:plan.md' };
  resolveOverviewLinks(
    '/work/repo',
    [{ title: 'Plan', state: 'doing', links: [link] }],
    [],
    [],
    [],
  );
  expect(link.path).toBe('C:plan.md');
});

it.each([
  ['C:/Temp', 'c:/temp/PLAN.md', savedCopySuffix('C:\\Temp\\Plan.md')],
  ['C:/Temp', 'C:/Temp/Plan.md', '9a9322d4364b-Plan.md'],
])('opens the saved Windows copy for %s and %s', (cwd, path, suffix) => {
  const phase: Phase = { title: 'Review', state: 'doing', links: [{ kind: 'file', path }] };
  const copy = {
    id: 8,
    sessionId: 'owner',
    kind: 'file' as const,
    savedCopy: true,
    title: 'Plan.md',
    path: 'C:\\saved\\owner-' + suffix,
    url: null,
    pr: null,
    createdAt: 1,
  };
  resolveOverviewLinks(cwd, [phase], [], [copy], [copy.id]);
  expect(phase.links).toEqual([{ kind: 'artifact', artifactId: copy.id }]);
});

it('folds case only for Windows saved copies and keeps folders distinct', () => {
  expect(savedCopySuffix('C:\\Temp\\Plan.md')).toBe(savedCopySuffix('c:/temp/plan.md'));
  expect(savedCopySuffix('C:\\Temp\\Plan.md')).not.toBe(savedCopySuffix('C:\\Other\\Plan.md'));
  expect(savedCopySuffix('/tmp/Plan.md')).not.toBe(savedCopySuffix('/tmp/plan.md'));
});

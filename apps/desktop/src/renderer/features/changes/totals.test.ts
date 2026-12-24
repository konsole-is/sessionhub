import { describe, expect, it } from 'vitest';
import { change, changeFile, diffFile, workspace } from '../../test/changes.ts';
import { lineKind, lineTotals } from './totals.ts';

describe('lineKind', () => {
  it.each([
    'src/restore/retry.ts',
    'internal/restore.go',
    'app/styles/main.css',
    'db/migrations/001_restores.sql',
    'scripts/release.sh',
    'src/docs/DocsPage.tsx',
    'src/latest.ts',
    'src/contest.py',
    'src/testing/Contest.java',
  ])('counts %s as production code', (path) => {
    expect(lineKind(path)).toBe('production');
  });

  it.each([
    'src/restore/retry.test.ts',
    'src/restore/retry.spec.tsx',
    'internal/restore_test.go',
    'spec/models/restore_spec.rb',
    'tests/test_restore.py',
    'pkg/test_restore.py',
    'pkg/conftest.py',
    'src/main/RestoreTest.java',
    'src/RestoreTests.cs',
    'src/test/java/Helpers.java',
    'Widgets.Tests/Helpers.cs',
    'test/fixtures/restore.json',
    'internal/testdata/restore.yaml',
    'src/__snapshots__/list.snap',
    'src/list.test.tsx.snap',
    'e2e/restore.ts',
    'test/fixtures/values.yaml',
  ])('counts %s as a test', (path) => {
    expect(lineKind(path)).toBe('tests');
  });

  it.each([
    'README.md',
    'docs/restores.md',
    'docs/examples/restore.ts',
    'test/README.md',
    'package.json',
    'config/crd.yaml',
    'api/restore.spec.yaml',
    'pnpm-lock.yaml',
    'vitest.config.ts',
    'src/List.stories.tsx',
    '.github/scripts/check.js',
    '.gitignore',
    'Makefile',
    'e2e/playwright.config.ts',
    'tests/Button.stories.tsx',
    'tests/Makefile',
    'tests/.eslintrc.json',
    'test/tsconfig.json',
    'test/tsconfig.build.json',
    'e2e/package.json',
    'tests/pyproject.toml',
    'assets/logo.svg',
  ])('counts %s as other', (path) => {
    expect(lineKind(path)).toBe('other');
  });

  it('counts a file that an agent linked as a test as a test, whatever its path', () => {
    expect(lineKind('src/checks/restore.ts', 'test')).toBe('tests');
  });

  it('counts a generated file as other, whatever its path', () => {
    expect(lineKind('src/api/client.ts', 'generated')).toBe('other');
    expect(lineKind('test/fixtures/client.ts', 'generated')).toBe('other');
  });
});

describe('lineTotals', () => {
  const file = (path: string, additions: number, deletions: number) =>
    diffFile({ path, additions, deletions });

  it('gives the lines and files of each kind, and one total of all files', () => {
    const totals = lineTotals(
      workspace({
        diff: [
          file('retry.ts', 100, 20),
          file('backoff.ts', 30, 0),
          file('retry.test.ts', 80, 5),
          file('README.md', 4, 1),
        ],
        changes: [],
      }),
    );
    expect(totals).toMatchObject({ additions: 214, deletions: 26 });
    expect(totals.kinds).toMatchObject([
      { kind: 'production', files: 2, additions: 130, deletions: 20 },
      { kind: 'tests', files: 1, additions: 80, deletions: 5 },
      { kind: 'other', files: 1, additions: 4, deletions: 1 },
    ]);
  });

  it('takes the role of a file from the change that holds it', () => {
    const totals = lineTotals(
      workspace({
        diff: [file('client.ts', 500, 0), file('checks.ts', 10, 0)],
        changes: [
          change([
            changeFile({ path: 'client.ts', role: 'generated' }),
            changeFile({ path: 'checks.ts', role: 'test' }),
          ]),
        ],
      }),
    );
    expect(totals.kinds.map(({ additions }) => additions)).toEqual([0, 10, 500]);
  });

  it('counts a binary file as other', () => {
    const totals = lineTotals(
      workspace({
        diff: [diffFile({ path: 'src/logo.png', additions: 0, deletions: 0, binary: true })],
        changes: [],
      }),
    );
    expect(totals.kinds.map(({ files }) => files)).toEqual([0, 0, 1]);
  });

  it('counts a file once when it became a symlink, with the lines of both sides', () => {
    const totals = lineTotals(
      workspace({
        diff: [
          diffFile({ path: 'retry.ts', status: 'deleted', additions: 0, deletions: 9 }),
          diffFile({ path: 'retry.ts', status: 'added', additions: 1, deletions: 0 }),
        ],
        changes: [],
      }),
    );
    expect(totals.kinds[0]).toMatchObject({ files: 1, additions: 1, deletions: 9 });
  });

  it('tells how many files the daemon did not count', () => {
    const large = (path: string, additions: number) =>
      diffFile({ path, tooLarge: true, hunks: [], additions, deletions: 0 });
    const uncounted = (diff: ReturnType<typeof large>[]) =>
      lineTotals(workspace({ diff, changes: [] })).uncounted;
    expect(uncounted([large('a.ts', 0), large('b.ts', 600_000)])).toBe(1);
    expect(uncounted([large('b.ts', 600_000)])).toBe(0);
  });

  it('counts the files that the base branch already has', () => {
    const totals = lineTotals(
      workspace({
        diff: [file('retry.ts', 7, 2)],
        changes: [{ ...change([changeFile({ path: 'retry.ts' })]), kind: 'landed' }],
      }),
    );
    expect(totals).toMatchObject({ additions: 7, deletions: 2 });
  });
});

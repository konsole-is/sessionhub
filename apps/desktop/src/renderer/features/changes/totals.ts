import type { DiffFile, FileRole, Workspace } from '@sessionhub/protocol';

export type LineKind = 'production' | 'tests' | 'other';

type Lines = Pick<DiffFile, 'additions' | 'deletions'>;

export interface KindTotal extends Lines {
  kind: LineKind;
  files: number;
}

const prose = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
const data =
  /\.(?:json|jsonc|json5|ya?ml|toml|ini|cfg|conf|env|properties|xml|lock|csv|tsv|svg|patch|pbxproj)$/i;
const support =
  /\.(?:config|stories)\.[^.]+$|^(?:package|composer|deno|[jt]sconfig(?:\..+)?)\.json$|^(?:pyproject|cargo)\.toml$/i;
const testFolder =
  /^(?:tests?|__(?:tests|mocks|fixtures|snapshots)__|testdata|fixtures|e2e|cypress|.+\.tests?)$/i;
const testName =
  /[._-](?:tests?|spec|e2e|cy)\.[^/]+$|^test_.*\.py$|^conftest\.py$|[a-z0-9](?:Tests?|Spec)\.(?:java|kt|scala|groovy|cs|swift|php)$/;

/**
 * What the lines of the file at the path `path` are for. The path has `/` between its parts, on
 * Windows too. The role that the daemon gives the file wins over its path.
 */
export function lineKind(path: string, role?: FileRole): LineKind {
  if (role === 'generated') return 'other';
  if (role === 'test') return 'tests';
  const folders = path.split('/');
  const name = folders.pop()!;
  if (prose.test(name) || /^docs?$/i.test(folders[0] ?? '')) return 'other';
  if (support.test(name) || !name.includes('.')) return 'other';
  if ([...folders, name].some((part) => part.startsWith('.'))) return 'other';
  if (folders.some((folder) => testFolder.test(folder))) return 'tests';
  if (data.test(name)) return 'other';
  return testName.test(name) ? 'tests' : 'production';
}

const sum = (files: Lines[]): Lines => ({
  additions: files.reduce((total, file) => total + file.additions, 0),
  deletions: files.reduce((total, file) => total + file.deletions, 0),
});

const pathsOf = (files: DiffFile[]) => new Set(files.map((file) => file.path));

export interface LineTotals extends Lines {
  /** In a fixed order, also a kind without files. */
  kinds: KindTotal[];
  /** How many files have lines that the totals miss, because the daemon did not count them. */
  uncounted: number;
}

/**
 * The lines that a folder adds and deletes. They include the files that the base branch already
 * has, as the page of a pull request does.
 */
export function lineTotals({ diff, changes }: Workspace): LineTotals {
  const roles = new Map(
    changes.flatMap((change) => change.files.map((file) => [file.path, file.role] as const)),
  );
  // A file that became a symlink, or stopped being one, is in the diff two times.
  const binary = pathsOf(diff.filter((file) => file.binary));
  const byKind = Map.groupBy(diff, ({ path }) =>
    binary.has(path) ? 'other' : lineKind(path, roles.get(path)),
  );
  const kinds = (['production', 'tests', 'other'] as const).map((kind) => {
    const files = byKind.get(kind) ?? [];
    return { kind, files: pathsOf(files).size, ...sum(files) };
  });
  const uncounted = diff.filter(
    (file) => file.tooLarge && !file.binary && file.additions + file.deletions === 0,
  );
  return { ...sum(diff), kinds, uncounted: pathsOf(uncounted).size };
}

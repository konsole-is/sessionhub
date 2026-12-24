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
const support = /\.(?:config|stories)\.[^.]+$/i;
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
  if (folders.some((folder) => testFolder.test(folder))) return 'tests';
  if (data.test(name) || support.test(name)) return 'other';
  if (testName.test(name)) return 'tests';
  const hidden = [...folders, name].some((part) => part.startsWith('.'));
  return hidden || !name.includes('.') ? 'other' : 'production';
}

const sum = (files: Lines[]): Lines => ({
  additions: files.reduce((total, file) => total + file.additions, 0),
  deletions: files.reduce((total, file) => total + file.deletions, 0),
});

/**
 * The lines that a folder adds and deletes: in total, and for each kind in a fixed order. They
 * include the files that the base branch already has, as the page of a pull request does.
 */
export function lineTotals({ diff, changes }: Workspace): Lines & { kinds: KindTotal[] } {
  const roles = new Map(
    changes.flatMap((change) => change.files.map((file) => [file.path, file.role] as const)),
  );
  const byKind = Map.groupBy(diff, (file) =>
    file.binary ? 'other' : lineKind(file.path, roles.get(file.path)),
  );
  const kinds = (['production', 'tests', 'other'] as const).map((kind) => {
    const files = byKind.get(kind) ?? [];
    return { kind, files: files.length, ...sum(files) };
  });
  return { ...sum(diff), kinds };
}

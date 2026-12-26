import { basename, extname, posix } from 'node:path';
import type { DiffFile } from '@sessionhub/protocol';

const lockfiles = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lockb',
  'go.sum',
  'Cargo.lock',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'Gemfile.lock',
  'composer.lock',
  'flake.lock',
]);

const generatedHeader =
  /(Code generated .* DO NOT EDIT|@generated|This file was automatically generated)/i;

export interface Classification {
  role: 'core' | 'generated' | 'mechanical';
  /** The fact that sessionhub checked. Null for core files. */
  reason: string | null;
}

/**
 * The renames that git found in one diff (old path to new path), and which of the paths
 * that `importCandidates` asks for exist before and after the diff.
 */
export interface FileMoves {
  renamed: Map<string, string>;
  before: Set<string>;
  after: Set<string>;
}

export function fileMoves(files: DiffFile[], before: Set<string>, after: Set<string>): FileMoves {
  const renamed = new Map<string, string>();
  for (const file of files) {
    if (file.status === 'renamed' && file.oldPath) renamed.set(file.oldPath, file.path);
  }
  return { renamed, before, after };
}

/**
 * Decides from facts whether a changed file is generated or mechanical. A claim by
 * the agent alone never folds a file: a person must still read it. `moves` must
 * describe the whole diff that holds `file`.
 */
export function classifyFile(
  file: DiffFile,
  head: string | null,
  generatedByAttributes: boolean,
  moves: FileMoves,
): Classification {
  if (lockfiles.has(basename(file.path))) {
    return {
      role: 'generated',
      reason: 'Folded because it is a lockfile that the package manager writes.',
    };
  }
  if (generatedByAttributes) {
    return {
      role: 'generated',
      reason: 'Folded because .gitattributes marks it as linguist-generated.',
    };
  }
  if (head && generatedHeader.test(head.split('\n').slice(0, 5).join('\n'))) {
    return {
      role: 'generated',
      reason: 'Folded because the file header says that a tool generated it.',
    };
  }
  if (
    file.status === 'renamed' &&
    file.hunks.length === 0 &&
    !file.tooLarge &&
    !file.additions &&
    !file.deletions
  ) {
    return {
      role: 'mechanical',
      reason: 'Folded because git reports a rename with no other change.',
    };
  }
  if (isImportRenameOnly(file, moves)) {
    return {
      role: 'mechanical',
      reason:
        'Folded because only relative import paths changed, and each import still names the same file, where it was or where this diff moved it.',
    };
  }
  return { role: 'core', reason: null };
}

type Language = 'python' | 'script';

const scriptExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

const languages: Record<string, Language> = {
  '.py': 'python',
  '.sol': 'script',
  ...Object.fromEntries(scriptExtensions.map((extension) => [extension, 'script' as const])),
};

/** TypeScript resolves an import of `x.js` to `x.ts` too. */
const typescriptSources: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};

function sortedNames(list: string): string {
  return list
    .replace(/[()]/g, '')
    .split(',')
    .map((name) => name.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort()
    .join(',');
}

interface Import {
  /** The kind of statement, such as `import`, `export` or `require`. */
  kind: string;
  /** What the statement binds, in a form that compares equal only for the same names. */
  names: string;
  /** The module as written, when it is relative to the importing file. */
  relativeModule: string | null;
}

/** The import that a line holds, or null when the line is not an import. */
function parseImport(language: Language, text: string): Import | null {
  let match: RegExpMatchArray | null;
  if (language === 'python') {
    if ((match = text.match(/^\s*from\s+(\.*[\w.]*)\s+import\s+([\w\s,()]+?)\s*$/)))
      return {
        kind: 'from',
        names: sortedNames(match[2]!),
        relativeModule: match[1]!.startsWith('.') ? match[1]! : null,
      };
    match = text.match(/^\s*import\s+([\w.\s,]+)$/);
    return match ? { kind: 'import', names: match[1]!, relativeModule: null } : null;
  }
  const relative = (path: string) =>
    path.startsWith('./') || path.startsWith('../') ? path : null;
  if ((match = text.match(/^\s*(import|export)\s+(.+?)\s+from\s+['"]([^'"]+)['"];?\s*$/)))
    return {
      kind: match[1]!,
      names: match[2]!.replace(/\s+/g, ''),
      relativeModule: relative(match[3]!),
    };
  if ((match = text.match(/^\s*import\s+['"]([^'"]+)['"];?\s*$/)))
    return { kind: 'side', names: '', relativeModule: relative(match[1]!) };
  match = text.match(/^\s*(const|let|var)\s+(.+?)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\);?\s*$/);
  return match
    ? {
        kind: `require ${match[1]}`,
        names: match[2]!.replace(/\s+/g, ''),
        relativeModule: relative(match[3]!),
      }
    : null;
}

/**
 * The paths from the repository root that a relative import in `importer` can name, in
 * the order that the import resolves them.
 */
function moduleFiles(language: Language, importer: string, module: string): string[] {
  let base = posix.dirname(importer);
  if (language === 'python') {
    const dots = module.match(/^\.+/)![0].length;
    const name = module.slice(dots);
    for (let level = 1; level < dots; level++) {
      if (base === '.') return [];
      base = posix.dirname(base);
    }
    if (!name) return [];
    const path = posix.join(base, ...name.split('.'));
    return [`${path}.py`, `${path}/__init__.py`];
  }
  const path = posix.join(base, module);
  if (path === '..' || path.startsWith('../')) return [];
  const extension = posix.extname(path);
  if (extension === '.sol' || scriptExtensions.includes(extension)) {
    const stem = path.slice(0, -extension.length);
    return [path, ...(typescriptSources[extension] ?? []).map((source) => stem + source)];
  }
  return [
    path,
    ...scriptExtensions.map((source) => path + source),
    ...scriptExtensions.map((source) => `${path}/index${source}`),
  ];
}

interface ImportLine {
  found: Import;
  /** The paths that the import can name, in the order that it resolves them. */
  files: string[];
}

export function mayChangeImports(file: DiffFile): boolean {
  return (
    Boolean(languages[extname(file.path).toLowerCase()]) &&
    (file.status === 'modified' || file.status === 'renamed') &&
    file.additions > 0 &&
    file.deletions === file.additions
  );
}

/** The relative imports that a file removes and adds, or null when it changes other lines too. */
function importChange(file: DiffFile): { removed: ImportLine[]; added: ImportLine[] } | null {
  const language = languages[extname(file.path).toLowerCase()];
  if (!language || (file.status !== 'renamed' && file.status !== 'modified')) return null;
  const removed: ImportLine[] = [];
  const added: ImportLine[] = [];
  for (const line of file.hunks.flatMap((hunk) => hunk.lines)) {
    if (line.kind === 'ctx') continue;
    const found = parseImport(language, line.text);
    if (!found?.relativeModule) return null;
    const importer = line.kind === 'add' ? file.path : (file.oldPath ?? file.path);
    const files = moduleFiles(language, importer, found.relativeModule);
    if (files.length === 0) return null;
    (line.kind === 'add' ? added : removed).push({ found, files });
  }
  if (removed.length === 0 || removed.length !== added.length) return null;
  return { removed, added };
}

/**
 * The paths whose existence before and after the diff decides whether `file` folds as an
 * import move. Null when it cannot fold as one, so no path needs a look.
 */
export function importCandidates(file: DiffFile): { before: string[]; after: string[] } | null {
  const change = importChange(file);
  if (!change) return null;
  return {
    before: change.removed.flatMap((line) => line.files),
    after: change.added.flatMap((line) => line.files),
  };
}

/**
 * True when the file changes only import lines, and each removed import pairs with one
 * added import of the same kind and bound names that names the same file: where it was,
 * or where a rename that git found in this diff moved it.
 */
function isImportRenameOnly(file: DiffFile, moves: FileMoves): boolean {
  const change = importChange(file);
  if (!change) return false;
  const resolve = (line: ImportLine, existing: Set<string>) => ({
    found: line.found,
    target: line.files.find((path) => existing.has(path)),
  });
  const removed = change.removed.map((line) => resolve(line, moves.before));
  const free = change.added.map((line) => resolve(line, moves.after));
  return removed.every(({ found, target }) => {
    if (target === undefined) return false;
    const index = free.findIndex(
      (candidate) =>
        candidate.target !== undefined &&
        candidate.found.kind === found.kind &&
        candidate.found.names === found.names &&
        (candidate.target === target || candidate.target === moves.renamed.get(target)),
    );
    if (index === -1) return false;
    free.splice(index, 1);
    return true;
  });
}

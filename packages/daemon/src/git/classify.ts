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

/** Where the files of one diff went: renamed (old path to new path), deleted and added. */
export interface FileMoves {
  renamed: Map<string, string>;
  deleted: Set<string>;
  added: Set<string>;
}

export function fileMoves(files: DiffFile[]): FileMoves {
  const moves: FileMoves = { renamed: new Map(), deleted: new Set(), added: new Set() };
  for (const file of files) {
    if (file.status === 'renamed' && file.oldPath) moves.renamed.set(file.oldPath, file.path);
    else if (file.status === 'deleted') moves.deleted.add(file.path);
    else if (file.status === 'added') moves.added.add(file.path);
  }
  return moves;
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
  if (file.status === 'renamed' && file.hunks.length === 0) {
    return {
      role: 'mechanical',
      reason: 'Folded because git reports a rename with no other change.',
    };
  }
  if (
    (file.status === 'renamed' || file.status === 'modified') &&
    isImportRenameOnly(file, moves)
  ) {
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

/** The paths from the repository root that a relative import in `importer` can name. */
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

/** True when an import of one of `before` names the same file as one of `after`, after `moves`. */
function sameFile(before: string[], after: string[], moves: FileMoves): boolean {
  return before.some(
    (path) =>
      after.includes(path) ||
      after.includes(moves.renamed.get(path) ?? '') ||
      (moves.deleted.has(path) && after.some((next) => moves.added.has(next))),
  );
}

/**
 * True when the file changes only import lines, and each removed import pairs with one
 * added import of the same kind and bound names that names the same file: where it was,
 * or where a rename (or a delete and an add) in this diff moved it.
 */
function isImportRenameOnly(file: DiffFile, moves: FileMoves): boolean {
  const language = languages[extname(file.path).toLowerCase()];
  if (!language) return false;
  const removed: Array<{ found: Import; files: string[] }> = [];
  const added: Array<{ found: Import; files: string[] }> = [];
  for (const line of file.hunks.flatMap((hunk) => hunk.lines)) {
    if (line.kind === 'ctx') continue;
    const found = parseImport(language, line.text);
    if (!found?.relativeModule) return false;
    const importer = line.kind === 'add' ? file.path : (file.oldPath ?? file.path);
    const files = moduleFiles(language, importer, found.relativeModule);
    if (files.length === 0) return false;
    (line.kind === 'add' ? added : removed).push({ found, files });
  }
  if (removed.length === 0 || removed.length !== added.length) return false;
  const free = [...added];
  return removed.every((wanted) => {
    const index = free.findIndex(
      (candidate) =>
        candidate.found.kind === wanted.found.kind &&
        candidate.found.names === wanted.found.names &&
        sameFile(wanted.files, candidate.files, moves),
    );
    if (index === -1) return false;
    free.splice(index, 1);
    return true;
  });
}

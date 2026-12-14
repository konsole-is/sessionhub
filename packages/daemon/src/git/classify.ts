import { basename, extname } from 'node:path';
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
 * Decides from facts whether a changed file is generated or mechanical. A claim by
 * the agent alone never folds a file: a person must still read it.
 */
export function classifyFile(
  file: DiffFile,
  head: string | null,
  generatedByAttributes: boolean,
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
  if ((file.status === 'renamed' || file.status === 'modified') && isImportRenameOnly(file)) {
    return {
      role: 'mechanical',
      reason:
        'Folded because only relative import paths changed, and each import keeps its module name and names.',
    };
  }
  return { role: 'core', reason: null };
}

type Language = 'python' | 'script' | 'rust';

const languages: Record<string, Language> = {
  '.py': 'python',
  '.js': 'script',
  '.jsx': 'script',
  '.mjs': 'script',
  '.cjs': 'script',
  '.ts': 'script',
  '.tsx': 'script',
  '.mts': 'script',
  '.cts': 'script',
  '.sol': 'script',
  '.rs': 'rust',
};

/** The name a module path ends with: no extension, no index file. */
function moduleStem(path: string): string {
  const parts = path.split(/[/.:]+/).filter(Boolean);
  if (/\.[cm]?[jt]sx?$|\.sol$/.test(path)) parts.pop();
  if (parts.at(-1) === 'index') parts.pop();
  return parts.at(-1) ?? path;
}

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
  stem: string;
  /** What the statement binds, in a form that compares equal only for the same names. */
  names: string;
  /** True for a path relative to the importing file or to its own crate or package. */
  relative: boolean;
}

/** The import that a line holds, or null when the line is not an import. */
function parseImport(language: Language, text: string): Import | null {
  let match: RegExpMatchArray | null;
  switch (language) {
    case 'python':
      if ((match = text.match(/^\s*from\s+(\.*)([\w.]*)\s+import\s+([\w\s,()]+?)\s*$/)))
        return {
          kind: 'from',
          stem: moduleStem(match[2]!) || '.',
          names: sortedNames(match[3]!),
          relative: match[1] !== '',
        };
      match = text.match(/^\s*import\s+([\w.\s,]+)$/);
      return match ? { kind: 'import', stem: '', names: match[1]!, relative: false } : null;
    case 'script': {
      const relative = (path: string) => path.startsWith('./') || path.startsWith('../');
      if ((match = text.match(/^\s*(import|export)\s+(.+?)\s+from\s+['"]([^'"]+)['"];?\s*$/)))
        return {
          kind: match[1]!,
          stem: moduleStem(match[3]!),
          names: match[2]!.replace(/\s+/g, ''),
          relative: relative(match[3]!),
        };
      if ((match = text.match(/^\s*import\s+['"]([^'"]+)['"];?\s*$/)))
        return {
          kind: 'side',
          stem: moduleStem(match[1]!),
          names: '',
          relative: relative(match[1]!),
        };
      match = text.match(
        /^\s*(const|let|var)\s+(.+?)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\);?\s*$/,
      );
      return match
        ? {
            kind: `require ${match[1]}`,
            stem: moduleStem(match[3]!),
            names: match[2]!.replace(/\s+/g, ''),
            relative: relative(match[3]!),
          }
        : null;
    }
    case 'rust': {
      match = text.match(/^\s*(pub\s+)?use\s+([\w:]+?)(?:::\{([\w\s,]+)\}|\s+as\s+(\w+))?;\s*$/);
      if (!match) return null;
      const path = match[2]!.split('::');
      const grouped = match[3] !== undefined;
      return {
        kind: match[1] ? 'pub use' : 'use',
        stem: (grouped ? path.at(-1) : path.at(-2)) ?? '',
        names: grouped ? sortedNames(match[3]!) : `${path.at(-1)} ${match[4] ?? ''}`,
        relative: ['crate', 'self', 'super'].includes(path[0]!),
      };
    }
  }
}

/**
 * True when the file changes only import lines, and each removed import pairs with one
 * added import of the same kind, module name and bound names, with relative paths on
 * both sides: a file moved inside the project, not another module.
 */
function isImportRenameOnly(file: DiffFile): boolean {
  const language = languages[extname(file.path).toLowerCase()];
  if (!language) return false;
  const removed: Import[] = [];
  const added: Import[] = [];
  for (const line of file.hunks.flatMap((hunk) => hunk.lines)) {
    if (line.kind === 'ctx') continue;
    const found = parseImport(language, line.text);
    if (!found?.relative) return false;
    (line.kind === 'add' ? added : removed).push(found);
  }
  if (removed.length === 0 || removed.length !== added.length) return false;
  const free = [...added];
  return removed.every((wanted) => {
    const index = free.findIndex(
      (candidate) =>
        candidate.kind === wanted.kind &&
        candidate.stem === wanted.stem &&
        candidate.names === wanted.names,
    );
    if (index === -1) return false;
    free.splice(index, 1);
    return true;
  });
}

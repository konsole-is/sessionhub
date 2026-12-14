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
        'Folded because only import lines changed, each removed import paired with an added one of the same name.',
    };
  }
  return { role: 'core', reason: null };
}

type Language = 'go' | 'python' | 'script' | 'rust' | 'jvm';

const languages: Record<string, Language> = {
  '.go': 'go',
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
  '.java': 'jvm',
  '.kt': 'jvm',
  '.scala': 'jvm',
};

/** The name a module path ends with: no extension, no index file, no Go major version. */
function moduleStem(path: string): string {
  const parts = path.split(/[/.:]+/).filter(Boolean);
  const scriptPath = /\.[cm]?[jt]sx?$|\.sol$/.test(path);
  if (scriptPath) parts.pop();
  if (parts.at(-1) === 'index' || /^v\d+$/.test(parts.at(-1) ?? '')) parts.pop();
  return (parts.at(-1) ?? path).toLowerCase();
}

function names(list: string): string[] {
  return list
    .split(/[^\w$]+/)
    .filter((word) => word && word !== 'as' && word !== 'type' && word !== '_')
    .map((word) => word.toLowerCase());
}

/**
 * The module stems and symbols that an import line names, or null when the line is not
 * an import. A bare Go import path counts only inside an `import (` block.
 */
function importNames(language: Language, text: string, inGoBlock: boolean): string[] | null {
  let match: RegExpMatchArray | null;
  switch (language) {
    case 'go':
      match =
        text.match(/^\s*import\s+(?:([\w.]+)\s+)?"([^"]+)"\s*$/) ??
        (inGoBlock ? text.match(/^\s*(?:([\w.]+)\s+)?"([^"]+)"\s*$/) : null);
      return match ? [...names(match[1] ?? ''), moduleStem(match[2]!)] : null;
    case 'python':
      if ((match = text.match(/^\s*from\s+([\w.]+)\s+import\s+\(?([\w\s,]+?)\)?\s*$/)))
        return [moduleStem(match[1]!), ...names(match[2]!)];
      match = text.match(
        /^\s*import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)\s*$/,
      );
      return match
        ? match[1]!.split(',').flatMap((part) => {
            const [module, alias] = part.trim().split(/\s+as\s+/);
            return [moduleStem(module!), ...(alias ? [alias.toLowerCase()] : [])];
          })
        : null;
    case 'script':
      if ((match = text.match(/^\s*(?:import|export)\s+(.+?)\s+from\s+['"]([^'"]+)['"];?\s*$/)))
        return [...names(match[1]!), moduleStem(match[2]!)];
      if ((match = text.match(/^\s*import\s+['"]([^'"]+)['"];?\s*$/)))
        return [moduleStem(match[1]!)];
      match = text.match(
        /^\s*(?:const|let|var)\s+(.+?)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\);?\s*$/,
      );
      return match ? [...names(match[1]!), moduleStem(match[2]!)] : null;
    case 'rust':
      if ((match = text.match(/^\s*(?:pub\s+)?use\s+([\w:]+)::\{([\w\s,]+)\};\s*$/)))
        return names(match[2]!);
      match = text.match(/^\s*(?:pub\s+)?use\s+([\w:]+)(?:\s+as\s+(\w+))?;\s*$/);
      return match ? [moduleStem(match[1]!), ...names(match[2] ?? '')] : null;
    case 'jvm':
      match = text.match(/^\s*import\s+(?:static\s+)?([\w.]+?)(?:\.\*)?;?\s*$/);
      return match ? [moduleStem(match[1]!)] : null;
  }
}

/**
 * True when the file changes only import lines, and each removed import pairs with one
 * added import that names the same module stem or symbol: a path moved, not a new
 * dependency or another module.
 */
function isImportRenameOnly(file: DiffFile): boolean {
  const language = languages[extname(file.path).toLowerCase()];
  if (!language) return false;
  const removed: string[][] = [];
  const added: string[][] = [];
  for (const hunk of file.hunks) {
    let inGoBlock = hunk.context.trim() === 'import (';
    for (const line of hunk.lines) {
      const trimmed = line.text.trim();
      if (line.kind !== 'ctx') {
        const found = importNames(language, line.text, inGoBlock);
        if (!found) return false;
        (line.kind === 'add' ? added : removed).push(found);
      }
      if (trimmed === 'import (') inGoBlock = true;
      else if (trimmed === ')') inGoBlock = false;
    }
  }
  if (removed.length === 0 || removed.length !== added.length) return false;
  const free = [...added];
  return removed.every((wanted) => {
    const index = free.findIndex((candidate) => candidate.some((name) => wanted.includes(name)));
    if (index === -1) return false;
    free.splice(index, 1);
    return true;
  });
}

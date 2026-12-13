import { basename } from 'node:path';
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
        'Folded because only import lines changed, in pairs of one removed and one added line.',
    };
  }
  return { role: 'core', reason: null };
}

const importLine =
  /^\s*(import\b|from\s+\S+\s+import\b|"[\w./-]+"$|[\w.]+\s+"[\w./-]+"$|use\s+[\w:]+;?$|require\()/;

function isImportRenameOnly(file: DiffFile): boolean {
  const changed = file.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.kind !== 'ctx'));
  const added = changed.filter((line) => line.kind === 'add').length;
  // Equal numbers of removed and added lines means a path changed, not a new dependency.
  return (
    changed.length > 0 &&
    added * 2 === changed.length &&
    changed.every((line) => importLine.test(line.text))
  );
}

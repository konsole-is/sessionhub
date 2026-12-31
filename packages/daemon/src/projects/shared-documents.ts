import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { ProjectFile } from '@sessionhub/protocol';
import { readRegularFileAsync } from '../fs/regular-file.ts';

/** The newest version of a document that a project holds. */
export type SharedDocument = Pick<ProjectFile, 'id' | 'version' | 'name' | 'size' | 'digest'>;

/**
 * The files of `paths` that have the name of a shared document and content that no document
 * of that name holds, each with every document of that name. A path that is not a readable
 * regular file, such as a symlink, is left out.
 */
export async function changedDocuments<T extends SharedDocument>(
  paths: Iterable<string>,
  documents: T[],
): Promise<{ path: string; documents: T[] }[]> {
  const changed: { path: string; documents: T[] }[] = [];
  for (const path of paths) {
    const sameName = documents.filter((document) => document.name === basename(path));
    if (sameName.length === 0) continue;
    const longest = Math.max(...sameName.map((document) => document.size));
    const file = await readRegularFileAsync(path, longest).catch(() => null);
    if (!file) continue;
    const digest = createHash('sha256').update(file.bytes).digest('hex');
    if (!file.truncated && sameName.some((document) => document.digest === digest)) continue;
    changed.push({ path, documents: sameName });
  }
  return changed;
}

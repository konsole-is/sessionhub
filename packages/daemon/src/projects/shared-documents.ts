import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { ProjectFile } from '@sessionhub/protocol';
import { readRegularFileAsync } from '../fs/regular-file.ts';

/** The newest version of a document that a project holds. */
export type SharedDocument = Pick<ProjectFile, 'id' | 'version' | 'name' | 'size' | 'digest'>;

const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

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
    const digest = digestOf(file.bytes);
    if (!file.truncated && sameName.some((document) => document.digest === digest)) continue;
    changed.push({ path, documents: sameName });
  }
  return changed;
}

/** The digests that a checkout of the git content `bytes` can have. */
function checkoutDigests(bytes: Buffer): string[] {
  // Like git, take a file with a NUL byte as binary, which gets no other line endings.
  if (bytes.includes(0)) return [digestOf(bytes)];
  // Git can store LF for a file that has CRLF in the checkout that it was shared from.
  const windows = Buffer.from(bytes.toString('latin1').replaceAll('\n', '\r\n'), 'latin1');
  return [digestOf(bytes), digestOf(windows)];
}

/**
 * The shared documents that `files` changed. Each file gives the paths that it had, and `read`
 * gives its content from git. A file whose content cannot be read counts as changed.
 */
export async function documentsChangedInGit<
  T extends SharedDocument,
  F extends { names: string[] },
>(files: F[], read: (file: F) => Promise<Buffer | null>, documents: T[]): Promise<T[]> {
  const changed = new Set<T>();
  for (const file of files) {
    const names = new Set(file.names.map((name) => basename(name)));
    const sameName = documents.filter((document) => names.has(document.name));
    if (sameName.length === 0) continue;
    const bytes = await read(file);
    const digests = bytes ? checkoutDigests(bytes) : [];
    const held = new Set(
      sameName.filter(({ digest }) => digests.includes(digest)).map(({ name }) => name),
    );
    for (const document of sameName) if (!held.has(document.name)) changed.add(document);
  }
  return [...changed];
}

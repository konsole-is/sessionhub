import { constants, isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { realPath } from '../fs/folders.ts';
import { readRegularFile } from '../fs/regular-file.ts';
import { PROJECT_SKILL_MARKDOWN, PROJECT_SKILL_NAME } from '../agents/project-skill.ts';
import { REVIEW_SKILL_MARKDOWN, REVIEW_SKILL_NAME } from '../agents/review-skill.ts';
import { SKILL_MARKDOWN, SKILL_NAME } from '../agents/skill.ts';
import { writeAtomically } from '../fs/atomic-write.ts';

export const skills = [
  [SKILL_NAME, SKILL_MARKDOWN],
  [PROJECT_SKILL_NAME, PROJECT_SKILL_MARKDOWN],
  [REVIEW_SKILL_NAME, REVIEW_SKILL_MARKDOWN],
] as const;

/** Returns undefined for a missing file and throws on other read errors. */
export function read(file: string): string | undefined {
  const content = readRegularFile(file, constants.MAX_STRING_LENGTH, { followSymlinks: true });
  if (!content) {
    if (!lstatSync(file, { throwIfNoEntry: false })) return undefined;
    throw new Error('Expected a readable regular file.');
  }
  if (content.truncated) throw new Error('The file is too large to read.');
  if (!isUtf8(content.bytes)) throw new Error('Invalid UTF-8. Correct the file and retry.');
  return content.bytes.toString('utf8');
}

/** Fails if the contents changed. An undefined replacement removes the file. */
export function update(file: string, before: string | undefined, after: string | undefined) {
  if (before === after) return;
  if (read(file) !== before) throw new Error('Changed during installation. Retry.');
  if (after === undefined) unlinkSync(file);
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomically(before === undefined ? file : realPath(file), after);
  }
}

export function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

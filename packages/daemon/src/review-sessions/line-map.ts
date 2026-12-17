import type { DiffFile, Hunk } from '@sessionhub/protocol';

/**
 * The lines `from` to `to` of a file at an earlier commit, moved to the same code at a newer
 * commit. `diff` is the diff of the file between the two commits, or null when the file did
 * not change. Null when the code of the range changed: a line of it changed or went away, new
 * lines came in between its lines, or the diff cannot tell, as for a deleted, binary or too
 * large file.
 */
export function mapLines(
  diff: DiffFile | null,
  from: number,
  to: number,
): { from: number; to: number } | null {
  if (!diff) return { from, to };
  if (diff.status === 'deleted' || diff.binary || diff.tooLarge) return null;
  const removed = diff.hunks.some((hunk) =>
    hunk.lines.some(
      (line) =>
        line.kind === 'del' && line.oldNo !== null && line.oldNo >= from && line.oldNo <= to,
    ),
  );
  if (removed) return null;
  const first = mapLine(diff.hunks, from);
  const last = mapLine(diff.hunks, to);
  if (first === null || last === null || last - first !== to - from) return null;
  return { from: first, to: last };
}

/** The line `line` at the newer commit, or null when the diff changed or removed it. */
function mapLine(hunks: Hunk[], line: number): number | null {
  let shift = 0;
  for (const hunk of hunks) {
    // A hunk that only adds lines names the old line that they follow.
    if (hunk.oldLines === 0) {
      if (line <= hunk.oldStart) break;
    } else if (line < hunk.oldStart) {
      break;
    } else if (line < hunk.oldStart + hunk.oldLines) {
      const found = hunk.lines.find((each) => each.oldNo === line);
      return found?.kind === 'ctx' ? found.newNo : null;
    }
    shift += hunk.newLines - hunk.oldLines;
  }
  return line + shift;
}

/**
 * The file of the diff `files` that was at `path` at the earlier commit, or null when the diff
 * does not change it. A file that the newer commit added at that path is another file.
 */
export function oldSideFile(files: DiffFile[], path: string): DiffFile | null {
  return (
    files.find((file) => file.status !== 'added' && (file.oldPath ?? file.path) === path) ?? null
  );
}

/** Where a comment is: a path, and its lines on the new side, `fromLine` null for one line. */
export interface LinePlace {
  path: string;
  fromLine: number | null;
  toLine: number;
}

/**
 * The place `place` at an earlier commit, moved to the same code at a newer commit. `files`
 * is the diff between the two commits. A renamed file gives its new path. Null when the code
 * of the place changed, as `mapLines` says.
 */
export function mapPlace(files: DiffFile[], place: LinePlace): LinePlace | null {
  const diff = oldSideFile(files, place.path);
  const lines = mapLines(diff, place.fromLine ?? place.toLine, place.toLine);
  if (!lines) return null;
  return {
    path: diff?.path ?? place.path,
    fromLine: place.fromLine === null ? null : lines.from,
    toLine: lines.to,
  };
}

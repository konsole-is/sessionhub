import type { DiffLineKind, Hunk } from '@sessionhub/protocol';

export interface LineRow {
  kind: 'line';
  type: DiffLineKind;
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

export interface GapRow {
  kind: 'gap';
  /** First and last unchanged line of the new file that the gap hides. */
  from: number;
  to: number;
  /** The function or block of the hunk after the gap, from its header. */
  context: string;
}

export type Row = LineRow | GapRow;

/**
 * The rows of a diff: the lines of each hunk, with a gap row for the unchanged
 * lines between hunks. With the length of the new file, it also adds a gap before
 * the first hunk and after the last one. Gaps whose key is in `expanded`, and the gap
 * that holds `keepLine`, show their lines, read from `fileLines`.
 */
export function diffRows(
  hunks: Hunk[],
  fileLines: string[] | null,
  expanded: ReadonlySet<string> = new Set(),
  keepLine: number | null = null,
): Row[] {
  const rows: Row[] = [];
  let nextNew = 1;
  let offset = 0;
  const gap = (from: number, to: number, context: string) => {
    if (to < from) return;
    const holdsKept = keepLine !== null && keepLine >= from && keepLine <= to;
    if (fileLines && (expanded.has(gapKey(from, to)) || holdsKept)) {
      for (let line = from; line <= to; line++) {
        rows.push({
          kind: 'line',
          type: 'ctx',
          oldNo: line - offset,
          newNo: line,
          text: fileLines[line - 1] ?? '',
        });
      }
    } else {
      rows.push({ kind: 'gap', from, to, context });
    }
  };
  for (const hunk of hunks) {
    // A side with no lines names the line before the hunk, not its first line.
    const start = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
    if (fileLines || nextNew > 1) gap(nextNew, start - 1, hunk.context);
    for (const line of hunk.lines)
      rows.push({
        kind: 'line',
        type: line.kind,
        oldNo: line.oldNo,
        newNo: line.newNo,
        text: line.text,
      });
    nextNew = start + hunk.newLines;
    const oldStart = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;
    offset = nextNew - (oldStart + hunk.oldLines);
  }
  if (fileLines && hunks.length > 0) gap(nextNew, fileLines.length, '');
  return rows;
}

export function gapKey(from: number, to: number): string {
  return `${from}-${to}`;
}

/** Every line of a file as a row, for the whole-file view. */
export function fileRows(fileLines: string[]): Row[] {
  return fileLines.map((text, index) => ({
    kind: 'line',
    type: 'ctx',
    oldNo: null,
    newNo: index + 1,
    text,
  }));
}

/** Splits file content into lines, without an empty last line for a final new line. */
export function splitLines(content: string): string[] {
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Every line of a deleted file as a deleted row, for the whole-file view of its old content. */
export function deletedFileRows(fileLines: string[]): Row[] {
  return fileLines.map((text, index) => ({
    kind: 'line',
    type: 'del',
    oldNo: index + 1,
    newNo: null,
    text,
  }));
}

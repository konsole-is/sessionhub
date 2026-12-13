import type { DiffFile, DiffLine, FileStatus, Hunk } from '@sessionhub/protocol';

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

function unquote(path: string): string {
  if (!path.startsWith('"')) return path;
  return JSON.parse(path) as string;
}

function stripPrefix(path: string): string {
  const clean = unquote(path);
  return clean.replace(/^[ab]\//, '');
}

/** Parses the output of `git diff` (unified format, with rename detection) into files and hunks. */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;

  const finishFile = () => {
    if (file) files.push(file);
    file = null;
    hunk = null;
  };

  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      finishFile();
      const match = line.match(/^diff --git (?:"(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/);
      const path = match ? stripPrefix(match[1]!) : line.split(' ').at(-1)!.replace(/^b\//, '');
      file = {
        path,
        oldPath: null,
        status: 'modified',
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      continue;
    }
    if (!file) continue;
    const current: DiffFile = file;
    if (!hunk) {
      if (line.startsWith('new file mode')) current.status = 'added';
      else if (line.startsWith('deleted file mode')) current.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        current.status = 'renamed';
        current.oldPath = unquote(line.slice('rename from '.length));
      } else if (line.startsWith('rename to '))
        current.path = unquote(line.slice('rename to '.length));
      else if (line.startsWith('Binary files ')) current.binary = true;
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null')
        current.path = stripPrefix(line.slice(4));
    }
    const header = line.match(hunkHeader);
    if (header) {
      hunk = {
        context: header[5]!.trim(),
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      };
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      current.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const activeHunk: Hunk = hunk;
    const marker = line[0];
    let entry: DiffLine | null = null;
    if (marker === '+') {
      entry = { kind: 'add', text: line.slice(1), oldNo: null, newNo: newNo++ };
      current.additions++;
    } else if (marker === '-') {
      entry = { kind: 'del', text: line.slice(1), oldNo: oldNo++, newNo: null };
      current.deletions++;
    } else if (marker === ' ') {
      entry = { kind: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ };
    }
    if (entry) activeHunk.lines.push(entry);
  }
  finishFile();
  return files;
}

/** A diff entry for a file that git does not track yet: every line is added. */
export function untrackedFileDiff(path: string, content: string | null): DiffFile {
  if (content === null) {
    return {
      path,
      oldPath: null,
      status: 'added',
      binary: true,
      additions: 0,
      deletions: 0,
      hunks: [],
    };
  }
  const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n');
  const status: FileStatus = 'added';
  return {
    path,
    oldPath: null,
    status,
    binary: false,
    additions: lines.length,
    deletions: 0,
    hunks: [
      {
        context: '',
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: lines.length,
        lines: lines.map((text, index) => ({ kind: 'add', text, oldNo: null, newNo: index + 1 })),
      },
    ],
  };
}

/** Line numbers in the new file that the diff adds. */
export function addedLines(file: DiffFile): number[] {
  return file.hunks.flatMap((hunk) =>
    hunk.lines.filter((line) => line.kind === 'add').map((line) => line.newNo!),
  );
}

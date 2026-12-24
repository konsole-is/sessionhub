import type { DiffFile, DiffLine, FileStatus, Hunk } from '@sessionhub/protocol';

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/**
 * A path as git prints it in a diff header: plain, or in double quotes with C escapes.
 * An octal escape is one byte of the UTF-8 name.
 */
function unquotePath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"') || path.length < 2) return path;
  const bytes: number[] = [];
  const body = [...path.slice(1, -1)];
  for (let index = 0; index < body.length; index++) {
    const char = body[index]!;
    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }
    const next = body[++index] ?? '';
    const octal = body.slice(index, index + 3).join('');
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(parseInt(octal, 8));
      index += 2;
    } else {
      bytes.push(escapes[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** A name from a `---` or `+++` line: git ends it with a tab when it holds a space. */
function headerName(name: string): string {
  return unquotePath(name.replace(/\t$/, '')).replace(/^[ab]\//, '');
}

/**
 * The path in `diff --git a/<path> b/<path>`. Both names are the same unless git found a
 * rename or a copy, which its own lines name, so the plain form splits in the middle.
 */
function gitHeaderPath(rest: string): string {
  const quoted = rest.match(/^"((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"$/);
  if (quoted) return unquotePath(`"${quoted[2]}"`).replace(/^b\//, '');
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === ' ' && rest.slice(2, half) === rest.slice(half + 3))
    return rest.slice(half + 3);
  return rest.replace(/^.* b\//, '');
}

/** Parses the output of `diffText` into files and hunks. */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;

  const finishFile = () => {
    if (file) files.push(file);
    file = null;
    hunk = null;
  };

  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      finishFile();
      file = {
        path: gitHeaderPath(line.slice('diff --git '.length)),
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
        current.oldPath = unquotePath(line.slice('rename from '.length));
      } else if (line.startsWith('rename to '))
        current.path = unquotePath(line.slice('rename to '.length));
      else if (line.startsWith('Binary files ')) current.binary = true;
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null')
        current.path = headerName(line.slice(4));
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
      oldLeft = hunk.oldLines;
      newLeft = hunk.newLines;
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
    } else if (marker === ' ' || line === '') {
      entry = { kind: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ };
    }
    if (!entry) continue;
    activeHunk.lines.push(entry);
    if (entry.oldNo !== null) oldLeft--;
    if (entry.newNo !== null) newLeft--;
    // A hunk ends by its line counts: git can print an empty context line as an empty line.
    if (oldLeft <= 0 && newLeft <= 0) hunk = null;
  }
  finishFile();
  return files;
}

/**
 * The text of a file that git does not track yet. Null for a binary file. For a text that is too
 * large to show, only its number of lines, which is 0 when nobody counted them.
 */
export type UntrackedContent = string | { additions: number } | null;

/** A diff entry for a file that git does not track yet: every line is added. */
export function untrackedFileDiff(path: string, content: UntrackedContent): DiffFile {
  if (typeof content !== 'string') {
    return {
      path,
      oldPath: null,
      status: 'added',
      binary: content === null,
      additions: content?.additions ?? 0,
      deletions: 0,
      hunks: [],
      ...(content && { tooLarge: true }),
    };
  }
  const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n');
  const status: FileStatus = 'added';
  const file = { path, oldPath: null, status, binary: false, deletions: 0 };
  if (!content) return { ...file, additions: 0, hunks: [] };
  return {
    ...file,
    additions: lines.length,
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

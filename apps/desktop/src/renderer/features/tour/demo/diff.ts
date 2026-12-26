import type { Change, ChangeFile, DiffFile, DiffLine } from '@sessionhub/protocol';

export interface DemoFile {
  diff: DiffFile;
  /** The file after the change. */
  content: string;
}

const kinds = { '+': 'add', '-': 'del', ' ': 'ctx' } as const;

/** A changed file from its whole source, in which each line starts with "+", "-" or a space. */
export function demoFile(path: string, source: string): DemoFile {
  let oldNo = 0;
  let newNo = 0;
  const lines = source.split('\n').map((line): DiffLine => {
    const kind = kinds[(line[0] ?? ' ') as keyof typeof kinds];
    return {
      kind,
      text: line.slice(1),
      oldNo: kind === 'add' ? null : ++oldNo,
      newNo: kind === 'del' ? null : ++newNo,
    };
  });
  const count = (kind: DiffLine['kind']) => lines.filter((line) => line.kind === kind).length;
  return {
    content: lines.flatMap(({ kind, text }) => (kind === 'del' ? [] : [text + '\n'])).join(''),
    diff: {
      path,
      oldPath: null,
      status: oldNo === 0 ? 'added' : 'modified',
      binary: false,
      additions: count('add'),
      deletions: count('del'),
      hunks: [
        {
          context: '',
          oldStart: oldNo === 0 ? 0 : 1,
          oldLines: oldNo,
          newStart: 1,
          newLines: newNo,
          lines,
        },
      ],
    },
  };
}

export const file = (path: string, patch: Partial<ChangeFile> = {}): ChangeFile => ({
  path,
  role: 'core',
  foldReason: null,
  readOrder: null,
  note: null,
  noteBy: null,
  tests: [],
  uncovered: null,
  reviewed: false,
  ...patch,
});

export const change = (
  id: string,
  title: string,
  summary: string,
  files: ChangeFile[],
): Change => ({
  id,
  title,
  summary,
  kind: 'explained',
  tooBig: false,
  files,
});

/** The number of the first line of `content` that holds `text`. */
export function lineWith(content: string, text: string): number {
  const index = content.split('\n').findIndex((line) => line.includes(text));
  if (index < 0) throw new Error(`No line of the demo code holds "${text}".`);
  return index + 1;
}

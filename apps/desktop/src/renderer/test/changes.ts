import type {
  Change,
  ChangeFile,
  ChangesView,
  DiffFile,
  Hunk,
  Thread,
  Workspace,
} from '@sessionhub/protocol';

/** The content of retry.go: 30 lines, "line 1" to "line 30". */
export const fileContent = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n');

/** A hunk that changes one line, `line`, with one line of context on each side. */
export const changedLine = (line: number): Hunk => ({
  context: '',
  oldStart: line - 1,
  oldLines: 3,
  newStart: line - 1,
  newLines: 3,
  lines: [
    { kind: 'ctx', text: `line ${line - 1}`, oldNo: line - 1, newNo: line - 1 },
    { kind: 'del', text: 'old', oldNo: line, newNo: null },
    { kind: 'add', text: `line ${line}`, oldNo: null, newNo: line },
    { kind: 'ctx', text: `line ${line + 1}`, oldNo: line + 1, newNo: line + 1 },
  ],
});

export const changeFile = (patch: Partial<ChangeFile> = {}): ChangeFile => ({
  path: 'retry.go',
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

export const diffFile = (patch: Partial<DiffFile> = {}): DiffFile => ({
  path: 'retry.go',
  oldPath: null,
  status: 'modified',
  binary: false,
  additions: 2,
  deletions: 2,
  hunks: [changedLine(5), changedLine(20)],
  ...patch,
});

export const change = (files: ChangeFile[] = [changeFile()]): Change => ({
  id: 'c1',
  title: 'Retry restores',
  summary: 'Retries a restore that fails.',
  kind: 'explained',
  tooBig: false,
  files,
});

export const workspace = (patch: Partial<Workspace> = {}): Workspace => ({
  sessionId: 's1',
  root: '/work/widgets-api',
  name: 'widgets-api',
  isGit: true,
  base: 'abc123',
  baseRef: 'origin/main',
  diff: [diffFile()],
  changes: [change()],
  coverageAt: null,
  coverageStale: false,
  ...patch,
});

export const thread = (patch: Partial<Thread> = {}): Thread => ({
  id: 1,
  sessionId: 's1',
  root: '/work/widgets-api',
  path: 'retry.go',
  fromLine: 20,
  toLine: 20,
  resolved: false,
  host: null,
  fix: false,
  createdAt: 0,
  messages: [],
  ...patch,
});

export const changesView = (patch: Partial<ChangesView> = {}): ChangesView => ({
  sessionId: 's1',
  workspaces: [workspace()],
  threads: [],
  ...patch,
});

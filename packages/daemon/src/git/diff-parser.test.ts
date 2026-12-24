import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { addedLines, parseDiff, untrackedFileDiff } from './diff-parser.ts';
import { diffText } from './git.ts';

const diff = `diff --git a/src/restore.go b/src/restore.go
index 1111111..2222222 100644
--- a/src/restore.go
+++ b/src/restore.go
@@ -3,4 +3,5 @@ import (
 	"context"
 	"fmt"
+	"sort"
 	"time"
 )
@@ -40,3 +41,3 @@ func restore() {
 	a := 1
-	b := 2
+	b := 3
 	c := 4
diff --git a/old/name.go b/new/name.go
similarity index 100%
rename from old/name.go
rename to new/name.go
diff --git a/added.txt b/added.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/added.txt
@@ -0,0 +1,2 @@
+one
+two
diff --git a/logo.png b/logo.png
index 4444444..5555555 100644
Binary files a/logo.png and b/logo.png differ
`;

describe('parseDiff', () => {
  const files = parseDiff(diff);

  it('splits the output into one entry per file', () => {
    expect(files.map((file) => file.path)).toEqual([
      'src/restore.go',
      'new/name.go',
      'added.txt',
      'logo.png',
    ]);
  });

  it('keeps every hunk of a file with the function git names in its header', () => {
    const [restore] = files;
    expect(restore!.hunks.map((hunk) => [hunk.newStart, hunk.context])).toEqual([
      [3, 'import ('],
      [41, 'func restore() {'],
    ]);
  });

  it('numbers lines on the old and the new side', () => {
    const second = files[0]!.hunks[1]!;
    expect(second.lines).toEqual([
      { kind: 'ctx', text: '\ta := 1', oldNo: 40, newNo: 41 },
      { kind: 'del', text: '\tb := 2', oldNo: 41, newNo: null },
      { kind: 'add', text: '\tb := 3', oldNo: null, newNo: 42 },
      { kind: 'ctx', text: '\tc := 4', oldNo: 42, newNo: 43 },
    ]);
  });

  it('counts additions and deletions per file', () => {
    expect(files[0]).toMatchObject({ additions: 2, deletions: 1, status: 'modified' });
  });

  it('reports a rename with its old path and no hunks', () => {
    expect(files[1]).toMatchObject({ status: 'renamed', oldPath: 'old/name.go', hunks: [] });
  });

  it('reports new and binary files', () => {
    expect(files[2]).toMatchObject({ status: 'added', additions: 2 });
    expect(files[3]).toMatchObject({ binary: true, hunks: [] });
  });

  it('reads an empty line in a hunk as an empty context line, also at the end of the input', () => {
    const text = [
      'diff --git a/a.txt b/a.txt',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,3 +1,3 @@',
      '-one',
      '+two',
      '',
      ' three',
      'diff --git a/b.txt b/b.txt',
      '--- a/b.txt',
      '+++ b/b.txt',
      '@@ -1,2 +1,2 @@',
      '-x',
      '+y',
      '',
    ].join('\n');
    const [a, b] = parseDiff(text);
    expect(a!.hunks[0]!.lines.map((line) => [line.kind, line.oldNo, line.newNo])).toEqual([
      ['del', 1, null],
      ['add', null, 1],
      ['ctx', 2, 2],
      ['ctx', 3, 3],
    ]);
    expect(b!.path).toBe('b.txt');
    expect(b!.hunks[0]!.lines.map((line) => [line.kind, line.oldNo, line.newNo])).toEqual([
      ['del', 1, null],
      ['add', null, 1],
      ['ctx', 2, 2],
    ]);
  });

  it('returns no files for an empty diff', () => {
    expect(parseDiff('')).toEqual([]);
  });
});

/** A repository with one commit of `files`. Returns a function that diffs the working tree against it. */
function repo(files: Record<string, string | Buffer>) {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-diff-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const base = git('rev-parse', 'HEAD').trim();
  return { dir, git, diff: async () => parseDiff((await diffText(dir, base)).text) };
}

describe('parseDiff on real git output', () => {
  it('keeps a path with letters outside ASCII', async () => {
    const { dir, diff } = repo({ 'ä ö.txt': 'a\n' });
    writeFileSync(join(dir, 'ä ö.txt'), 'b\n');
    expect((await diff()).map((file) => file.path)).toEqual(['ä ö.txt']);
  });

  it.skipIf(windowsLacks('names with these characters'))('keeps a path with a tab', async () => {
    const { dir, diff } = repo({ 'tab\there.txt': 'a\n' });
    writeFileSync(join(dir, 'tab\there.txt'), 'b\n');
    expect((await diff()).map((file) => file.path)).toEqual(['tab\there.txt']);
  });

  it.skipIf(windowsLacks('file modes'))(
    'keeps exact paths with spaces for text, binary and mode-only changes',
    async () => {
      const { dir, diff } = repo({
        'my file.txt': 'a\n',
        'bin file.bin': Buffer.from([0, 1, 2]),
        'mode file.sh': 'x\n',
        'a b/c d.txt': 'x\n',
      });
      writeFileSync(join(dir, 'my file.txt'), 'b\n');
      writeFileSync(join(dir, 'bin file.bin'), Buffer.from([0, 1, 3]));
      chmodSync(join(dir, 'mode file.sh'), 0o755);
      execFileSync('rm', [join(dir, 'a b/c d.txt')]);
      const files = await diff();
      expect(files.map((file) => [file.path, file.status, file.binary])).toEqual([
        ['a b/c d.txt', 'deleted', false],
        ['bin file.bin', 'modified', true],
        ['mode file.sh', 'modified', false],
        ['my file.txt', 'modified', false],
      ]);
    },
  );

  it('reports a rename with changes under its new name, and its old name', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n') + '\n';
    const { dir, git, diff } = repo({ 'old name.txt': lines });
    git('mv', 'old name.txt', 'new name.txt');
    writeFileSync(join(dir, 'new name.txt'), lines.replace('line 3', 'line three'));
    expect(await diff()).toMatchObject([
      { path: 'new name.txt', oldPath: 'old name.txt', status: 'renamed', additions: 1 },
    ]);
  });

  it('counts a last line without a newline once', async () => {
    const { dir, diff } = repo({ 'a.txt': 'one\ntwo' });
    writeFileSync(join(dir, 'a.txt'), 'one\nthree');
    const [file] = await diff();
    expect(file).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1 });
    expect(file!.hunks[0]!.lines.map((line) => line.kind)).toEqual(['ctx', 'del', 'add']);
  });

  it('ignores git settings of the user that change the diff output', async () => {
    const { dir, git } = repo({
      'a.txt': 'a\n',
      'b.txt': 'b\n',
      'c.txt': 'l1\n\nl3\nl4\n\nl6\n',
    });
    const sub = repo({ 'x.txt': '1\n' });
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub.dir, 'sub');
    git('commit', '-q', '-m', 'sub');
    const base = git('rev-parse', 'HEAD').trim();
    git('config', 'diff.mnemonicPrefix', 'true');
    git('config', 'diff.noprefix', 'true');
    git('config', 'diff.external', 'false');
    git('config', 'diff.upper.textconv', 'tr a-z A-Z');
    git('config', 'diff.suppressBlankEmpty', 'true');
    git('config', 'diff.submodule', 'log');
    writeFileSync(join(dir, '.git/info/attributes'), 'b.txt diff=upper\n');
    writeFileSync(join(dir, 'a.txt'), 'c\n');
    writeFileSync(join(dir, 'b.txt'), 'd\n');
    writeFileSync(join(dir, 'c.txt'), 'l1\n\nl3\nCHANGED\n\nl6\n');
    writeFileSync(join(sub.dir, 'x.txt'), '2\n');
    sub.git('commit', '-q', '-am', 'second commit message');
    execFileSync('git', ['-C', join(dir, 'sub'), 'pull', '-q', sub.dir, 'HEAD']);
    const files = parseDiff((await diffText(dir, base)).text);
    expect(files.map((file) => file.path)).toEqual(['a.txt', 'b.txt', 'c.txt', 'sub']);
    expect(files[1]!.hunks[0]!.lines.map((line) => line.text)).toEqual(['b', 'd']);
    expect(
      files[2]!.hunks[0]!.lines.map(
        (line) => `${line.kind} ${line.oldNo}/${line.newNo} ${line.text}`,
      ),
    ).toEqual([
      'ctx 1/1 l1',
      'ctx 2/2 ',
      'ctx 3/3 l3',
      'del 4/null l4',
      'add null/4 CHANGED',
      'ctx 5/5 ',
      'ctx 6/6 l6',
    ]);
    expect(files[3]!.hunks[0]!.lines.map((line) => line.kind)).toEqual(['del', 'add']);
  });
});

describe('untrackedFileDiff', () => {
  it('shows every line of an untracked file as added', () => {
    const file = untrackedFileDiff('notes.md', 'a\nb\n');
    expect(addedLines(file)).toEqual([1, 2]);
    expect(file.status).toBe('added');
  });

  it('has no lines for an empty file, as git counts it', () => {
    expect(untrackedFileDiff('.gitkeep', '')).toMatchObject({
      binary: false,
      additions: 0,
      hunks: [],
    });
  });

  it('marks a file it cannot read as text as binary', () => {
    expect(untrackedFileDiff('blob', null)).toMatchObject({ binary: true, hunks: [] });
  });
});

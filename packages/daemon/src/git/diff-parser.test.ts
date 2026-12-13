import { describe, expect, it } from 'vitest';
import { addedLines, parseDiff, untrackedFileDiff } from './diff-parser.ts';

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

  it('returns no files for an empty diff', () => {
    expect(parseDiff('')).toEqual([]);
  });
});

describe('untrackedFileDiff', () => {
  it('shows every line of an untracked file as added', () => {
    const file = untrackedFileDiff('notes.md', 'a\nb\n');
    expect(addedLines(file)).toEqual([1, 2]);
    expect(file.status).toBe('added');
  });

  it('marks a file it cannot read as text as binary', () => {
    expect(untrackedFileDiff('blob', null)).toMatchObject({ binary: true, hunks: [] });
  });
});

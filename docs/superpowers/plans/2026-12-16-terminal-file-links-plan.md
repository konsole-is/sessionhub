# Terminal file links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A file path in a session's terminal is a link: Ctrl-click (Cmd on macOS) shows a changed file in the Changes tab at the line, and opens any other file of the session in the editor after a prompt.

**Architecture:** The renderer finds path-like text per terminal line (pure module). A new daemon method `files.locate` resolves the paths against the terminal's folder and keeps only regular files inside the session's folders. An xterm.js link provider in `TerminalPane` combines both; `TerminalView` decides between the Changes tab and the editor prompt with the Changes view from the query cache.

**Tech Stack:** TypeScript, xterm.js 6 (`registerLinkProvider`, `linkHandler`), React 19, TanStack Query, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-terminal-file-links-design.md`

**Issue:** #125

## Global Constraints

- Links are overlays only. Nothing writes to the terminal or changes its bytes.
- A plain click opens nothing. Ctrl and a click opens, Cmd and a click on macOS (`platform === 'mac'`).
- Tooltip copy: `Show in Changes` and `Open in editor`. Prompt copy: `Open <path> in your editor?`, buttons `Open` and `Cancel`.
- Paths outside the session's folders, folders, and missing files get no link.
- Imports name the `.ts` file. No enums, namespaces or constructor parameter properties.

## Review Focus

- A path next to a wide character (CJK, emoji) earlier on the line: the link range must cover the path's cells, not string indexes. Test in Task 1 with a cell map.
- `src/foo.ts:42:7,` or `(src/foo.ts)` or `` `src/foo.ts` ``: surrounding punctuation is not part of the path. Task 1.
- Version numbers and URLs such as `1.2.3` and `https://x.io/a.ts` are not file paths. Task 1.
- A symlink inside the folder that points outside it gets no link. Task 2.
- The terminal settings change (font size) rebuilds xterm: the link provider must register again and not leak. Task 3 registers it inside the existing effect and disposes it there.

---

### Task 1: Path finder

**Files:**

- Create: `apps/desktop/src/renderer/features/terminal/file-links.ts`
- Test: `apps/desktop/src/renderer/features/terminal/file-links.test.ts`

**Interfaces:**

- Produces:
  - `interface PathMatch { start: number; end: number; path: string; line: number | null }` — `start` and `end` are string indexes, `end` exclusive, of the whole match including `:line:col`.
  - `findPaths(text: string): PathMatch[]`
  - `pathOfFileUrl(url: string): { path: string; line: number | null } | null` — `file:///a/b.ts` gives `/a/b.ts`; a `#L42` or `:42` suffix gives the line; another scheme gives null.

- [ ] Step 1: Tests: `findPaths('see src/a.ts:42 now')` gives one match `{ path: 'src/a.ts', line: 42 }` with the right indexes; `src/a.ts:42:7,` gives line 42 and excludes the comma; `` `./b/c.tsx` ``, `(src/a.ts)`, `"src/a.ts"`, `'src/a.ts'` exclude the marks; `/abs/x.md` matches; `Makefile` alone does not match, `apps/Makefile` does; `1.2.3`, `v2.0`, `https://x.io/a.ts`, `e.g.` do not match; a trailing `.` after a path is dropped. `pathOfFileUrl('file:///a/b.ts#L3')` gives `{ path: '/a/b.ts', line: 3 }`, percent-encoding is decoded, `http://x` gives null.
- [ ] Step 2: Run, expect failures.
- [ ] Step 3: Implement. A token is a run of `[\w.@+~/-]` that contains a `/`, or ends in `.<letter>[\w]*`; it must not contain `://`; leading `./` is kept (the daemon resolves it); trailing `.` and `-` are dropped. An optional `:(\d+)(:\d+)?` right after it sets the line.
- [ ] Step 4: Run, expect pass. Commit `feat(desktop): find file paths in a line of terminal text (#125)`.

### Task 2: `files.locate` in the daemon

**Files:**

- Modify: `packages/protocol/src/methods.ts` (method type), `packages/daemon/src/changes/changes-service.ts` (`locate`), `packages/daemon/src/daemon.ts` (handler), `apps/desktop/src/main/renderer-methods.ts` (allowlist)
- Test: `packages/daemon/src/changes/changes-service.test.ts` (or the existing test file of the service), `packages/daemon/test/daemon.test.ts`

**Interfaces:**

- Produces: `'files.locate': { params: { terminalId: string; paths: string[] }; result: Array<FileLocation | null> }` with `interface FileLocation { root: string; path: string }` exported from `packages/protocol/src/model.ts`. `root` is a root of `ChangesService.roots(session)`, as the Changes view lists it; `path` is relative to it. The result has one entry per path, in order. At most 64 paths; more is an `invalid` error.
- `ChangesService.locate(session: SessionRecord, cwd: string, paths: string[]): Promise<Array<FileLocation | null>>`

- [ ] Step 1: Tests: a relative path from the terminal's folder, an absolute path, a path in a nested folder of a repo, a missing file, a folder, a file outside every root, a symlink inside the root to a file outside it (null), and a symlink inside the root to a file inside it (located). Daemon test: the method looks up the terminal by id, uses its folder, and an unknown terminal is `not_found`.
- [ ] Step 2: Run, expect failures.
- [ ] Step 3: Implement: `resolve(cwd, path)`, `realPath`, regular file only (`statSync().isFile()`), the root with the longest real path that holds the real file wins, `path` is relative to that real root.
- [ ] Step 4: Run, expect pass. Commit `feat(daemon): locate the files of a session from paths in a terminal (#125)`.

### Task 3: Links in the terminal

**Files:**

- Create: `apps/desktop/src/renderer/features/terminal/useFileLinks.ts`, `apps/desktop/src/renderer/features/terminal/OpenInEditorDialog.tsx`
- Modify: `TerminalPane.tsx` (new optional prop `fileLinks`), `TerminalView.tsx`, `Terminal.module.css` (tooltip), `features/session/SessionView.tsx`, `App.tsx`, `features/changes/focus.ts`
- Test: `TerminalPane.test.tsx`, `TerminalView.test.tsx`, `useFileLinks` test beside it

**Interfaces:**

- Consumes: `findPaths`, `pathOfFileUrl` (Task 1), `files.locate` (Task 2).
- Produces:
  - `interface FileLink { root: string; path: string; line: number | null; changed: boolean }`
  - `interface FileLinkSource { find(terminalId: string, text: string): Promise<Array<{ start: number; end: number; link: FileLink }>>; findUrl(terminalId: string, url: string): Promise<FileLink | null>; open(link: FileLink): void }`
  - `useFileLinks(sessionId: string, onOpenFile?: (path: string, line?: number) => void): { source: FileLinkSource; dialog: ReactNode }`
  - `onOpenFile(path: string, line?: number)` on `SessionView` and `TerminalView`; `ThreadFocus.line?: number`.

- [ ] Step 1: Tests. `useFileLinks`: `find` asks `files.locate` once per path and caches the answer for 5 seconds; `changed` is true when a workspace with that root has a change file with that path; `open` of a changed link calls `onOpenFile('<root>/<path>', line)`; `open` of another file shows the prompt, and `Open` calls `files.openInEditor` with `line ?? 1`. `TerminalPane`: the provider gets cell ranges from a line that holds a wide character; activate with a plain click does nothing, with Ctrl it calls `open`; hover shows the tooltip text, leave hides it.
- [ ] Step 2: Run, expect failures.
- [ ] Step 3: Implement. `TerminalPane` reads `fileLinks` through a ref, registers `term.registerLinkProvider` in the existing effect, maps cells to string indexes with `getLine(y).getCell(x).getChars()` and `getWidth()`, and sets `linkHandler` for OSC 8 links (`allowNonHttpProtocols: true`; `file:` goes to `findUrl` then `open`; `http(s):` goes to `bridge().openUrl` on Ctrl-click). The tooltip is an absolutely placed element in the pane, shown from `hover` and hidden on `leave`. Missing `fileLinks` means no provider.
- [ ] Step 4: Run, expect pass. Commit `feat(desktop): open a file from a path in the terminal (#125)`.

### Task 4: Scroll the Changes tab to the line

**Files:**

- Modify: `features/changes/CodeView.tsx` (`data-line` on rows with a new line number), `features/changes/ChangesView.tsx`
- Test: `features/changes/ChangesView.test.tsx`

**Interfaces:**

- Consumes: `ThreadFocus.line` (Task 3).

- [ ] Step 1: Tests: a focus with a path and a line that the diff shows scrolls that row into view; a line that the diff hides switches the view to the whole file and then scrolls; a focus without a line keeps the current behaviour.
- [ ] Step 2: Run, expect failures.
- [ ] Step 3: Implement: the scroll target becomes `{ threadId } | { line }`; the existing retry loop finds `[data-line="<n>"]` inside the main scroller; when the files are loaded, the row is missing and the mode is `diff`, it sets the mode to `full` and tries again.
- [ ] Step 4: Run, expect pass. Commit `feat(desktop): scroll the Changes tab to the line of a file link (#125)`.

### Task 5: Check and ship

- [ ] Run lint, the promises lint, typecheck, the tests and the build through the bounded wrapper.
- [ ] Try it in the app: a changed path and an unchanged path in the agent terminal.
- [ ] Delete this plan and the state file in the last commit, open the PR (`Closes #125`), review it, merge when clean.

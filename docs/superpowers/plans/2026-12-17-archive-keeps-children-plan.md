# Archive keeps running sessions: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The archive dialog asks whether to keep the sessions below that still run. For the answer "keep", the daemon archives only the session and the ended sessions below it.

**Architecture:** `sessions.archive` gets a required parameter `running: 'keep' | 'archive'`. `SessionService.archive` picks the set of sessions from it. The app counts the live sessions below the selected one and shows two radio buttons in `ArchiveDialog` for a count above zero. No store change: a kept session keeps its `parentId`, and the sidebar and `read_status` already treat an archived parent as no parent.

**Tech Stack:** TypeScript, vitest, React with Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-17-archive-keeps-children-design.md`

## Global Constraints

- Issue #188. One PR to `main` from `feat/archive-keeps-children`, with `Closes #188`. Commit subjects end with `(#188)`.
- Parameter, exact: `running: 'keep' | 'archive'`, required in the protocol and in `SessionService.archive`.
- Activity line, exact: `The parent session "<title>" was archived`.
- Dialog copy, exact: `Keep them running. They move to the top level of the sidebar.` and `Stop and archive them too.` Count line: `1 session that this session started still runs.` and `<n> sessions that this session started still run.`
- "Keep" is the default radio button.
- If the state of a session is not `ended` and not `archived`, the session is live (`isLive` in the app).
- `sessions.archiveEnded` and `ClearEndedDialog` do not change.
- No Claude names or `.claude` paths outside `packages/daemon/src/agents/claude-*.ts`.
- Heavy commands run through the bounded wrapper: targeted test files with `--memory 4G --cpus 4`, `make check` at `--cpus 16`.

## Review Focus

- A live grandchild below an ended child, with "keep": the ended child is archived, the grandchild stays live and gets the activity line with the title of the ended child. Test in Task 1.
- An ended child that the owner reopens between the click and the turn of that child: the archive marks it as being archived first, so the reopen is refused. A descendant that is no longer `ended` at its turn is skipped. Test in Task 1.
- A kept session starts a new session after the archive: the start works. Test in Task 1.
- A kept session works in the worktree that sessionhub created for the archived parent: the worktree stays. Test in Task 1.
- The count of running sessions changes to zero while the dialog is open: the radio buttons leave and the dialog sends `running: 'archive'`. Test in Task 2.

## Conventions

- Vocabulary: a session "runs" or is "live". The sessions "below" a session are its descendants at every level. Never "orphan" in code or copy.
- The prop that carries the count is `runningBelow`, next to the existing `childCount`.

---

### Task 1: Daemon and protocol

**Files:**

- Modify: `packages/protocol/src/methods.ts` (the `sessions.archive` entry)
- Modify: `packages/daemon/src/sessions/session-service.ts` (`archive`)
- Modify: `packages/daemon/src/daemon.ts` (the `sessions.archive` handler)
- Modify: every caller of `sessions.archive` and `sessions.archive(` in tests, which pass `running: 'archive'` or `'archive'`
- Test: `packages/daemon/test/daemon.test.ts`, next to `archives every descendant and shows their artifacts in the overview`

**Interfaces:**

- Produces: `'sessions.archive': { params: { sessionId: string; running: 'keep' | 'archive' }; result: null }` and `SessionService.archive(sessionId: string, running: 'keep' | 'archive'): Promise<void>`.

- [ ] **Step 1: Write the failing tests** in `daemon.test.ts`:
  - `keeps the sessions below that still run`: parent, live child, ended child, and a live grandchild below the ended child. After `client.request('sessions.archive', { sessionId: parent.id, running: 'keep' })`: parent and ended child are `archived`. The live child and the grandchild are not `archived` and not `ended`, and `daemon.store.terminalsOf` of each still has its terminal. The activity of the live child contains `The parent session "<parent title>" was archived`, and that of the grandchild names the ended child. The archived sessions have no such line.
  - `lets a kept session start a session`: after the same archive, `daemon.sessions.create({ cwd: '.', prompt: 'C', parentId: child.id })` resolves.
  - `keeps the worktree of an archived session that a kept session works in`, in `describe('session worktrees on archive')`: the parent has a `createdWorktree`, a live child has its `cwd` there, archive with `'keep'`, and the folder still exists.
  - `refuses a reopen of an ended session below while a keep archives it`: start the archive without `await`, then `sessions.reopen` of the ended child rejects with `the session is being archived`.
- [ ] **Step 2: Run** the file and see the new tests fail.
- [ ] **Step 3: Implement.** `archive(sessionId, running)`: with `'archive'`, the set is the session and every descendant, as today. With `'keep'`, the set is the session and each descendant whose state is `ended`. Inside its turn, a descendant of a `'keep'` that is no longer `ended` is skipped, as in `archiveEnded`. The CI log and worktree cleanup run for the sessions that were archived. After the archive, each live direct child of an archived session gets the activity line with the title of that session. Its overview is notified.
- [ ] **Step 4: Update the callers** to pass `'archive'`, and run the daemon tests and the protocol tests.
- [ ] **Step 5: Commit** `feat(daemon): let an archive keep the sessions that still run (#188)`.

### Task 2: Dialog

**Files:**

- Modify: `apps/desktop/src/renderer/components/sessionState.ts` (new helper)
- Modify: `apps/desktop/src/renderer/App.tsx`, `features/session/SessionView.tsx`, `features/session/SessionHeader.tsx`, `features/session/Session.module.css`
- Test: `components/sessionState.test.ts` (new or existing), `features/session/SessionHeader.test.tsx`, `App.test.tsx`

**Interfaces:**

- Consumes: the `running` parameter of Task 1.
- Produces: `liveBelow(sessions: Session[], id: string): number` in `sessionState.ts`, the count of live descendants at every level, safe against a cycle in the parent links. `SessionView` and `SessionHeader` take `runningBelow: number`.

- [ ] **Step 1: Write the failing tests.**
  - `liveBelow`: counts a live child and a live grandchild below an ended child, leaves out ended and archived sessions, and returns for a cycle.
  - `SessionHeader`: with `runningBelow={2}` the dialog has the text `2 sessions that this session started still run.` and a radio group with `Keep them running. They move to the top level of the sidebar.` checked. Archive sends `{ sessionId: 's1', running: 'keep' }`. After a click on `Stop and archive them too.`, Archive sends `running: 'archive'`. With `runningBelow={1}` the count line is singular. With `runningBelow={0}` there is no radio button and Archive sends `running: 'archive'`. A rerender from 2 to 0 with the dialog open removes the radio buttons and Archive sends `running: 'archive'`.
  - `App`: a selected session with a live grandchild below an ended child shows the radio buttons in the archive dialog.
- [ ] **Step 2: Run** the files and see the new tests fail.
- [ ] **Step 3: Implement.** `App.tsx` computes `runningBelow` with `liveBelow` and passes it down. `ArchiveDialog` holds the choice in state with `'keep'` as the start value. With `runningBelow > 0` it shows the count line and a `fieldset` with two native radio inputs. It also shows the sentence about the session itself: `Archiving stops this session and archives it.` or `This session ended.` With zero it shows the texts of today. The value that it sends is the choice for `runningBelow > 0`, else `'archive'`.
- [ ] **Step 4: Run** the app tests of the three files, then `make check` through the bounded wrapper.
- [ ] **Step 5: Commit** `feat(desktop): ask whether an archive keeps the sessions that still run (#188)`.

### Task 3: Docs

- [ ] If `README.md` or `docs/architecture.md` describes what an archive does to the sessions below, update that text. Commit with the task that changed the behavior, or as `docs: ... (#188)`.

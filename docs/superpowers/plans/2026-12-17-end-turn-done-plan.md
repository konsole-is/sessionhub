# end_turn "done" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent ends its turn with `end_turn` `waiting_for: "done"` and a report. The daemon refuses the claim while known work is open. The app shows the report and splits ended sessions into Done and Ended.

**Architecture:** The protocol gains `DoneReport` and `Session.done`. The store keeps it in a JSON column. `McpTools.endTurn` checks the claim and writes the report. The Claude adapter clears it at `UserPromptSubmit`. The renderer shows "Done" for an `idle` or `ended` session with `done` set.

**Tech Stack:** TypeScript, zod, node:sqlite store, React with CSS modules, vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-end-turn-done-design.md`

## Global Constraints

- Provider-agnostic: the schema, the check and the storage live outside `claude-adapter.ts`. When a turn starts, the adapter clears the report. It does nothing else for this feature.
- Only `waiting_for: "done"` takes `delivered`, `left_out` and `summary`. Every other value refuses them. `done` requires `delivered` (at least 1 item) and `summary`.
- No new `SessionState`. A done session is `idle` (live) or `ended`, with `done` set.
- Clear in the Done group moves sessions to Ended and archives nothing. Ended keeps its Clear (archive).
- User-facing text follows the plain-English rules of the repo (no contractions, no weak modal verbs).

## Review Focus

- A `refers_to` that differs only in case or surrounding spaces from the blocker key still matches. Task 2 tests it.
- A tracked pull request whose state is not known yet (`pr === null`) does not block `done`. Task 2 tests it.
- `end_turn` with `done`, then `end_turn` with `nothing` in the same turn, leaves no report. Task 2 tests it.
- A session with no status report and no git folder can say `done`. Task 2 tests it.
- A daemon restart keeps the report on an idle session. Task 1 tests the store round trip, and `recoverAfterStart` does not touch `done`.

## Contracts

None. The work is one sequential PR.

## Conventions

- Field names: protocol camelCase (`delivered`, `leftOut`, `refersTo`), tool arguments snake_case (`left_out`, `refers_to`).
- Blocker keys: a phase title, a step title, a pull request URL, or an absolute folder path.
- The commit subjects carry `(#169)`.

---

### Task 1: Protocol and store

**Files:**

- Modify: `packages/protocol/src/model.ts`, `packages/protocol/src/methods.ts`
- Modify: `packages/daemon/src/store/db.ts` (migration), `packages/daemon/src/store/store.ts`
- Modify: `packages/daemon/src/sessions/session-service.ts` (`clearDone`), `packages/daemon/src/daemon.ts` (handler)
- Test: `packages/daemon/src/store/store.test.ts`, a session-service test next to `restart-status.test.ts`

**Interfaces:**

- Produces:
  - `interface DoneItem { item: string, delivered: string, links?: PhaseLink[] }`
  - `interface LeftOutItem { item: string, reason: string, refersTo?: string }`
  - `interface DoneReport { delivered: DoneItem[], leftOut: LeftOutItem[], summary: string, at: number, clearedAt: number | null }`
  - `Session.done?: DoneReport | null` (an older daemon leaves it out)
  - method `'sessions.clearDone': { params: { sessionIds: string[] }, result: number }`. It sets `clearedAt` on each ended session with an uncleared report and returns the count.

- [ ] Step 1: Write store tests. A session written with `done` reads back equal. `updateSession(id, { done: null })` clears it.
- [ ] Step 2: Run them, expect FAIL.
- [ ] Step 3: Add the migration `ALTER TABLE sessions ADD COLUMN done TEXT.`, the column mapping, and `json<DoneReport | null>(row.done, null)` in `toSession`.
- [ ] Step 4: Write a test for `SessionService.clearDone`. An ended session with a report gets `clearedAt`. It skips live sessions and sessions without a report. The count is right.
- [ ] Step 5: Implement it, wire the handler, notify `sessions`.
- [ ] Step 6: Run the tests, expect PASS. Commit `feat(daemon): store a done report on the session (#169)`.

### Task 2: end_turn "done" with the check

**Files:**

- Modify: `packages/daemon/src/agents/tool-schemas.ts` (schema, description, `serverInstructions`)
- Modify: `packages/daemon/src/agents/mcp-tools.ts` (`endTurn` becomes a method)
- Modify: `packages/daemon/src/agents/turn-reports.ts` (`TurnEnd.waitingFor` adds `'done'`, reminder text)
- Modify: `packages/daemon/src/agents/skill.ts`, `packages/protocol/src/agent-instructions.ts` where they list the end_turn values
- Test: `packages/daemon/src/agents/mcp-tools.test.ts`, `packages/daemon/src/agents/turn-reports.test.ts`

**Interfaces:**

- Consumes: Task 1 types and the `done` column.
- Produces: `findDoneBlockers(session): Promise<Array<{ key: string. why: string }>>` in a new file `packages/daemon/src/agents/done-check.ts`, given the store and a `roots(session)` function.

Schema: `delivered: [{ item (1..200), delivered (1..1000), links? (strings, max 10) }]` max 30, `left_out: [{ item (1..200), reason (1..500), refers_to? (1..2048) }]` max 30, `summary` (1..1000). The tool description says that only `done` takes them. It also says that the daemon refuses `done` while work is open, unless `left_out` names that work with `refers_to`.

Blockers:

- each phase of `store.getStatus(id)` with `state !== 'done'` (key: its title), and each step with `state !== 'done'` (key: its title).
- each git root of the session (`changes.roots(session)` with `isGit && sessionId === session.id`) where `uncommittedFiles(root)` is not empty (key: the root path).
- each `store.trackedPullRequests()` item of this session with `pr?.state` `open` or `draft` (key: its URL).

If a `left_out[].refers_to` equals the key of a blocker, that blocker does not count. Compare both trimmed and lower-cased. If a blocker is left, throw `RpcError(..., 'invalid')` with one line per blocker: `<why> Finish it, or list it under left_out with refers_to "<key>".` If none is left, write `done` with `clearedAt: null` and `at: Date.now()`. Read its links with `readPhaseLink`. Return a line that says the session shows as done when the turn ends. Every other `waiting_for` value writes `done: null`.

- [ ] Step 1: Write tests in `mcp-tools.test.ts`:
  - `done` without `delivered` or `summary` fails. `nothing` with `summary` fails.
  - an open phase blocks, and the message names it. `left_out` with `refers_to: "  BUILD "` for phase "Build" lets it through.
  - an open step blocks.
  - uncommitted files in the session folder block. the message names the folder.
  - an open and a draft tracked pull request block. one with `pr: null` and one merged do not.
  - a session with no status and no git folder can say `done`. the stored report holds the items, links and summary.
  - `done` then `nothing` leaves `done` null.
- [ ] Step 2: Run them, expect FAIL.
- [ ] Step 3: Implement `done-check.ts`, the schema, and `endTurn`. Pass `changes` roots through `McpToolsOptions` (it already has `changes`).
- [ ] Step 4: Update `TurnReports.noteCall` to keep `'done'`, and its test.
- [ ] Step 5: Run the tests, expect PASS. Commit `feat(daemon): let end_turn say that the work is done (#169)`.

### Task 3: A new turn clears the report

**Files:**

- Modify: `packages/daemon/src/agents/claude-adapter.ts` (`UserPromptSubmit`)
- Test: `packages/daemon/src/agents/claude-adapter.test.ts`

- [ ] Step 1: Test: a session with `done` gets `UserPromptSubmit`, then `done` is null. A `Stop` after `end_turn` `done` leaves the state `idle` and keeps the report. `SessionEnd` keeps it.
- [ ] Step 2: Run, expect FAIL on the first.
- [ ] Step 3: In `UserPromptSubmit`, `updateSession(id, { done: null })` when `session.done` is set.
- [ ] Step 4: Run, expect PASS. Commit `feat(daemon): clear the done report when a new turn starts (#169)`.

### Task 4: The app shows done sessions

**Files:**

- Modify: `apps/desktop/src/renderer/components/sessionState.ts` (`isDone(session)`, `statusText` returns "Done"), `StateDot.tsx` and `StateDot.module.css` (a `done` look: filled `--done` color with a check mark or ring, distinct from idle)
- Create: `apps/desktop/src/renderer/features/overview/DoneCard.tsx` and its CSS module. export `LinkLabel` from `Phases.tsx` for its links
- Modify: `apps/desktop/src/renderer/features/overview/Overview.tsx` (the card first in the main column)
- Modify: `apps/desktop/src/renderer/features/sidebar/grouping.ts` (`done: Session[]`, `ended` without uncleared reports), `Sidebar.tsx` (folded Done group above Ended, Clear calls `sessions.clearDone`, Reopen button on Ended rows calls `sessions.reopen`)
- Modify: `apps/desktop/src/renderer/api/older-daemon.ts` if it lists methods, and stories for Sidebar and Overview
- Test: `sessionState.test.ts`, `grouping.test.ts`, `Overview.test.tsx`, a Sidebar test

**Interfaces:**

- `isDone(session: Pick<Session, 'state' | 'done'>): boolean`: true for `idle` or `ended` with `done` set.
- `GroupedSessions.done: Session[]`: ended, `done` set, `clearedAt` null, newest end first.

- [ ] Step 1: Write tests: `statusText` gives "Done" for idle+done and "Idle" for working+done. grouping puts ended+uncleared-done in `done`, cleared and report-less ones in `ended`. Overview shows the Done card with delivered items, left-out items with reasons, and the summary. Sidebar Clear in Done calls `sessions.clearDone` with the ids. the Reopen button on an Ended row calls `sessions.reopen`.
- [ ] Step 2: Run, expect FAIL.
- [ ] Step 3: Implement. Both groups start folded. Navigation order includes the Done rows when that group is open.
- [ ] Step 4: Run, expect PASS. Look at it in Storybook (storybook skill). Commit `feat(desktop): show done sessions and their Done card (#169)`.

### Task 5: Docs, full checks

**Files:**

- Modify: `docs/architecture.md` ("The agent tools" `end_turn` row, "The reminder at the end of a turn", the sidebar part of "The desktop app")

- [ ] Step 1: Update the docs.
- [ ] Step 2: Run the full unit tests, type check, lint and the floating-promises lint with the bounded command lines. Expect all to pass.
- [ ] Step 3: Commit `docs: describe end_turn done (#169)`.

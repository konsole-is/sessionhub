# Pending Codex questions implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task by task.

**Goal:** Let an owner notice and answer a Codex question while the session works.

**Architecture:** Read new events from the active Codex transcript. Keep questions in the daemon for the lifetime of the terminal and project them onto the session shown in the desktop. Use the existing choice RPC and the parsed terminal screen to deliver a selection.

**Tech Stack:** TypeScript, Node, xterm, React, Vitest.

**Spec:** docs/superpowers/specs/2027-01-01-codex-pending-questions-design.md

## Global constraints

- One PR for #727. Keep the existing turn state, Codex launch, notification controls and other agents intact.
- Only a known active menu may receive input. A user reply clears only the question with the corresponding ID.
- Keep the fallback available, including for free text and partial menus.

## Review focus

- A split record or replay does not duplicate an alert.
- Equal titles in different calls retain independent answers.
- A permission prompt can overlap a pending question.
- Long labels remain readable even when the terminal clips the menu.
- A concurrent terminal answer invalidates a click.

## Conventions

Use optional fields on the existing session and alert models. Keep Codex record handling in packages/daemon/src/agents. Use “question” in all visible text. Use colocated Vitest tests. Run each test command below through the shared bounded runner.

### Task 1: Follow questions in the live transcript

**Files:** Create packages/daemon/src/agents/codex-questions.ts and codex-questions.test.ts. No other files.

**Interfaces:** Export class CodexQuestions with constructor(file: string, threadId: string, since: number), read(): void, readonly pending: readonly CodexQuestion[], interrupt(turnId?: string): void and readonly caughtUp: boolean. Export interface CodexQuestion { id: string; groupId: string; turnId: string; title: string; options: string[]; at: number }. Use milliseconds. IDs unique within the thread. Session and terminal identity are supplied by the caller.

- [x] Write tests with real temporary files for a split line, a batch, a second call with the same title, replay, a different thread, interruption, a matching reply and malformed data. Assert pending.map(q => q.title) and exactly the remaining IDs after each read.
- [x] Run pnpm exec vitest run codex-questions.test.ts and see the expected failure.
- [x] Read bounded increments of complete Codex item_completed events, newest live run only, beginning at the launch time. In an existing large file skip historical bytes efficiently. Parse only AgentMessage with delivery async and questions, and UserMessage replies identified by questionItemId in send_user_message_question_reply. A reply can arrive in a later turn. Keep order. Never alert twice on replay or reorder results after a partial read. Handle unreadable and replaced files safely. Set caughtUp only at a clean live boundary.
- [x] Repeat the targeted run to green and commit with (#727).

### Task 2: Display pending questions and reconcile notifications

**Files:** apps/desktop/src/main/inbox.ts and its tests, shared tray and notice types, renderer sessionState.ts, sidebar, panel, features/overview/AgentRequest.tsx, features/terminal/TerminalView.tsx, Overview.tsx and corresponding styles and tests as needed. Only apps/desktop files.

**Interfaces:** Consume Session.pendingQuestions?: PendingQuestion[] where PendingQuestion is {id: string; groupId: string; title: string; options: string[]; at: number; status: 'ready' | 'terminal' | 'sending'}. SessionAlert.questionGroupId?: string identifies the pending group on a prompt alert. sessions.choose receives sessionId, questionId: question.id, option: zero-based index. False means no confirmed submission. The daemon owns the status.

- [x] Cover answering a long choice by ID and index in a working session, a terminal fallback, a duplicate click, another simultaneous prompt, independent inbox read state across two groups and counting a working session exactly once for attention. Assert the displayed text, actions, chosen RPC parameters and counters.
- [x] Run the changed tests with pnpm exec vitest run and see the failures.
- [x] Add persistent question cards to the existing Overview and Terminal request list. Show choices only for ready, a confirmation wait for sending and full option text otherwise. Answer in terminal focuses the correct terminal without writing. Preserve keyboard focus for new questions. Extend sidebar, shortcut, tray and panel attention, along with inbox reconciliation by group. Keep working counts and existing notification settings.
- [x] Repeat tests to green and commit with (#727).

### Task 3: Connect the active menu and verify delivery

**Files:** packages/protocol/src/model.ts, packages/daemon/src/{daemon.ts,sessions/session-service.ts,pty/scrollback.ts,pty/terminal-host.ts,agents/codex-menu.ts}, daemon tests and test/e2e/codex*.

**Interfaces:** Expose the session and alert fields of Task 2. Feed CodexQuestions from Task 1 with the current session transcript and terminal generation. Reuse sessions.choose with an opaque ID tied to this run.

- [x] Verify menu controls with the installed client in an isolated profile. Capture a real question, its answer and the screen before and after the selection.
- [x] Add failing tests for matching complete screens and rejecting scrollback, clipping, changed selections, late clicks, interruption and duplicates.
- [x] Read the parsed live screen only after pending writes drain. Recheck foreground and input state before sending a verified choice. Guard other automated input. Expose pending questions on shown sessions and emit one alert per group without changing the state.
- [x] Run focused tests and check the new flow from the daemon boundary with a test agent. Commit with (#727).
- [ ] Run coverage, lint, lint-promises, typecheck, unit tests, build and end-to-end checks. Review the complete branch locally, then open the PR. Request Copilot reviews through a clean result. Require green CI for the latest commit before merge.

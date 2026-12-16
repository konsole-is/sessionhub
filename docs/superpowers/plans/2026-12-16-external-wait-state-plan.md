# Waiting state Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** `end_turn` with `waiting_for: "external"` puts the session in a new `waiting` state for one hour, after which it goes to `needs_you` with kind `overdue`.

**Architecture:** `TurnReports` keeps the line, the Claude adapter applies it at `Stop`, the store keeps `waitingSince`, `SessionService.expireWaits(now)` runs every minute from the daemon, and the desktop shows the state.

**Spec:** `docs/superpowers/specs/2026-12-16-external-wait-state-design.md`. Issue #134.

## Global Constraints

- `WAIT_MS = 60 * 60 * 1000`, exported from `packages/protocol/src/model.ts` so the desktop and the daemon agree.
- `SessionState` gains `'waiting'`. `attentionKind` gains `'overdue'`. `Session` gains `waitingSince?: number | null`.
- Overdue text: `Waited an hour on ${line} without news`.

## Review Focus

- A patch that sets any other state must clear `waitingSince` (store rule), or an old time leaks into the next wait.
- `expireWaits` must skip a session whose wait was set again (compare against the stored `waitingSince`, not a timer per session).
- `recoverAfterStart` must clear `waitingSince`.
- The idle_prompt notification must not turn `waiting` into idle.

---

### Task 1: Protocol, store and tool

- Modify: `packages/protocol/src/model.ts`, `packages/daemon/src/store/db.ts` (migration `ALTER TABLE sessions ADD COLUMN waiting_since INTEGER;`), `packages/daemon/src/store/store.ts`, `packages/daemon/src/agents/tool-schemas.ts`, `packages/daemon/src/agents/mcp-tools.ts`, `packages/daemon/src/agents/turn-reports.ts`, `packages/daemon/src/agents/skill.ts`.
- Tests: store clears `waitingSince` on another state; `end_turn` accepts `"external"` with `waiting_on` and refuses the wrong pairs; `turnEnd` returns `{ waitingFor: 'external', question: null, waitingOn }`.

### Task 2: Adapter and expiry

- Modify: `packages/daemon/src/agents/claude-adapter.ts` (Stop sets `waiting`; idle_prompt keeps it), `packages/daemon/src/sessions/session-service.ts` (`expireWaits(now: number): number`, restart check, `recoverAfterStart`), `packages/daemon/src/daemon.ts` (a 60 s interval, `unref`, cleared at stop).
- Tests: Stop after `"external"` gives `waiting` with the line and `waitingSince`; idle_prompt keeps it; `expireWaits` at 59 min changes nothing and at 60 min sets `needs_you`/`overdue` with the text; a new wait starts a new hour; restart check counts `waiting` in `midTurn` and `overdue` as between turns.

### Task 3: Desktop and docs

- Modify: `apps/desktop/src/renderer/components/sessionState.ts` (label "Waiting", `statusText` gives `Waiting: <line>`), `StateDot.module.css`, `features/overview/Overview.tsx` (a line with the wait and its age), `docs/architecture.md`, `README.md` if it lists states.
- Tests: `statusText` for a waiting session.

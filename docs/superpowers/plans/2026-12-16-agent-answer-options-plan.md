# Answer options Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent gives 2 to 4 short answers with its `end_turn` question, and the owner picks one with a button in the "Needs you" panel.

**Architecture:** `end_turn` takes `options`. `TurnReports` keeps them, the Claude adapter stores them on the session at `Stop` in a new field `attentionOptions`, and a new request `sessions.choose` types the chosen option into the agent with `sendToAgent`. The overview renders one button per option.

**Tech Stack:** TypeScript, zod, node:sqlite, React, vitest.

**Spec:** docs/superpowers/specs/2026-12-16-agent-answer-options-design.md

**Issue:** #145. One PR to main, `Closes #145`.

## Global Constraints

- `options` is allowed only with `waiting_for: "answer"`.
- 2 to 4 options, each one line of 1 to 60 characters after trim, no duplicates.
- Any agent can send options: nothing Claude-only outside the Claude adapter.
- A click is refused (returns false, types nothing) when the session is not `needs_you` with kind `question` and options, when the index is out of range, or when the agent does not run. A second click is refused.

## Review Focus

- The owner answers in the terminal, and the agent's next prompt sets the session to working: the options must go with the attention, so the buttons disappear. Test in the store task: `updateSession` with `attention: null` clears `attentionOptions`.
- A question without options after a question with options: the old options must not stay. Test in the adapter task.
- A daemon from before this change: `attentionOptions` is undefined in the renderer. the panel shows no buttons. Covered by the existing Overview tests without the field.
- An option with a newline submits early in the terminal: the schema refuses it. Test in the tool task.
- A permission prompt still shows Allow once and Deny, not options. Existing Overview test stays green.

## Conventions

- Field name `attentionOptions: string[] | null` (renderer type optional, as `attentionKind`), column `attention_options` (JSON text).
- Request `sessions.choose` with params `{ sessionId: string. option: number }` and result `boolean`, next to `sessions.answer`.
- Service method `SessionService.chooseOption(sessionId: string, option: number): Promise<boolean>`.

---

### Task 1: `end_turn` takes options

**Files:** Modify `packages/daemon/src/agents/tool-schemas.ts`, `packages/daemon/src/agents/mcp-tools.ts` (`endTurn`), `packages/daemon/src/agents/turn-reports.ts` (`TurnEnd`, `noteCall`), `packages/daemon/src/agents/skill.ts` (end_turn section). Test: `packages/daemon/src/agents/mcp-tools.test.ts`, `packages/daemon/src/agents/turn-reports.test.ts`.

**Produces:** `TurnEnd.options: string[] | null`.

- [ ] Write failing tests: end_turn refuses `options` with "nothing" and "external". refuses 1 and 5 options, an empty option, a 61-character option, an option with a newline, and duplicates. accepts `["Approve", "Deny"]` with a question and its reply text names the options. `turnEnd(id)` returns `options: ['Approve', 'Deny']` after the call and `options: null` without them.
- [ ] Run them and see them fail.
- [ ] Add `options` to the schema with a describe text, make sure of them in `endTurn`, parse in `noteCall`. Update the end_turn tool description, `serverInstructions` and the skill's end_turn section: give options when a short answer is enough.
- [ ] Run the tests and see them pass. Commit `feat(daemon): let end_turn offer short answer options (#145)`.

### Task 2: the session keeps the options

**Files:** Modify `packages/protocol/src/model.ts` (`Session.attentionOptions?`), `packages/daemon/src/store/db.ts` (migration), `packages/daemon/src/store/store.ts` (mapping, column, clear with attention), `packages/daemon/src/agents/claude-adapter.ts` (`needsYou` takes options. `Stop` passes `said.options`). Test: `packages/daemon/src/store/store.test.ts`, `packages/daemon/src/agents/claude-adapter.test.ts`.

- [ ] Write failing tests: store round-trips `attentionOptions` and clears it when a patch sets `attention: null`. Adapter: after end_turn with options and `Stop`, the session has `attentionKind: 'question'` and the options. a later question without options has `attentionOptions: null`. a permission prompt has `attentionOptions: null`.
- [ ] Implement. `needsYou` always writes `attentionOptions` (null when none).
- [ ] Run, pass, commit `feat(daemon): keep the answer options of a waiting question (#145)`.

### Task 3: `sessions.choose`

**Files:** Modify `packages/protocol/src/methods.ts`, `packages/daemon/src/sessions/session-service.ts` (`chooseOption`), `packages/daemon/src/daemon.ts`, `apps/desktop/src/main/renderer-methods.ts`. Test: `packages/daemon/test/daemon.test.ts`.

- [ ] Write a failing test next to the permission test: a running fake agent, session set to `needs_you` / `question` / `['Approve', 'Deny']`. `sessions.choose` with option 1 returns true, the agent terminal shows `got: Deny`, the session is `working` with no attention. a second call returns false. index 5 returns false. kind `review` returns false.
- [ ] Implement `chooseOption`: `await this.refreshAgents()`, check state, kind and index, `sendToAgent`, then `updateSession(state: 'working', attention: null)` and `notifier.changed('sessions')`.
- [ ] Run, pass, commit `feat(daemon): answer a waiting question with one of its options (#145)`.

### Task 4: buttons in the overview

**Files:** Modify `apps/desktop/src/renderer/features/overview/Overview.tsx` (`Attention`). Test: `apps/desktop/src/renderer/features/overview/Overview.test.tsx`.

- [ ] Write failing tests: a question with options shows one button per option. a click calls `sessions.choose` with the index. a false result shows the error "The question is gone, or the agent is not running. Answer in the terminal.". a question without options shows no buttons.
- [ ] Implement: first option `variant="primary"`, others plain, same `action` busy and error handling as the permission buttons. hidden for `session.outside`.
- [ ] Run, pass, commit `feat(desktop): show the answer options of a question as buttons (#145)`.

### Task 5: verify and open the PR

- [ ] Run typecheck, lint, lint-promises and the full unit tests through the bounded wrapper.
- [ ] Delete this plan in the last commit, push, open the PR with `Closes #145`, review it locally, merge.

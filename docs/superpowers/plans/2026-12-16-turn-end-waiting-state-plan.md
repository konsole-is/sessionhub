# end_turn and the waiting state Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The agent calls a new MCP tool, `end_turn`, at the end of every turn to say whether it waits for an answer, and a session with an open question shows `needs_you` and not idle.

**Architecture:** `TurnReports` keeps the last `end_turn` choice of each session, apart from the turn, and its Stop reminder asks for the call when it is missing. The Claude adapter reads the choice at `Stop` and sets `needs_you` with attention kind `question`, or idle. The restart check and the `idle_prompt` notification leave a question alone.

**Tech Stack:** TypeScript, zod, vitest, pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-16-turn-end-waiting-state-design.md`. Issue #119.

## Global Constraints

- Tool name `end_turn`. Arguments `waiting_for: "answer" | "nothing"` and `question`, a string of at most 160 characters.
- `question` is required with `"answer"` and refused with `"nothing"`. The tool schema stays a plain `z.object` (the CLI lists `toolSchemas[name].shape`), so `McpTools` checks the pair and throws `RpcError(..., 'invalid')`.
- New attention kind value: `'question'`, next to `'permission' | 'review'`.
- At most one reminder per turn. `remindToReport: false` turns the `end_turn` reminder off too. Outside sessions get no reminder.
- No Claude-only names or paths outside `claude-adapter.ts`.

## Review Focus

- The reminder fires, the agent then calls `end_turn` with no turn open (`TurnReports.end` deleted it): the second `Stop` must still apply the choice. Test in Task 1 and Task 3.
- A choice from an earlier turn must not apply to a later turn that did not call `end_turn`: `start` clears it. Test in Task 1.
- `idle_prompt` arrives about a minute after a question: the session keeps `needs_you`. Test in Task 3.
- A session ended and started again (`SessionEnd`, `forget`) must not keep an old choice. Test in Task 1.
- Review feedback while a question waits: `ReviewService.askOwner` only changes an idle or ended session, and `settle` only clears kind `review`, so a question already stays. No code change; Task 4 adds no test for it.

## Conventions

- The choice type is `TurnEnd` in `packages/daemon/src/agents/turn-reports.ts`: `{ waitingFor: 'answer' | 'nothing'; question: string | null }`.
- Tool text and reminder text follow the plain style of the existing descriptions: short sentences, no "should".

---

### Task 1: TurnReports keeps the choice and asks for it

**Files:**

- Modify: `packages/daemon/src/agents/turn-reports.ts`
- Test: `packages/daemon/src/agents/turn-reports.test.ts`

**Interfaces:**

- Produces: `export interface TurnEnd`, `TurnReports.turnEnd(sessionId: string): TurnEnd | null`. `noteCall(sessionId, 'end_turn', args)` records the choice even when no turn is open. `start` and `forget` clear it.

- [ ] **Step 1: Write the failing tests**

In `describe('TurnReports')`:

- `it('asks for end_turn when the turn did not call it')`: start, no changes, `end('s1', false)` contains `end_turn`.
- `it('is null for a turn without changes that called end_turn')`: start, `noteCall('s1', 'end_turn', { waiting_for: 'nothing' })`, `end` is `null`.
- `it('keeps the choice of a call after the turn ended, until the next turn starts')`: start, `end`, `noteCall('s1', 'end_turn', { waiting_for: 'answer', question: 'Merge it?' })`, `turnEnd('s1')` equals `{ waitingFor: 'answer', question: 'Merge it?' }`; then `start` again and `turnEnd('s1')` is `null`.
- `it('forgets the choice when the session ends')`: noteCall, `forget('s1')`, `turnEnd` is `null`.
- `it('does not ask for end_turn a second time')`: `end('s1', true)` is `null`.

Update the existing tests that expect `null` (such as "is null when the explanations cover the files and the agent reported") to call `noteCall('s1', 'end_turn', { waiting_for: 'nothing' })` first.

- [ ] **Step 2: Run them and see the new ones fail**

Run: `python3 "$W" --memory 4G --cpus 4 -- pnpm exec vitest run packages/daemon/src/agents/turn-reports.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement**

A `private readonly ends = new Map<string, TurnEnd>()`. `noteCall` records `end_turn` before its `if (!turn) return`. In `end`, after the existing reasons, push `'Call end_turn last: waiting_for "answer" with the question when you wait for the owner, else "nothing".'` when `!this.ends.has(sessionId)`. Keep the order: the `end_turn` reason comes last, after `report_status`. Update the class doc comment.

- [ ] **Step 4: Run the tests, see them pass**

- [ ] **Step 5: Commit** `feat(daemon): remind the agent to call end_turn (#119)`

### Task 2: The end_turn tool

**Files:**

- Modify: `packages/daemon/src/agents/tool-schemas.ts`, `packages/daemon/src/agents/mcp-tools.ts`, `packages/daemon/src/agents/skill.ts`
- Test: `packages/daemon/src/agents/mcp-tools.test.ts`

**Interfaces:**

- Consumes: nothing from Task 1. The daemon's `mcp.call` already forwards every call to `TurnReports.noteCall`.
- Produces: `toolSchemas.end_turn`, `toolDescriptions.end_turn`, one new line in `serverInstructions`.

- [ ] **Step 1: Write the failing tests** in `describe('McpTools.call')`:
- `it('records a turn that waits for an answer')`: `call(caller, 'end_turn', { waiting_for: 'answer', question: 'Merge it?' })` resolves to a string that contains `Merge it?`.
- `it('refuses an answer without a question, and a question without an answer')`: both reject with code `invalid`.

- [ ] **Step 2: Run, see them fail**

- [ ] **Step 3: Implement**

Schema: `waiting_for: z.enum(['answer', 'nothing'])` with a description, `question: z.string().trim().min(1).max(160).optional()` with a description. Description of the tool: `'Call last in every turn. Say whether you wait for an answer from the owner, and if so, the question. The session then shows "Needs you" with the question, or "Idle".'` Server instruction line: `'- End every turn with end_turn: waiting_for "answer" with the question when you wait for the owner, else "nothing".'` `McpTools.endTurn` checks the pair and returns `'The session waits for your question: <question>'` or `'The session is idle when the turn ends.'`. Skill: add `end_turn` to the description list and a short `## end_turn` section after `name_session`. Also update the `report_status` paragraph: the call that says the session waits is `end_turn`.

- [ ] **Step 4: Run the tests, see them pass**

- [ ] **Step 5: Commit** `feat(daemon): add the end_turn tool (#119)`

### Task 3: The adapter applies the choice at Stop

**Files:**

- Modify: `packages/protocol/src/model.ts:21` (`attentionKind?: 'permission' | 'review' | 'question' | null`), `packages/daemon/src/agents/claude-adapter.ts`
- Test: `packages/daemon/src/agents/claude-adapter.test.ts`

**Interfaces:**

- Consumes: `TurnReports.turnEnd(sessionId)` from Task 1.

- [ ] **Step 1: Write the failing tests** in a new `describe('ClaudeAdapter turn end')` with a setup that passes a real `TurnReports` with `roots: async () => []` and `covered: () => new Set()`:
- `it('shows a question from end_turn as needing the owner at Stop')`: `UserPromptSubmit`, `noteCall(id, 'end_turn', { waiting_for: 'answer', question: 'Merge it?' })`, `PostToolUse`, `Stop`. Session state `needs_you`, attention `Merge it?`, attentionKind `question`.
- `it('is idle at Stop when the turn waits for nothing or did not say')`.
- `it('applies a choice that came after the reminder')`: prompt, Stop (idle), noteCall answer, Stop: `needs_you`.
- `it('keeps a question when Claude Code reports an idle prompt')`: after the question, `Notification` with `notification_type: 'idle_prompt'`: still `needs_you`.
- `it('works again when the owner answers')`: after the question, `UserPromptSubmit`: `working`, attention `null`.

- [ ] **Step 2: Run, see them fail**

- [ ] **Step 3: Implement**

In `case 'Stop'`, replace `this.setState(session, 'idle')` with: read `this.turns?.turnEnd(session.id)`. With `waitingFor === 'answer'` and a question, call `this.needsYou(session, question, event.at, 'question')`, widening the `kind` parameter type to `SessionRecord['attentionKind']`. Else `setState(session, 'idle')`. In the `idle_prompt` branch, skip when `session.attentionKind === 'question'`.

- [ ] **Step 4: Run the tests, see them pass. Run the type check, because the protocol type changed.**

- [ ] **Step 5: Commit** `feat(daemon): show a question from end_turn as needing the owner (#119)`

### Task 4: Restart check and docs

**Files:**

- Modify: `packages/daemon/src/sessions/session-service.ts` (`restartStatus`), `docs/architecture.md` (tool table and the reminder section), `README.md` (`remindToReport` row)
- Test: `packages/daemon/src/sessions/restart-status.test.ts`

- [ ] **Step 1: Write the failing test**: `it('counts a session that waits on a question as between turns')`. The setup takes an optional `attentionKind` per session. A `needs_you` session with kind `question` is not in `midTurn`, and its shell is checked for background commands like an idle one.

- [ ] **Step 2: Run, see it fail**

- [ ] **Step 3: Implement**: a local `betweenTurns(session)` that is true for `idle`, and for `needs_you` with `attentionKind === 'question'`. `midTurn` is working or needs_you and not between turns. The `shells` filter uses `betweenTurns`. Check that `publicSession` carries `attentionKind`. Docs: add the `end_turn` row to the tool table, one sentence to the reminder section, and `end_turn` to the README `remindToReport` row.

- [ ] **Step 4: Full checks**: unit tests, type check, lint, promise lint, through the bounded wrapper commands.

- [ ] **Step 5: Commit** `feat(daemon): let a waiting question not block a restart (#119)`

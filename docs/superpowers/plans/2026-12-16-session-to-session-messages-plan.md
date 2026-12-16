# Messages between a session and its child sessions: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A session and its direct child sessions send messages to each other with a new MCP tool, `send_to_session`. `read_status` shows the parent and children.

**Architecture:** One more tool in `McpTools`, which checks the family link in the store and types the message through `SessionService.sendToAgent`. `read_status` adds the family from `Store.getSession` and `Store.childrenOf`. Instructions and the bundled skill tell agents about the new message form.

**Tech Stack:** TypeScript, zod, vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-session-to-session-messages-design.md`

## Global Constraints

- Only the caller's parent and direct children are valid targets.
- The header line is `[sessionhub message from session <id> "<title>"]`, then a newline, then the text.
- The text is at most 100 KB (`PROMPT_LIMIT_BYTES` in `session-service.ts`), and not empty after trim.
- Await `sessions.refreshAgents()` before `sendToAgent`. If it returns false, throw and add no activity.
- No Claude-only paths or behavior outside the Claude adapter.

## Review Focus

- A target that is archived or ended: it is not a valid target, and the error lists only live family members.
- A text with newlines and tabs: it arrives as one message, because `toInputText` turns newlines into soft newlines.
- A title with a double quote in it: the header still parses for a reader. Strip `"` from the title in the header.
- A parent that is archived while the child still runs: the child's call fails with a clear error.
- `read_status` on a session with no status but with children: it returns the family, so the parent still finds its children.

---

### Task 1: `send_to_session`

**Files:**

- Modify: `packages/daemon/src/agents/tool-schemas.ts` (schema, description, server instruction line)
- Modify: `packages/daemon/src/agents/mcp-tools.ts` (dispatch case and `sendToSession`)
- Modify: `packages/daemon/src/sessions/session-service.ts` (export `PROMPT_LIMIT_BYTES`)
- Test: `packages/daemon/src/agents/mcp-tools.test.ts` (new `describe('McpTools send_to_session')`, and `setup()` also returns `sessions`)

**Interfaces:**

- Produces: schema `send_to_session: { text: string; session_id?: string }`. Result string `Sent the message to session <id> "<title>".`
- Produces: `function familyOf(store: Store, session: SessionRecord): { parent: SessionRecord | null; children: SessionRecord[] }` in `mcp-tools.ts`. It leaves out archived and ended sessions. Task 2 uses it.

- [ ] **Step 1: Write the failing tests**, with `vi.spyOn(sessions, 'refreshAgents').mockResolvedValue()` and `vi.spyOn(sessions, 'sendToAgent').mockReturnValue(true)`:
  - `sends to the parent when no session_id is given`: child `c` with `parentId: 'p'`, title `Fix API`. Expect `sendToAgent('p', '[sessionhub message from session c "Fix API"]\nDone.')`.
  - `sends to a direct child by id`.
  - `refuses a session outside the family and lists the valid targets`: rejects with text that contains the parent and child ids and titles. `sendToAgent` is not called.
  - `refuses a grandchild and an archived child`.
  - `refuses a call without session_id from a session without a parent`.
  - `fails and adds no activity when the target agent does not run`: `sendToAgent` returns false.
  - `adds an activity line to both sessions`: `Sent a message to "<title>"` and `Message from "<title>"`.
  - `drops double quotes from the title in the header`.
  - `refuses an empty text and a text over 100 KB`.
- [ ] **Step 2: Run** `pnpm vitest run packages/daemon/src/agents/mcp-tools.test.ts`. Expected: the new tests FAIL with `unknown tool send_to_session`.
- [ ] **Step 3: Implement** the schema, the description, the instruction line `- A message that starts with [sessionhub message from session ...] comes from your parent or child session. Do the work it asks for. When it waits for an answer, answer with send_to_session.`, `familyOf`, and `sendToSession(session, args): Promise<string>`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): let a session and its child sessions send messages to each other (#129)`.

### Task 2: family in `read_status`

**Files:**

- Modify: `packages/daemon/src/agents/mcp-tools.ts` (`readStatus`)
- Modify: `packages/daemon/src/agents/tool-schemas.ts` (`read_status` description names `parent` and `children`)
- Test: `packages/daemon/src/agents/mcp-tools.test.ts` (`describe('McpTools read_status')`)

**Interfaces:**

- Consumes: `familyOf` from Task 1.
- Produces: `read_status` JSON gains `parent?: { id, title, state }` and `children?: Array<{ id, title, state }>`. If one is empty, it is left out. With no status and a family, the reply is the line `No status yet. report_status writes the first one.`, a newline, then JSON `{ parent?, children? }`.

- [ ] **Step 1: Write the failing tests**:
  - `returns the parent and the children with id, title and state`.
  - `leaves out archived children`.
  - `returns the family when the session has no status yet`: reply matches `/^No status yet/` and its JSON part holds `children`.
  - `report_status takes back what read_status returned, the family included`.
- [ ] **Step 2: Run** the test file. Expected: FAIL.
- [ ] **Step 3: Implement** in `readStatus`.
- [ ] **Step 4: Run** the test file. Expected: PASS.
- [ ] **Step 5: Commit** `feat(daemon): show the parent and child sessions in read_status (#129)`.

### Task 3: skill text and full checks

**Files:**

- Modify: `packages/daemon/src/agents/skill.ts` (section `## add_artifact, spawn_session and declare_workspace` gets `send_to_session`, and a short section on messages from related sessions)
- Modify: the list of MCP tools in `README.md` or `docs/architecture.md`, if one of them has such a list.

- [ ] **Step 1: Update** the skill text and the docs that list the tools.
- [ ] **Step 2: Run** the full test suite, the type check and the linter with the bounded wrapper. Expected: all pass.
- [ ] **Step 3: Commit** `docs(daemon): tell agents about send_to_session (#129)`.

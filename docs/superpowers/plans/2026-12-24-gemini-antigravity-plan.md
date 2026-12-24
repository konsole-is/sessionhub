# Gemini in Antigravity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Gemini sessions the native terminal, reports and safe message delivery.

**Architecture:** Run a visible client on the local shared server. Its status line binds the session to a conversation. Route tools and hooks through that binding and deliver each message through a separate terminal.

**Tech Stack:** TypeScript, Node, Electron, React, node-pty, Vitest and Antigravity CLI.

**Spec:** [Approved design](../specs/2026-12-24-gemini-antigravity-design.md)

## Global Constraints

Keep the owner's default agent. Preserve customized profiles and status lines.
Keep authentication, approvals, trust, permissions and billing in Antigravity.
Never enable remote control or stop the shared server.
Never guess from the latest conversation.

## Review Focus

1. Two simultaneous first launches can race to start the server. Both should attach locally.
2. A zero-byte MCP file can be a fresh installation. Preserve malformed, nonempty files.
3. Late status from an old launch must not claim a reopened session.
4. A matching marker in quoted assistant output or an earlier turn cannot confirm delivery.
5. Loss of the server between Stop and Archive must leave the worktree intact.

## Contracts

| Name            | Producer | Consumer         | Shape                                                                                                                                                                                                                                            | Realization |
| --------------- | -------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| Native launch   | #430     | #432, #433, #434 | agent gemini, command agy --server, prompt --prompt-interactive {prompt}, resume agy --server --conversation {id}, model --model {model}                                                                                                         | data-only   |
| Registration    | #431     | #432             | sessionhub hook gemini EVENT for SessionStart, PreInvocation, PreToolUse, PostToolUse, Stop. Stdio sessionhub mcp --agent gemini                                                                                                                 | data-only   |
| Visible binding | #432     | #433, #434       | session ID and current launch identify a visible client. Bind its conversation_id to the agent session ID. Retain transcript_path, agent_state, tool_confirmation_pending and task_count as local state. Unknown or ambiguous means unavailable. | data-only   |
| Acceptance      | #433     | #434             | unique delivery ID in a new USER_INPUT of the intended conversation. Pending and uncertain survive detach.                                                                                                                                       | data-only   |

## Conventions

Keep Gemini as the display name and gemini as the agent key. Use Antigravity for the product, agy for the executable and conversation ID for routing. Put agent behavior in packages/daemon/src/agents/gemini-*.ts, setup in packages/daemon/src/install, shared types in packages/protocol/src, and commands in packages/cli/src/commands. Keep renderer changes in existing features. Use kebab-case modules, PascalCase React components, camelCase fields and adjacent Vitest tests. Preserve Claude, Codex, custom profiles and review isolation. Never send keystrokes to a visible Gemini session for automatic delivery.

## Implementation

For each task run the indicated Vitest command through the resource wrapper before and after the change. Verify the failure describes the missing behavior. Then run the affected suites and `make typecheck` before committing.

### #430 Start Gemini and select models

- [ ] Test `packages/protocol/src/config.test.ts` and `packages/daemon/src/agents/agent-models.test.ts` with `pnpm exec vitest run config.test.ts agent-models.test.ts`. Expect the upgraded command to equal `agy --server`. Check customized and missing entries, discovery failure, explicit model precedence and simultaneous launches.
- [ ] Change protocol config and daemon config load to migrate only the stock entry once. Remove Gemini trust preparation from `worktree-preparers.ts`. Keep old files untouched.
- [ ] Extend `packages/protocol/src/methods.ts`, daemon model discovery and renderer settings `DefaultModel.tsx` to offer Gemini IDs from `agy models` with manual entry.
- [ ] In `packages/daemon/src/sessions/session-service.ts` ensure a compatible local server before launch or resume. Surface startup errors with retry. Exercise prompt quoting, trust and failures in daemon tests. Commit `feat: start Gemini with Antigravity (#430)`.

### #431 Connect Gemini

- [ ] Add `packages/daemon/src/install/gemini-install.test.ts`. Run `pnpm exec vitest run gemini-install.test.ts`. Expect a second install to preserve the same file contents and uninstall to keep edited skills. Check missing, empty, conflicting and malformed files.
- [ ] Add `gemini-install.ts`. Merge Sessionhub hooks and stdio server into the two files in `~/.gemini/config`. Install personal CLI skills. Track ownership and report drift. Distinguish missing agy from signed-out and unknown auth.
- [ ] Extend protocol setup methods, daemon dispatch, CLI `commands/setup.ts`, renderer `features/install` and `features/settings/IntegrationsSection.tsx`. Test Connect, Repair, status and removal. Keep both limited to Claude and Codex. Commit `feat: connect Sessionhub to Antigravity (#431)`.

### #432 Route activity

- [ ] Add `packages/daemon/src/agents/gemini-adapter.test.ts`. Run `pnpm exec vitest run gemini-adapter.test.ts`. Expect two conversations in one folder to update separate sessions. Check early events, stale launches, missing metadata, subagents and forks.
- [ ] Add visible-only status settings at launch and a CLI status handler. Preserve the owner's command. Validate the launch and register the live binding. Route `commands/hook.ts` by root ID and `commands/mcp.ts` per request by Antigravity metadata. Ignore shared process identity.
- [ ] Integrate with daemon activity, instructions, attention and turn reports. Test permission waits, cancellation, bounded reminders and applying end_turn only at final idle. Verify existing tools and review restrictions. Commit `feat: route Gemini activity by conversation (#432)`.

### #433 Deliver messages

- [ ] Add `packages/daemon/src/agents/gemini-inbox.test.ts`. Run `pnpm exec vitest run gemini-inbox.test.ts`. Expect three prompts to produce three accepted inputs in order. Check identical text, multiline input, old markers, transcript rotation and interrupted submission.
- [ ] Implement `gemini-inbox.ts` and wire `inbox-of.ts` and the session service queue. Check private discussion rules, head and binding before opening a hidden PTY. Pass each message as a single argument. Wait for acceptance before closing the sender.
- [ ] Persist uncertainty across restarts. Show pending delivery and retry in the renderer. Reconcile again before a retry. Verify a switch pauses delivery and no visible input occurs. Commit `feat: deliver messages through a separate Gemini terminal (#433)`.

### #434 Recover and stop

- [ ] Add lifecycle cases to `packages/daemon/test/daemon.test.ts`. Run `pnpm exec vitest run daemon.test.ts -t Gemini`. Expect archive to retain the folder after an unconfirmed stop. Verify that detaching during a turn leaves that turn running.
- [ ] In the session service restore the saved ID, folder and model. Wait for confirmed idle before recovering an interrupted turn once. Reattach without replaying prompts.
- [ ] Guard stop and archive on evidence that the conversation and jobs stopped. Offer reconnect on uncertainty. Test two sessions including loss of server. Commit `feat: reconnect Gemini and protect active worktrees (#434)`.

## Integration

- [ ] Review each change locally before opening its PR. Require clean Copilot review and green checks on the latest commit before every merge.
- [ ] After assembly check the owner workflow across setup, launch, reports, messages and reconnect. Run `make lint`, `make lint-promises`, `make typecheck`, `make coverage` and the relevant end-to-end flows. Use disposable profiles for live checks and preserve the owner's settings.

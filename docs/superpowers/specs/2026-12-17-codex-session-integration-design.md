# Codex sessions in SessionHub

## Goal

An owner can install Codex support, start or resume a session and rely on the same
status, project, review and messaging tools they use with Claude. Today Codex has
launch commands and worktree trust. The daemon accepts only Claude hook events,
and the installer checks only Claude settings.

## Approaches

Installing skills and MCP alone would let Codex report progress voluntarily. That
leaves the owner guessing when Codex needs approval or stops. We chose native
Codex hooks alongside MCP. This costs a second event parser and transcript reader
but keeps the existing terminal, daemon and shared session state.

## Installation

The desktop Install action and CLI let the owner select Claude, Codex or both.
Keep existing Claude defaults for scripts. Show each integration separately,
including missing prerequisites, partial setup, repair and removal. A Codex-only
install works without Claude. Use the selected Codex home, defaulting to
CODEX_HOME or ~/.codex, consistently for setup, launch, resume and discovery.

Check PATH for executable files without starting either agent. Suggest the available
agents in the sidebar and interactive installer. Explicit agent choices still work
when an executable is outside PATH. Before an interactive launch, check the selected
profile and offer setup, a one-time skip or cancellation. Never guess a dynamic
configuration folder. Keep unattended starts free of prompts.

- Install the shared sessionhub and sessionhub-project SKILL.md files under
  ~/.agents/skills. Share them across Codex homes and retain them while another
  managed home uses them. Check both contents and discovery settings.
- Register the packaged or development CLI with its existing arguments followed
  by mcp as a stdio server named sessionhub in config.toml. Forward
  SESSIONHUB_SESSION explicitly through env_vars. Preserve the existing daemon
  connection settings and allow the server time to finish the 90-second done check.
- Merge named SessionHub commands into the user hooks configuration. Show any
  required hook review in Codex and instructions to restart. Never approve hooks,
  change sandbox policy or grant project trust during installation.
- Track ownership per component. Repeated installs converge, including after
  CLI relocation. Validate before atomic writes, preserve unrelated entries and
  comments, report malformed files and conflicting names, and leave edited files
  intact on removal. Report each failed component and let repair retry safely.
  Distinguish files present from hooks enabled and verified at runtime.

## Session behavior

Translate each agent's payloads into shared turn handling. Keep Claude parsing,
hook responses and existing installs compatible. For Codex use the main thread's
SessionStart to record the resume ID and transcript path. Supply the session,
worktree, review and project instructions as additional context on startup,
resume and compaction. Avoid overwriting user instructions. Provide a prompt
fallback if hooks are unavailable and show degraded tracking in the desktop.

Resolve managed sessions by the existing environment and process checks. Scope
external discovery by agent and native thread ID. Mirror Claude's external session
visibility without injecting managed instructions or stop reminders. Ignore
subagent events for parent state. Reject stale events from replaced terminals.

UserPromptSubmit starts work. PreToolUse and PostToolUse update activity and
deliver pending notes where supported. PermissionRequest shows a wait and leaves
the decision to Codex. Resume work on subsequent activity. Stop applies the
existing end_turn decision, including answers, external waits and done checks.
Use Codex's stop response for bounded reminders and respect stop_hook_active.
Interrupt clears active work without marking it done. SessionEnd and terminal
exit reconcile closure. Use observed state for desktop alerts. Avoid inferring
approval or success from silence.

Read Codex rollout records separately for prompt and answer recovery, review
thread replies and restart reconciliation. Deduplicate replayed events and ignore
incomplete records. Missing transcripts leave the last confirmed state visible.
Use the same MCP tools and family access checks for both agents. Keep Codex's
existing worktree trust rules. Refuse untrusted review launches if repository
hooks and MCP servers cannot be isolated safely.

## Limits and verification

Target Codex CLI with native hooks, starting with 0.178.0. Exact Claude notification
events, identical transcript formats and other Codex clients are outside scope.
The implementer may choose parser libraries and internal module boundaries.

Use isolated homes to exercise install twice, upgrade, concurrent edits, repair,
removal and preservation of foreign settings. Verify actual Codex discovery of
both skills and the MCP server. Run two sessions in the same folder and confirm
read_status and report_status reach the correct session. Exercise resume,
permission waits, interrupt, stop reminders, project notes, daemon restart and
external sessions with recorded Codex events and a live CLI smoke test. Check
that disabled hooks degrade visibly, untrusted code stays isolated and Claude
behavior remains unchanged.

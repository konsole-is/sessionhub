---
feature: agent-default-models
spec: docs/superpowers/specs/2026-12-22-agent-default-models-design.md
plan: docs/superpowers/plans/2026-12-22-agent-default-models-plan.md
tracking_issue: 399
feature_branch: feat/agent-default-models
status: review
---

# Default agent models

## Phases

One change for #399 covers discovery, settings and launch.

## PRs / worktrees

| Issue | Branch                    | Worktree path          | PR      | Status      |
| ----- | ------------------------- | ---------------------- | ------- | ----------- |
| #399  | feat/agent-default-models | ../sessionhub-91863600 | pending | in-progress |

## Resume checklist

Read the spec and plan. Check the branch and git status. Review locally before opening a PR. Request Copilot reviews until clean. Wait for Sessionhub to report green checks on the latest commit before merge.

## Local review

Review base `ead00a1f4283507ba323be84ed7668d69057f427`. Five rounds found issues. No findings declined.

1. Validate model arguments on save and use the configuration folder of the agent.
2. Use the configured executable for absolute paths and refuse relative paths for discovery.
3. Offer manual entry for commands that can change the model source. Explain custom model arguments.
4. Accept an explicit `--no-daemon` for Codex and filter variables from a parent Claude session.
5. Discard stale lists and restart messages when a refresh fails.

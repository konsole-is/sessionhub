---
feature: spawn-sibling-sessions
spec: docs/superpowers/specs/2026-12-22-spawn-sibling-sessions-design.md
plan: docs/superpowers/plans/2026-12-22-spawn-sibling-sessions-plan.md
tracking_issue: 381
status: review
---

# Spawn sibling sessions

## Phases

One change for #381. The owner authorized autonomous issue and PR creation, local review before opening, and repeated Copilot reviews. Merge only with clean review and all latest checks green.

## PRs / worktrees

| Issue | Branch                      | Worktree path          | PR base | Status      |
| ----- | --------------------------- | ---------------------- | ------- | ----------- |
| #381  | feat/spawn-sibling-sessions | ../sessionhub-525d053a | main    | in-progress |

## Local review

Rounds so far: 3

Review base: e732c76cc9f10042292aef4f9f2271f93bbf227a

The first two rounds caught worktree admission and ownership errors. The third found no defects.

## Pending snapshot

The implementation passed local review, the full suite, end-to-end tests, type checks, lint and the build. Open the PR against main, then handle the automatic Copilot reviews and CI results through Sessionhub. Remove the plan and state after green checks and verify the resulting head.

## Resume checklist

Read the state, plan and spec. Check the current branch and worktree. Follow the pending snapshot.

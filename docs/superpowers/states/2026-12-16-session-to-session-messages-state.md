---
feature: session-to-session-messages
spec: docs/superpowers/specs/2026-12-16-session-to-session-messages-design.md
plan: docs/superpowers/plans/2026-12-16-session-to-session-messages-plan.md
tracking_issue: #129
status: in-progress
---

# Messages between a session and its child sessions: orchestration state

## Phases

- Phase 1 (single PR): `#129`

## PRs / worktrees

| Issue | Branch                           | Worktree path | PR (→ base)       | Status      |
| ----- | -------------------------------- | ------------- | ----------------- | ----------- |
| #129  | feat/session-to-session-messages | main checkout | not opened → main | in-progress |

## Contracts

None: one PR, sequential tasks.

## Bubble-up log

- _No concerns yet._

## Pending snapshot

1. Implement Tasks 1 to 3 of the plan natively (superpowers:executing-plans).
2. Open the PR with `Fixes #129` (feature-dev-workflow:opening-a-pull-request).
3. Review it locally until clean, then merge it. The owner granted the merge on 2026-12-16.
4. Delete this state file and the plan in the last commit before the merge.

## Resume checklist

Invoke `feature-dev-workflow:resuming-a-feature`, which reads this file, the plan and the spec, checks the PR on GitHub, and works the pending snapshot.

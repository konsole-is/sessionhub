---
feature: archive-keeps-children
spec: docs/superpowers/specs/2026-12-17-archive-keeps-children-design.md
plan: docs/superpowers/plans/2026-12-17-archive-keeps-children-plan.md
tracking_issue: '#188'
status: planning
---

# Archive keeps running sessions: orchestration state

## Phases

- Phase 1: #188, one PR to `main`. Task 1 (daemon and protocol), then Task 2 (dialog), then Task 3 (docs).

## PRs / worktrees

| Issue | Branch                      | Worktree path                                        | PR (to base) | Status      |
| ----- | --------------------------- | ---------------------------------------------------- | ------------ | ----------- |
| #188  | feat/archive-keeps-children | /home/aegir/Documents/konsole-is/sessionhub-7786893b |              | in-progress |

## Contracts

None. The work is sequential.

## Bubble-up log

- No concerns yet.

## Pending snapshot

- Implement Task 1 of the plan in the worktree above, with `superpowers:test-driven-development`.
- Then Task 2 and Task 3, the checkpoint of `feature-dev-workflow:developing-a-feature` Step 5, and the PR with `Closes #188`.
- The merge to `main` is the owner's.

## Resume checklist

Invoke `feature-dev-workflow:resuming-a-feature`. It reads this file, the plan and the spec, checks the PR on GitHub, and works the pending snapshot.

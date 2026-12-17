---
feature: archive-keeps-children
spec: docs/superpowers/specs/2026-12-17-archive-keeps-children-design.md
plan: docs/superpowers/plans/2026-12-17-archive-keeps-children-plan.md
tracking_issue: '#188'
status: review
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

- Tasks 1 to 3 of the plan are done. Task 3 changed nothing: no doc describes what an archive does to the sessions below.
- Open the PR to `main` with `Closes #188` (`feature-dev-workflow:opening-a-pull-request`).
- After CI is green on the PR, delete the plan and this file in the last commit. The spec stays: the repository has no `docs/adrs/`.
- The merge to `main` is the owner's.

## Resume checklist

Invoke `feature-dev-workflow:resuming-a-feature`. It reads this file, the plan and the spec, checks the PR on GitHub, and works the pending snapshot.

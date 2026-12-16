---
feature: phases-beside-terminal
spec: docs/superpowers/specs/2026-12-16-phases-beside-terminal-design.md
plan: docs/superpowers/plans/2026-12-16-phases-beside-terminal-plan.md
tracking_issue: #127
status: planning
---

# Phases beside the agent terminal: orchestration state

## Phases

- **Phase 1 (single PR)**: `#127`

## PRs / worktrees

| Issue | Branch                      | Worktree path                            | PR (→ base)       | Status      |
| ----- | --------------------------- | ---------------------------------------- | ----------------- | ----------- |
| #127  | feat/phases-beside-terminal | .claude/worktrees/phases-beside-terminal | not opened → main | in-progress |

## Contracts

None: one PR, sequential tasks.

## Bubble-up log

- _No concerns yet._

## Pending snapshot

1. Implement Tasks 1 to 5 of the plan natively in the worktree (superpowers:executing-plans).
2. Open the PR with `Fixes #127` (feature-dev-workflow:opening-a-pull-request).
3. Review it locally until clean, then merge it. The owner granted the merge on 2026-12-16.
4. Delete this state file and the plan in the last commit before the merge.

## Resume checklist

Invoke `feature-dev-workflow:resuming-a-feature`, which reads this file, the plan and the spec, checks the PR on GitHub, and works the pending snapshot.

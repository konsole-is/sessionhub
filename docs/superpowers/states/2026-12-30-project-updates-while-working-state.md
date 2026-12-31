---
feature: project-updates-while-working
spec: docs/superpowers/specs/2026-12-30-project-updates-while-working-design.md
plan: docs/superpowers/plans/2026-12-30-project-updates-while-working-plan.md
tracking_issue: 659
sub_pr_target: main
sub_pr_approval: autonomous
status: in-progress
---

# Project updates while sessions work

## PRs / worktrees

| Issue | Plan step | Branch                                | Worktree               | PR   | Status |
| ----- | --------- | ------------------------------------- | ---------------------- | ---- | ------ |
| #660  | 1         | fix/accept-decision-after-plan-change |                        | #673 | merged |
| #661  | 2         | feat/waiting-decision-tags            |                        | #676 | merged |
| #662  | 3         | feat/project-update-reminder          |                        | #680 | merged |
| #664  | 4         | feat/early-proposal-note              |                        | #686 | merged |
| #665  | 5         | feat/project-review-at-done           | ../sessionhub-76c3390a | #687 | doing  |

## Pending snapshot

1. The owner agreed to the design on 2026-12-30.
2. The owner accepted decisions 002 and 001 with a workaround, so nothing in the project waits for the fix.
3. On 2026-12-30 the owner gave the grant for this work: file issues and PRs without asking, review locally before a PR opens, request Copilot reviews until one is clean before a merge, and merge only with green checks on the latest commit. Ask only when an answer changes the agreed design in a large way.

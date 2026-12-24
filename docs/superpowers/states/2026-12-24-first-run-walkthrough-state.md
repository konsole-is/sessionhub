---
feature: first-run-walkthrough
spec: docs/superpowers/specs/2026-12-24-first-run-walkthrough-design.md
plan: docs/superpowers/plans/2026-12-24-first-run-walkthrough-plan.md
tracking_issue: 435
sub_pr_target: main
sub_pr_approval: manual
status: in-progress
---

# First-run walkthrough: setup and three tours

## Phases

- Phase 1, the first version: #436, #437, #438, #439, #440
- Phase 2, the reviews tour: #441
- Phase 3, the projects tour: #442. On hold until the owner finishes the evaluation of projects

## PRs / worktrees

| Issue | Plan steps | Branch                     | Worktree               | PR  | Status      |
| ----- | ---------- | -------------------------- | ---------------------- | --- | ----------- |
| #436  | 1          | feat/first-run-walkthrough | ../sessionhub-0c0ab331 |     | in progress |
| #437  | 2, 3       | feat/first-run-walkthrough | ../sessionhub-0c0ab331 |     | in progress |
| #438  | 4          |                            |                        |     | not-started |
| #439  | 5, 6       |                            |                        |     | not-started |
| #440  | 7          |                            |                        |     | not-started |
| #441  | 8, 9       |                            |                        |     | not-started |
| #442  | 10, 11     |                            |                        |     | on hold     |

The PR of #436 also carries the design, the plan and this file.

## Pending snapshot

1. Build the cards, the fake bridge and the sessions tour on `feat/first-run-walkthrough`, and show them in Storybook.
2. Change the stories with the owner until the owner approves them. Nothing merges before that (owner, 2026-12-24).
3. Then wire the tour into the live app, which is the rest of step 1, and step 3. The owner approves each merge.

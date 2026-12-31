---
feature: autoreview
spec: docs/superpowers/specs/2026-12-30-autoreview-design.md
plan: docs/superpowers/plans/2026-12-30-autoreview-plan.md
tracking_issue: '#654'
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: foundational-wave
---

# Autoreview: orchestration state

The owner granted issues, PRs and merges on 2026-12-30: local review until satisfied, Copilot until clean, and a merge only with every CI check on the latest commit green.

## Phases

Sequential: #655, then #656, then #657.

## PRs / worktrees

| Issue | Branch                 | PR (→ base) | Status           |
| ----- | ---------------------- | ----------- | ---------------- |
| #655  | feat/autoreview        | → main      | merged (#684)    |
| #656  | feat/autoreview-follow | → main      | in-review (#689) |
| #657  | feat/autoreview-app    | → main      | not-started      |

## Bubble-up log

- Decided without the owner: autoreview can take back its own approval, as the design recommends.
- A push that breaks a settled concern after an approval counts as a problem: the agent replies although the author wrote nothing, and takes the approval back.
- An answer of the owner in the chat also starts the count of replies again.

## Pending snapshot

- #656: Tasks 5 to 7 on `feat/autoreview-follow`. Then the PR, Copilot until clean, and the merge on green CI. Then #657 off the new `main`.

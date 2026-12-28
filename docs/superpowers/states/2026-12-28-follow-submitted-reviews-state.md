---
feature: follow-submitted-reviews
spec: docs/superpowers/specs/2026-12-28-follow-submitted-reviews-design.md
plan: docs/superpowers/plans/2026-12-28-follow-submitted-reviews-plan.md
tracking_issue: 549
sub_pr_target: main
sub_pr_approval: autonomous
sub_pr_review_loop: on
status: in-progress
---

# Follow submitted reviews

## Phases

- Phase 1, without new work of the agent: #550, #551, #552, #553
- Phase 2, the agent follows the review: #554, #555, #556, #557
- Phase 3, the tour and the docs: #558

## PRs / worktrees

| Issue | Plan task | Branch                        | Worktree               | PR   | Status      |
| ----- | --------- | ----------------------------- | ---------------------- | ---- | ----------- |
| #550  | 1         | feat/follow-submitted-reviews | ../sessionhub-69e53f29 | #561 | in-review   |
| #551  | 2         | feat/review-ends              | ../sessionhub-69e53f29 | #562 | in-review   |
| #552  | 3         |                               |                        |      | not-started |
| #553  | 4         |                               |                        |      | not-started |
| #554  | 5         |                               |                        |      | not-started |
| #555  | 6         |                               |                        |      | not-started |
| #556  | 7         |                               |                        |      | not-started |
| #557  | 8         |                               |                        |      | not-started |
| #558  | 9         |                               |                        |      | not-started |

The PR of #550 also carries the design, the plan and this file.

## Contracts

| Name             | Realized in | Status  |
| ---------------- | ----------- | ------- |
| `review-concern` | #552        | pending |
| `thread-block`   | #552        | pending |
| `assessment`     | #554        | pending |
| `follow-config`  | #554        | pending |

## Bubble-up log

- _No concerns yet._

## Pending snapshot

1. The owner approved the design on 2026-12-28 and granted autonomy: issues, pull requests and merges without a question. A pull request needs a local review before it opens. A merge needs a clean Copilot review and green checks on the latest commit.
2. Build the tasks in the order of the plan.

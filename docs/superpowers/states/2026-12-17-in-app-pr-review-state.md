---
feature: in-app-pr-review
spec: docs/superpowers/specs/2026-12-17-in-app-pr-review-design.md
plan: docs/superpowers/plans/2026-12-17-in-app-pr-review-plan.md
tracking_issue: '#171'
feature_branch: feat/in-app-pr-review
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: foundational-wave
---

# In-app pull request review: orchestration state

## Phases

- Phase 1 (foundational): #172
- Phase 2 (parallel): #173, #174, #177, #178
- Phase 3: #175 (after #173)
- Phase 4: #176 (after #175)

## PRs / worktrees

| Issue | Branch                      | Worktree path                                               | PR (to base) | Status      |
| ----- | --------------------------- | ----------------------------------------------------------- | ------------ | ----------- |
| #172  | feat/review-protocol        | /home/aegir/Documents/konsole-is/sessionhub-review-protocol | #180 → main  | draft       |
| #173  | feat/review-session-start   |                                                             |              | not-started |
| #174  | feat/review-candidates      |                                                             |              | not-started |
| #175  | feat/review-comments-submit |                                                             |              | not-started |
| #176  | feat/review-new-commits     |                                                             |              | not-started |
| #177  | feat/reviews-sidebar        |                                                             |              | not-started |
| #178  | feat/review-view            |                                                             |              | not-started |

## Contracts

| Name              | Realization       | Realized in | Status  |
| ----------------- | ----------------- | ----------- | ------- |
| `review-protocol` | pre-merge stub PR | #172        | pending |
| `review-messages` | pre-merge stub PR | #172        | pending |
| `review-store`    | sequential        | #173        | pending |

## Bubble-up log

- No concerns yet.

## Pending snapshot

Owner grant (2026-12-17): work autonomously; file issues and open PRs; review locally until satisfied before opening each PR; request Copilot reviews until clean; merge once clean. Sub-PR target chosen: main.

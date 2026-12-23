---
feature: review-comments-in-one-view
spec: docs/superpowers/specs/2026-12-23-review-comments-in-one-view-design.md
plan: docs/superpowers/plans/2026-12-23-review-comments-in-one-view-plan.md
tracking_issue: pending
sub_pr_target: main
sub_pr_review_loop: on
sub_pr_approval: autonomous
status: implementing
---

# Review comments in one view

The owner approved the design on 2026-12-23 and asked for autonomous delivery: local review, clean Copilot reviews, and a merge by the agent when CI is green. A push requests the Copilot review by itself.

## Pull requests

| Part                                    | Branch                    | PR  | Status      |
| --------------------------------------- | ------------------------- | --- | ----------- |
| 1 Tell comments apart in Changes        | feat/review-comment-kinds |     | in progress |
| 2 Decide on a review in one view        |                           |     | next        |
| 3 Discuss a comment with the agent      |                           |     | next        |
| 4 Read sent reviews and answer comments |                           |     | next        |
| 5 Show and announce new comments        |                           |     | next        |

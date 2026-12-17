---
feature: in-app-pr-review
spec: docs/superpowers/specs/2026-12-17-in-app-pr-review-design.md
plan: docs/superpowers/plans/2026-12-17-in-app-pr-review-plan.md
tracking_issue: '#171'
feature_branch: feat/in-app-pr-review
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: wave-2
---

# In-app pull request review: orchestration state

## Phases

- Phase 1 (foundational): #172
- Phase 2 (parallel): #173, #174, #177, #178
- Phase 3: #175 (after #173)
- Phase 4: #176 (after #175)

## PRs / worktrees

| Issue | Branch                      | Worktree path                                                    | PR (to base) | Status                          |
| ----- | --------------------------- | ---------------------------------------------------------------- | ------------ | ------------------------------- |
| #172  | feat/review-protocol        | /home/aegir/Documents/konsole-is/sessionhub-review-protocol      | #180 → main  | self-merged                     |
| #173  | feat/review-session-start   | /home/aegir/Documents/konsole-is/sessionhub-review-session-start |              | pushed, PR blocked by auto mode |
| #174  | feat/review-candidates      | /home/aegir/Documents/konsole-is/sessionhub-review-candidates    | #183 → main  | self-merged                     |
| #175  | feat/review-comments-submit |                                                                  |              | not-started                     |
| #176  | feat/review-new-commits     |                                                                  |              | not-started                     |
| #177  | feat/reviews-sidebar        | /home/aegir/Documents/konsole-is/sessionhub-reviews-sidebar      | #184 → main  | self-merged                     |
| #178  | feat/review-view            | /home/aegir/Documents/konsole-is/sessionhub-review-view          | #185 → main  | draft                           |

## Contracts

| Name              | Realization       | Realized in | Status  |
| ----------------- | ----------------- | ----------- | ------- |
| `review-protocol` | pre-merge stub PR | #180        | locked  |
| `review-messages` | pre-merge stub PR | #180        | locked  |
| `review-store`    | sequential        | #173        | pending |

## Bubble-up log

- 2026-12-17: Copilot on #185 found that `threads.create` from the review view ("Ask the review session") carries no expected head, so after a re-pin a private question, and a later "Turn into a comment", could point at the wrong lines. Nothing re-pins before #176, so #185 declined it. Decision: #176, which moves the pins, adds an optional `head` to `threads.create`, refused with `outdated` in a review session when it is not the pinned head, and the review view sends `view.head`. Propagation: the #176 dispatch prompt carries this.
- 2026-12-17: Copilot on #185 found that `reviews.readFile` reads the current pin, so a re-pin between `reviews.get` and a file read caches new content under the old commit. Decision: #185 adds an optional `at?: string` to `reviews.readFile` (the expected pinned commit of that side; `outdated` when it is not the current pin) and refetches the review on `outdated`. Propagation: #173 implements the daemon check in `readFile` once #185's protocol line is on main (or adds the identical line when it merges first).
- 2026-12-17: Copilot on #180 asked for a head on addDraft, updateComment and submit, nullable reply lines, and a base side on readFile. Applied in #180 and in the plan's Tasks 1, 3, 4, 7, 9, 13 and 14. An evaluator also noted that #175 should document the other refusals (unknown replyTo, line edit without head, a submitted comment, approve on own PR, merged or closed PR) in the doc comments when it builds the handlers; carried into the #175 dispatch.

## Pending snapshot

Owner grant (2026-12-17): work autonomously; file issues and open PRs; review locally until satisfied before opening each PR; request Copilot reviews until clean; merge once clean. Sub-PR target chosen: main.

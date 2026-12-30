---
feature: project-autopilot
spec: docs/superpowers/specs/2026-12-30-project-autopilot-design.md
plan: docs/superpowers/plans/2026-12-30-project-autopilot-plan.md
tracking_issue: 658
feature_branch: feat/project-autopilot
feature_worktree: ../sessionhub-502f2063
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: foundational-wave
---

# Project autopilot

## Phases

1. Record dependencies and repository choices in #663.
2. Schedule sessions from those declarations in #666.
3. Enable the owner controls in #667.

## PRs and worktrees

| Issue | Branch                                       | Worktree               | Pull request | Status      |
| ----- | -------------------------------------------- | ---------------------- | ------------ | ----------- |
| #663  | feat/project-autopilot--declare-dependencies | ../sessionhub-502f2063 | main         | in-progress |
| #666  | feat/project-autopilot--schedule-sessions    | After #663             | main         | not-started |
| #667  | feat/project-autopilot--owner-controls       | After #666             | main         | not-started |

## Contracts

The first two changes each supply the next change with a tested protocol. The plan lists the types. Merge each producer before branching its consumer.

## Decisions and review

- Decision 002 approved the scheduling model. The owner selected an explicit repository per step for projects with several repositories. Decision 003 records this amendment.
- The owner authorized autonomous issue and PR work. Review locally before opening. Request Copilot again after addressing comments. Merge only with a clean review and all checks green on the latest commit.
- PR #652 added manual start controls on the project page. Keep them available when adding autopilot in #667.

## Local review

Rounds so far: 2

The first review of #663 started at 9d408873. A request without a step ID raised an internal error. The second pass verified that the daemon rejects the request and leaves the plan intact. The implementation and tests are in c5c6dd27.

No declined findings.

## Pending snapshot

- [x] File #658 and link #663, #666 and #667.
- [x] Implement #663, exercise declaration and replay, run verification and review locally.
- [ ] Open the PR for #663. Follow Sessionhub for checks and comments.
- [ ] Repeat for #666, then #667. Verify the complete flow with scripted agents.

## Resume checklist

Read the plan and design, compare the live branches with `git worktree list`, inspect `git status -sb` and use the GitHub CLI to verify the PR heads. Keep the table current and follow the feature development workflow for the next unchecked item.

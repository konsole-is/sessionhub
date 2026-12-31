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
status: scheduling
---

# Project autopilot

## Phases

1. Record dependencies and repository choices in #663.
2. Schedule sessions from those declarations in #666.
3. Enable the owner controls in #667.

## PRs and worktrees

| Issue | Branch                                       | Worktree               | Pull request | Status      |
| ----- | -------------------------------------------- | ---------------------- | ------------ | ----------- |
| #663  | feat/project-autopilot--declare-dependencies | ../sessionhub-502f2063 | #674 → main  | self-merged |
| #666  | feat/project-autopilot--schedule-sessions    | ../sessionhub-502f2063 | main         | in-progress |
| #667  | feat/project-autopilot--owner-controls       | After #666             | main         | not-started |

## Contracts

PR #674 supplied the declaration and repository selectors in 74592c38. The scheduler uses that contract. Merge the scheduler before branching the desktop controls.

## Decisions and review

- Decision 002 approved the scheduling model. The owner selected an explicit repository per step for projects with several repositories. Decision 003 records this amendment.
- The owner authorized autonomous issue and PR work. Review locally before opening. Request Copilot again after addressing comments. Merge only with a clean review and all checks green on the latest commit.
- PR #652 added manual start controls on the project page. Keep them available when adding autopilot in #667.

## Local review

Rounds so far: 3

The local review of #666 started at 74592c38. A provider could change the spacing in a wait message. A refused resume could take the only free slot. Cleanup after a failed launch could start the same steps again. The scheduler now recognizes both displays of the same wait, gives other work the free slot and holds the steps through cleanup. A further pass checked that the daemon records launch failures through the project rules.

The first review of #663 found a request without a step ID that raised an internal error. The second pass verified that the daemon rejects the request and leaves the plan intact. Copilot found no issues on 8522874e. All 15 checks passed after an Ubuntu rerun.

No declined findings.

## Bubble-up log

- 2026-12-31. A session with a draft cannot always receive a resume message. The scheduler leaves the draft alone and offers the slot to other ready work. A regression test covers this case.
- 2026-12-30. A project change note could wake a session during a dependency wait. Keep the note for the next read. Wait until the Stop hook returns before resuming the session. The scheduler author added tests for both cases.

## Pending snapshot

- [x] File #658 and link #663, #666 and #667.
- [x] Implement #663, exercise declaration and replay, run verification and review locally.
- [x] Open and merge #674 for #663.
- [x] Implement and review #666. Verify starts and resumes with scripted agents.
- [ ] Open the PR for #666 and wait for Copilot and CI before merging it.
- [ ] Repeat for #667. Verify the complete flow.

## Resume checklist

Read the plan and design, compare the live branches with `git worktree list`, inspect `git status -sb` and use the GitHub CLI to verify the PR heads. Keep the table current and follow the feature development workflow for the next unchecked item.

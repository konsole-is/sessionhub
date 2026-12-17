---
feature: keyboard-reach-everywhere
spec: docs/superpowers/specs/2026-12-17-keyboard-reach-everywhere-design.md
plan: docs/superpowers/plans/2026-12-17-keyboard-reach-everywhere-plan.md
tracking_issue: #236
sub_pr_approval: manual
sub_pr_review_loop: off
sub_pr_target: main
status: foundational-wave
---

# Keyboard reach everywhere: orchestration state

Settings came from standing instructions: the owner merges every pull request (autonomy grant of 2026-12-17), and reviews are local, not Copilot loops. So the four pull requests form one linear stack on `main`, built one after the other in the session worktree, and the owner merges each.

## Phases

- Phase 1 (foundational): #237
- Phase 2 (consumers, sequential): #238, #239, #240

## PRs / worktrees

| Issue | Branch                            | Worktree path                                        | PR (to base) | Status      |
| ----- | --------------------------------- | ---------------------------------------------------- | ------------ | ----------- |
| #237  | feat/keyboard-parts-and-page-zone | /home/aegir/Documents/konsole-is/sessionhub-b4aa8b1a | not opened   | in-progress |
| #238  | feat/keyboard-git-tab             | same                                                 | not opened   | not-started |
| #239  | feat/keyboard-changes-review      | same                                                 | not opened   | not-started |
| #240  | feat/keyboard-phases-and-headers  | same                                                 | not opened   | not-started |

## Stacks

- Stack `keyboard`: worktree /home/aegir/Documents/konsole-is/sessionhub-b4aa8b1a, trunk `main`
  1. #237 feat/keyboard-parts-and-page-zone: sequential, produces the hooks
  2. #238 feat/keyboard-git-tab: sequential, consumes the hooks
  3. #239 feat/keyboard-changes-review: sequential, consumes the hooks
  4. #240 feat/keyboard-phases-and-headers: sequential, consumes the hooks and changes the zone map

## Contracts

| Name            | Realization              | Realized in | Status  |
| --------------- | ------------------------ | ----------- | ------- |
| `useParts`      | code in the bottom layer | #237        | pending |
| part attributes | data-only                | n/a         | locked  |
| `useArrowList`  | code in the bottom layer | #237        | pending |

## Bubble-up log

- _No concerns yet._

## Local review

- _Not run yet._

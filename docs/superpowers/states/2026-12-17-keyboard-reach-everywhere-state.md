---
feature: keyboard-reach-everywhere
spec: docs/superpowers/specs/2026-12-17-keyboard-reach-everywhere-design.md
plan: docs/superpowers/plans/2026-12-17-keyboard-reach-everywhere-plan.md
tracking_issue: #236
sub_pr_approval: manual
sub_pr_review_loop: off
sub_pr_target: main
status: consumers
---

# Keyboard reach everywhere: orchestration state

Settings came from standing instructions: the owner merges every pull request (autonomy grant of 2026-12-17), and reviews are local, not Copilot loops. So the four pull requests form one linear stack on `main`, built one after the other in the session worktree, and the owner merges each.

## Phases

- Phase 1 (foundational): #237
- Phase 2 (consumers, sequential): #238, #239, #240

## PRs / worktrees

| Issue | Branch                            | Worktree path                                        | PR (to base) | Status             |
| ----- | --------------------------------- | ---------------------------------------------------- | ------------ | ------------------ |
| #237  | feat/keyboard-parts-and-page-zone | /home/aegir/Documents/konsole-is/sessionhub-b4aa8b1a | #242 (main)  | open, head 84d8d4b |
| #238  | feat/keyboard-git-tab             | same                                                 | #243 (#242)  | open               |
| #239  | feat/keyboard-changes-review      | same                                                 | #245 (#243)  | open               |
| #240  | feat/keyboard-phases-and-headers  | same                                                 | #246 (#245)  | open               |

## Stacks

- Stack `keyboard`: worktree /home/aegir/Documents/konsole-is/sessionhub-b4aa8b1a, trunk `main`
  1. #237 feat/keyboard-parts-and-page-zone: sequential, produces the hooks
  2. #238 feat/keyboard-git-tab: sequential, consumes the hooks
  3. #239 feat/keyboard-changes-review: sequential, consumes the hooks
  4. #240 feat/keyboard-phases-and-headers: sequential, consumes the hooks and changes the zone map

## Contracts

| Name            | Realization              | Realized in | Status |
| --------------- | ------------------------ | ----------- | ------ |
| `useParts`      | code in the bottom layer | #237        | locked |
| part attributes | data-only                | n/a         | locked |
| `useArrowList`  | code in the bottom layer | #237        | locked |

## Bubble-up log

- `FilterMenu` is a part of its own (`data-part` on its root), so every view with parts reaches its menus with Shift and an arrow. A wrapper div would change the width of the menu button.
- #239 extends `useParts`: a part that holds parts still counts when it has a control of its own (the code, with threads between its lines), a move starts from the innermost part, and `useOwnMoves` leaves a move that an inner handler took. Parts of #242 and #243 keep their behavior.
- Threads, drafts, proposals and conversation entries take the focus themselves, because the app runs no move from a text field.
- #240 adds header zones. A move to a zone with nothing to focus goes on to the next zone in the same direction, at most four hops. A shell tab opens when it takes the focus, because the app now runs the arrows in the shell tab strip.

## Local review

- #242: reviewed by the orchestrator. One fix: a part marked `data-part-self` takes the focus before its current item.
- #238: reviewed by the orchestrator, no findings.
- #239: reviewed by the orchestrator. One fix: a part marked `data-part-self` counts only while it holds no parts.
- #240: reviewed by the orchestrator, no findings.

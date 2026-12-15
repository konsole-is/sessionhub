---
feature: keyboard-navigation-settings
spec: docs/superpowers/specs/2026-12-14-keyboard-navigation-settings-design.md
plan: docs/superpowers/plans/2026-12-14-keyboard-navigation-settings-plan.md
tracking_issue: #34
feature_branch: feat/keyboard-navigation-settings
feature_worktree: .claude/worktrees/keyboard-navigation-settings
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: foundational-wave
---

# Keyboard navigation and a Settings page — orchestration state

## Phases

- **Phase 1** — `#35` shortcuts and the More menu
- **Phase 2** — `#36` movement between zones
- **Phase 3** — `#37` shell columns with tabs
- **Phase 4** — `#38` the Settings page

The PRs run one after the other. Each one merges into main before the next starts. The first PR is built on `feat/keyboard-navigation-settings`, so the spec, the plan and this file reach main with it.

## PRs / worktrees

| Issue | Branch                            | Worktree path                                  | PR (→ base) | Status      |
| ----- | --------------------------------- | ---------------------------------------------- | ----------- | ----------- |
| #35   | feat/keyboard-navigation-settings | .claude/worktrees/keyboard-navigation-settings | → main      | in-progress |
| #36   | feat/focus-zones                  | .claude/worktrees/focus-zones                  | → main      | not-started |
| #37   | feat/shell-columns-tabs           | .claude/worktrees/shell-columns-tabs           | → main      | not-started |
| #38   | feat/settings-page                | .claude/worktrees/settings-page                | → main      | not-started |

## Contracts

None: the PRs are sequential, and each builds on the interfaces that the previous one merged.

## Bubble-up log

- _No concerns yet._

## Pending snapshot

- The owner granted filing issues, opening PRs, running a review loop on each and merging, without asking.

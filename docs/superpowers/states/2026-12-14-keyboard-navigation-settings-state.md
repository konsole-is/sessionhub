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
status: consumer-wave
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
| #35   | feat/keyboard-navigation-settings | .claude/worktrees/keyboard-navigation-settings | #39 → main  | merged      |
| #36   | feat/focus-zones                  | .claude/worktrees/focus-zones                  | #40 → main  | merged      |
| #37   | feat/shell-columns-tabs           | .claude/worktrees/shell-columns-tabs           | #41 → main  | merged      |
| #38   | feat/settings-page                | .claude/worktrees/settings-page                | → main      | in-progress |

## Contracts

None: the PRs are sequential, and each builds on the interfaces that the previous one merged.

## Bubble-up log

- PR #39: the archive shortcut always confirms; macOS rename and archive defaults are Control+Option+R and Control+Option+A; text fields keep keys with Alt and no Meta; the More menu does not yet show or run the single letters, which PR 2 adds.
- PR #40: Ctrl+1/2/3 move the focus; Overview and Changes scrollers take the focus on a click (`data-main-scroller`); a move from <body> starts at the agent terminal or the open panel; a shell that closes hands the focus to the shell on its left. The owner asked for local review instead of reviewer-agent rounds from PR 3 on.
- The owner asked for drag handles to resize the agent terminal and the shell columns. Issue #37 holds it, with a decision comment; PR 3 builds it.

## Pending snapshot

- The owner granted filing issues, opening PRs, running a review loop on each and merging, without asking.

---
feature: customizable-themes
spec: docs/superpowers/specs/2026-12-24-customizable-themes-design.md
plan: docs/superpowers/plans/2026-12-24-customizable-themes-plan.md
tracking_issue: 447
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: foundational-wave
---

# Customizable themes

## Phases

- Each issue is one pull request into `main`. They run one after the other, because each one builds on the one before.

## PRs / worktrees

| Issue | Branch                   | Worktree               | PR      | Status      |
| ----- | ------------------------ | ---------------------- | ------- | ----------- |
| #448  | feat/customizable-themes | ../sessionhub-d8bab823 | pending | in-progress |
| #449  | feat/pick-a-theme        | ../sessionhub-d8bab823 | pending | planned     |
| #450  | feat/agent-themes        | ../sessionhub-d8bab823 | pending | planned     |
| #451  | feat/theme-editor        | ../sessionhub-d8bab823 | pending | planned     |
| #452  | feat/agent-drawings      | ../sessionhub-d8bab823 | pending | planned     |

The owner asked for autonomous delivery on 2026-12-24: local review before each pull request, Copilot reviews until clean, and a merge only when every check on the latest commit is green. The local branch `themes-preview` holds the approved page and editor.

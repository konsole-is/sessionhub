---
feature: speech-to-text-prompts
spec: docs/superpowers/specs/2026-12-15-speech-to-text-prompts-design.md
plan: docs/superpowers/plans/2026-12-15-speech-to-text-prompts-plan.md
tracking_issue: '#64'
feature_branch: feat/speech-to-text-prompts
feature_worktree: .claude/worktrees/speech-to-text-prompts
sub_pr_approval: autonomous
sub_pr_review_loop: off
sub_pr_target: feature-branch
status: foundational-wave
---

# Speech to text prompts: orchestration state

The owner granted on 2026-12-15: file issues, work autonomously, review every PR locally and merge when satisfied.

## Phases

- **Phase 1 (foundational)**: #66
- **Phase 2 (consumers)**: #67, #68

## PRs / worktrees

| Issue | Branch                                    | Worktree path                                          | PR (to base)                   | Status      |
| ----- | ----------------------------------------- | ------------------------------------------------------ | ------------------------------ | ----------- |
| #66   | feat/speech-to-text-prompts--shared-types | .claude/worktrees/speech-to-text-prompts--shared-types | to feat/speech-to-text-prompts | not-started |
| #67   | feat/speech-to-text-prompts--engine       | .claude/worktrees/speech-to-text-prompts--engine       | to feat/speech-to-text-prompts | not-started |
| #68   | feat/speech-to-text-prompts--ui           | .claude/worktrees/speech-to-text-prompts--ui           | to feat/speech-to-text-prompts | not-started |

## Contracts

| Name                    | Realization       | Realized in | Status  |
| ----------------------- | ----------------- | ----------- | ------- |
| `speech-bridge`         | pre-merge stub PR | #66         | pending |
| `speech-config`         | pre-merge stub PR | #66         | pending |
| `push-to-talk-shortcut` | pre-merge stub PR | #66         | pending |
| `speech-models-dir`     | data-only         | n/a         | locked  |

## Bubble-up log

- _No concerns yet._

## Pending snapshot

1. Build #66 (Tasks 1 and 2) in its worktree, open the PR into the feature branch, review it locally, merge.
2. Fan out #67 and #68 in parallel worktrees off the updated feature branch.
3. Review and merge each, then open the integration PR with `Closes #64`.

## Resume checklist

Invoke `feature-dev-workflow:resuming-a-feature`. Fallback: read this file, the plan and the spec; check each PR with `gh pr view`; check each worktree with `git status -sb`; continue from the pending snapshot.

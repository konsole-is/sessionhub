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
status: consumer-wave
---

# Speech to text prompts: orchestration state

The owner granted on 2026-12-15: file issues, work autonomously, review every PR locally and merge when satisfied.

## Phases

- **Phase 1 (foundational)**: #66
- **Phase 2 (consumers)**: #67, #68

## PRs / worktrees

| Issue | Branch                                    | Worktree path                                    | PR (to base)                       | Status      |
| ----- | ----------------------------------------- | ------------------------------------------------ | ---------------------------------- | ----------- |
| #66   | feat/speech-to-text-prompts--shared-types | (removed)                                        | #70 to feat/speech-to-text-prompts | self-merged |
| #67   | feat/speech-to-text-prompts--engine       | .claude/worktrees/speech-to-text-prompts--engine | to feat/speech-to-text-prompts     | in-progress |
| #68   | feat/speech-to-text-prompts--ui           | (removed)                                        | #76 to feat/speech-to-text-prompts | self-merged |

## Contracts

| Name                    | Realization       | Realized in | Status |
| ----------------------- | ----------------- | ----------- | ------ |
| `speech-bridge`         | pre-merge stub PR | #70         | locked |
| `speech-config`         | pre-merge stub PR | #70         | locked |
| `push-to-talk-shortcut` | pre-merge stub PR | #70         | locked |
| `speech-models-dir`     | data-only         | n/a         | locked |

## Bubble-up log

- 2026-12-16: The UI PR asked that the engine send the `error` event before it rejects `start`, and that `cancel()` resolve when no run is open. Also, a cancel during a download must not abort the download. Sent to the engine agent as engine requirements. The contract shape is unchanged.

## Pending snapshot

1. #68 merged as #76. #67 builds in its worktree. Review each PR locally (spec pass, then quality), check CI, squash-merge, close its issue.
2. Run the feature checkpoint, then open the integration PR with `Closes #64`.

## Resume checklist

Invoke `feature-dev-workflow:resuming-a-feature`. Fallback: read this file, the plan and the spec; check each PR with `gh pr view`; check each worktree with `git status -sb`; continue from the pending snapshot.

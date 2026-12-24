---
feature: gemini-antigravity
spec: docs/superpowers/specs/2026-12-24-gemini-antigravity-design.md
plan: docs/superpowers/plans/2026-12-24-gemini-antigravity-plan.md
tracking_issue: 429
feature_branch: feat/gemini-antigravity
feature_worktree: ../sessionhub-07e360e7
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: feature-branch
integration_pr: null
status: foundational-wave
---

# Gemini in Antigravity

The owner approved autonomous work, issues and PRs. Review locally until satisfied before opening each PR. Request Copilot reviews until clean. Merge only with all CI checks green on the latest commit.

## Phases

- Foundation covers #430, #431 and #432.
- Delivery and lifecycle cover #433 and #434 after the binding is available.

## PRs / worktrees

| Issue | Branch                                       | Worktree path                              | PR to feat/gemini-antigravity | Status      |
| ----- | -------------------------------------------- | ------------------------------------------ | ----------------------------- | ----------- |
| #430  | feat/gemini-antigravity--launch-models       | ../gemini-antigravity--launch-models       |                               | in-progress |
| #431  | feat/gemini-antigravity--connect-agent       | ../gemini-antigravity--connect-agent       |                               | in-progress |
| #432  | feat/gemini-antigravity--route-conversations | ../gemini-antigravity--route-conversations |                               | in-progress |
| #433  |                                              |                                            |                               | not-started |
| #434  |                                              |                                            |                               | not-started |

## Contracts

| Name            | Realization | Realized in | Status |
| --------------- | ----------- | ----------- | ------ |
| Native launch   | data-only   | plan        | locked |
| Registration    | data-only   | plan        | locked |
| Visible binding | data-only   | plan        | locked |
| Acceptance      | data-only   | plan        | locked |

## Bubble-up log

No concerns raised.

## Local review

Rounds so far: 0

No declined findings.

## Pending snapshot

1. Verify and locally review each foundation branch using the local review loop.
2. Open PRs to the feature branch and request Copilot. Wait for Sessionhub checks and review events. Resolve feedback before merging each branch.
3. Review progress, then implement delivery and recovery. Apply the same gates to the integration PR to main.

## Resume checklist

Use feature-dev-workflow:resuming-a-feature. Read the state, plan and spec. Check branch paths and unpublished commits with git worktree list and git status. Verify PR state and continue from the pending snapshot.

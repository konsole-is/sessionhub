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
- The standalone sender in #433 can run against the native CLI. Its queue and #434 use the binding from #432.

## PRs / worktrees

| Issue | Branch                                       | Worktree path                              | PR to feat/gemini-antigravity | Status      |
| ----- | -------------------------------------------- | ------------------------------------------ | ----------------------------- | ----------- |
| #430  | feat/gemini-antigravity--launch-models       | ../gemini-antigravity--launch-models       | #445                          | self-merged |
| #431  | feat/gemini-antigravity--connect-agent       | ../gemini-antigravity--connect-agent       | #446                          | in-progress |
| #432  | feat/gemini-antigravity--route-conversations | ../gemini-antigravity--route-conversations |                               | in-progress |
| #433  | feat/gemini-antigravity--deliver-messages    | ../gemini-antigravity--deliver-messages    |                               | in-progress |
| #434  | feat/gemini-antigravity--recover-sessions    | ../gemini-antigravity--recover-sessions    |                               | in-progress |

## Contracts

| Name            | Realization | Realized in | Status |
| --------------- | ----------- | ----------- | ------ |
| Native launch   | data-only   | plan        | locked |
| Registration    | data-only   | plan        | locked |
| Visible binding | data-only   | plan        | locked |
| Acceptance      | data-only   | plan        | locked |

## Bubble-up log

- #432 reserves native Gemini delivery to prevent the terminal typing fallback. #433 supplies the sender after binding.
- The sender in #433 delivered three labelled requests in sequence on Antigravity 1.6.3. The visible client kept its draft.
- #430 and #432 both guard automatic delivery. On assembly, keep the direct agy guard behind the native conversation path and detach the visible binding when the shell reports an exit.
- #434 checks the original conversation before stopping. Its restart tests cover a turn still running, a missing response and an explicit cancellation. The native CLI omits zero task counts and false confirmation flags.

## Local review

The launch PR merged at d668c32b after Copilot reported no open issues and all 12 checks passed on f501a0c5. On Linux, Antigravity 1.6.4 restored a conversation from its saved ID. Bash, Zsh, Fish and tcsh returned to their original shells after exit. Retry refused to interrupt a foreground command and replaced the idle shell, stopping its background job.

On the setup branch, signed-in and signed-out profiles selected the expected configuration folders. Native hooks ran under Bash, Zsh, Fish and Dash on Linux. Native Antigravity validation on Windows and macOS remains open. After merging the launch changes into setup, 767 selected tests passed. A preliminary check such as `agy models` no longer determines which home a later interactive session uses.

No declined findings.

## Pending snapshot

1. Wait for a clean Copilot review and green checks on the updated #446 before merging setup into the feature branch.
2. Update the routing branch with the launch changes. Keep the native guard before the custom command guard and detach the visible client on both exit markers. Verify both together and complete the same review process for routing.
3. Review progress, then bring the verified delivery and recovery changes onto their branches. The local verification checkout combines these with the foundation branches. Recheck the combined tests, including the onboarding queue and server restart. Apply the same gates to the integration PR to main.

## Resume checklist

Use feature-dev-workflow:resuming-a-feature. Read the state, plan and spec. Check branch paths and unpublished commits with git worktree list and git status. Verify PR state and continue from the pending snapshot.

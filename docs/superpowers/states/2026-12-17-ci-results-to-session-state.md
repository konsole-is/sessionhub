---
feature: ci-results-to-session
spec: docs/superpowers/specs/2026-12-17-ci-results-to-session-design.md
plan: docs/superpowers/plans/2026-12-17-ci-results-to-session-plan.md
tracking_issue: #162
feature_branch: feat/ci-results-to-session
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: planning
---

# CI results to the session: orchestration state

## Phases

- **Phase 1:** `#163` (CI results as prompts)
- **Phase 2:** `#164` (Claude hook note), after `#163` merges

## PRs / worktrees

| Issue | Branch                       | Worktree path                                            | PR (→ base) | Status      |
| ----- | ---------------------------- | -------------------------------------------------------- | ----------- | ----------- |
| #163  | feat/ci-results-to-session   | /home/aegir/Documents/konsole-is/sessionhub-f0bf82e5     | → main      | not-started |
| #164  | feat/ci-results-hook-note    | (created after #163 merges)                              | → main      | not-started |

## Contracts

None: the PRs run one after the other.

## Bubble-up log

- _No concerns yet._

## Pending snapshot

- Implement Tasks 1 to 8 of the plan on `feat/ci-results-to-session`, natively in this session.
- Task 9: `make check`, coverage and `link_tests`, local review until satisfied, then open PR 1 (`Fixes #163`), request Copilot review until clean, merge. The owner gave this go-ahead on 2026-12-17.
- Then branch `feat/ci-results-hook-note` from `main` and do Tasks 10 and 11 the same way. PR 2 body also says `Closes #162`. Delete this state file and the plan in PR 2's last commit.

## Resume checklist

For a fresh Claude session resuming this work: invoke `feature-dev-workflow:resuming-a-feature`. It executes the steps below, routes by the `status:` frontmatter, and works the `## Pending snapshot`. If that skill is not available, use these steps:

1. Read this state file in full.
2. Read the plan at the path in the `plan:` frontmatter.
3. Read the spec at the path in the `spec:` frontmatter.
4. Verify each open PR's actual state via `gh pr view <num>`.
5. For each `in-progress` or `draft` row, `cd` to the worktree path and read `git status -sb`.
6. Work the `## Pending snapshot`.

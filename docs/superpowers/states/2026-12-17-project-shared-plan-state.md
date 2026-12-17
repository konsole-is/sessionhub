---
feature: project-shared-plan
spec: docs/superpowers/specs/2026-12-17-shared-projects-design.md
plan: docs/superpowers/plans/2026-12-17-project-shared-plan-plan.md
tracking_issue: '#192'
feature_branch: feat/project-shared-plan
status: planning
---

# Projects with one shared plan: orchestration state

## Phases

- Phase 1 (foundational): #193
- Phase 2 (foundational): #194
- Phase 3 (parallel): #195, #196, #199, #201
- Phase 4: #197 (after #196), #200 (after #196)
- Phase 5: #198 (after #197)
- Phase 6: #202 (daemon flows after #197, app specs after #200)

## PRs / worktrees

| Issue | Branch                     | Worktree path | PR (to base) | Status      |
| ----- | -------------------------- | ------------- | ------------ | ----------- |
| #193  | feat/project-protocol      |               |              | not-started |
| #194  | feat/project-log           |               |              | not-started |
| #195  | feat/project-sessions      |               |              | not-started |
| #196  | feat/project-plan-stop     |               |              | not-started |
| #197  | feat/project-agent-tools   |               |              | not-started |
| #198  | feat/project-skill         |               |              | not-started |
| #199  | feat/project-sidebar       |               |              | not-started |
| #200  | feat/project-overview      |               |              | not-started |
| #201  | feat/project-phases-switch |               |              | not-started |
| #202  | test/project-flows-e2e     |               |              | not-started |

## Contracts

| Name               | Realization       | Realized in | Status  |
| ------------------ | ----------------- | ----------- | ------- |
| `project-protocol` | pre-merge stub PR | #193        | pending |
| `project-messages` | pre-merge stub PR | #193        | pending |
| `step-link`        | pre-merge stub PR | #193        | pending |
| `project-service`  | sequential        | #194        | pending |
| `e2e-harness`      | data-only         | #202        | pending |

## Bubble-up log

- No concerns yet.

## Pending snapshot

The design doc is in pull request #190. The owner granted filing issues autonomously on 2026-12-17. Not decided yet: `sub_pr_target` (recommended: main), `sub_pr_approval` and `sub_pr_review_loop`. Ask the owner at the start of the build.

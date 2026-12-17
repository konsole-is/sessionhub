---
feature: project-shared-plan
spec: docs/superpowers/specs/2026-12-17-shared-projects-design.md
plan: docs/superpowers/plans/2026-12-17-project-shared-plan-plan.md
tracking_issue: '#192'
feature_branch: docs/shared-projects-design
sub_pr_approval: autonomous
sub_pr_review_loop: on
sub_pr_target: main
status: phase-3
---

# Projects with one shared plan: orchestration state

## Phases

- Phase 1 (foundational): #193
- Phase 2 (foundational): #194
- Phase 3 (parallel): #195, #196
- Phase 4 (parallel): #197 (after #196), #199 and #201 (after #195)
- Phase 5 (parallel): #198 (after #197), #200 (after #196 and #199)
- Phase 6: #202 (daemon flows after #197, app specs after #200)

## PRs / worktrees

| Issue | Branch                     | Worktree path | PR (to base) | Status      |
| ----- | -------------------------- | ------------- | ------------ | ----------- |
| #193  | feat/project-protocol      |               | #206         | merged      |
| #194  | feat/project-log           |               | #216         | merged      |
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
| `project-protocol` | pre-merge stub PR | #193        | locked  |
| `project-messages` | pre-merge stub PR | #193        | locked  |
| `step-link`        | pre-merge stub PR | #193        | locked  |
| `project-service`  | sequential        | #194        | locked  |
| `e2e-harness`      | data-only         | #202        | pending |

## Bubble-up log

- #193 merged as b680df3. `Session.projectId` is in the protocol but the store leaves it out (`Omit` in `StoredSession`). #195 fills it from `project_sessions`. The stub `ProjectService` takes no constructor arguments. #194 adds the options of Task 3.
- `project-messages` changes after its lock: #196 changes `PROJECT_RULE` to name `step_id` and the last line of `stopText`, from the review of the plan.
- Decisions from the review of the plan (2026-12-17, orchestrator, owner away): a confirm that meets a new holder stops again and lands nothing. A stop of an agent's change shows in the asking session through `end_turn` with a question. A change note goes out with a hook, with the next sessionhub tool result, or typed when the session is free, and never while a question waits. #199 and #201 moved to phase 4, because their query hooks come with #195.
- #194 merged as 613f3d4. Beyond the plan: `Store.transaction` nests through a savepoint, `insertPendingChange` replaces a pending change with the same id, and `request` refuses a session of another project with `in_other_project`. A session leaves a project only through a `leaveSession` request. `decide` refuses `reportStep` for a free step, so `linkPhases` sends an `assign` first.
- sessionhub delivers review comments but no clean review. A session that requested Copilot ends its turn with `end_turn` "external". When it wakes with no comment, it reads the reviews of the pull request one time.

## Pending snapshot

Owner grant (2026-12-17): the orchestrator decides the pull request layout and works autonomously to the end of epic #192. Each phase runs in a sub-session. Every pull request is reviewed locally until clean before it opens, then Copilot reviews it until clean, then it merges. Sub-sessions follow the same rule. The owner is away: do not block on a question, decide what the owner would want and record the decision here. No review watch: request Copilot once after each push, and handle the comments that sessionhub delivers.

Layout chosen: every sub-PR targets `main` and closes its sub-issue. The planning files travel in pull request #190.

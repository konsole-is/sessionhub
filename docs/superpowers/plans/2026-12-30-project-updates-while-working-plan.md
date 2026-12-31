# Project updates while sessions work: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A settled change reaches the project and the other sessions while the work goes on, and the owner can see and accept each waiting decision.

**Architecture:** The daemon keeps one path for every change of a project: request, rule test, append to the event log. The reminder joins `TurnReports`, the early note joins `ProjectUpdates`, and the check at Done joins the list of open work in `end_turn`. The app reads all of it from the views that it has.

**Spec:** docs/superpowers/specs/2026-12-30-project-updates-while-working-design.md

Five pull requests, each one to `main`, in this order. Work in this session, test first.

## Global constraints

- No behavior of one agent program outside its adapter. All hooks go through `answerHook`.
- Text of another person or agent is data. A note or a message to an agent holds ids only, never a title or a reason.
- No test starts a real agent.
- A project without a published design gets no reminder and no check.

## Conventions

- A refusal names content by its title, never by the id of a session.
- New project rules are pure functions in `packages/daemon/src/projects/`, with their tests beside them.
- User text says "decision", "section", "step" and "session", as the app does today.

## Contracts

| Name             | Producer | Consumer  | Shape                                                                                        | Realization                             |
| ---------------- | -------- | --------- | -------------------------------------------------------------------------------------------- | --------------------------------------- |
| `project-tools`  | PR 3     | PR 5      | the set of tool names that count as a project update                                         | exported constant in `project-skill.ts` |
| `project-review` | PR 5     | Done card | `DoneReport.projectReview?: { item, answer: 'unchanged' \| 'updated', note, decisionId? }[]` | data-only                               |

## Review focus

- An owner who accepts a decision after a session joined, left or took a step.
- A waiting decision that gets a new revision while the owner has the old one open.
- A turn that only answers a question of the owner and changes no file: no reminder.
- An early note for a session that stops before its next tool call.
- A session whose step has no linked section: Done asks only for behavior that no section describes.

## Pull requests

1. **Accept a decision after the plan moved on** (#660, `fix/accept-decision-after-plan-change`). `design-rules.ts` drops the comparison of affected sessions in `applyDesignCommand`, and `stale` names content by title. `ReviewDiscussion.tsx` shows "Ask for a new revision" after a refusal with the code `stale`: it calls `sessions.sendPrompt` for the session of that revision, and opens the session when the answer is false. Also holds the design, this plan and the state file.
2. **Show which decisions wait** (#661, `feat/waiting-decision-tags`). `ProjectView.tsx` shows the number of pending decisions in the Decisions tab, and `useArrowList` reads the tab from a data attribute and not from the text. `reviewTag(decision, seen): 'new' | 'review' | null` in `apps/desktop/src/renderer/features/projects/`. The revision that the owner opened last is kept for each decision. `ProjectIndex.tsx` and `DecisionList` show the tag with `Badge`. Stories for new, opened, revised and decided.
3. **Record a change when it is settled** (#662, `feat/project-update-reminder`). The section "When something changes" in `project-skill.ts`, one sentence in `PROJECT_RULE`, and three triggers in `TurnReports.end`: the owner answered and a turn then changed files, the turn opened a pull request, the turn changed a file that differs from the shared document of that name.
4. **Tell affected sessions about a proposal** (#664, `feat/early-proposal-note`). `ProposalNotes` keeps them in the table `project_proposal_notes`, written when a decision is proposed or revised. Only `takeNote` gives them out and `ChangeNotes` does not type them, so they never wake a session. Accept drops a waiting one. Reject sends one line to each session that got one. Changes the projects design document.
5. **Account for the project at Done** (#665, `feat/project-review-at-done`). `projectReviewItems(view, sessionId)` in `packages/daemon/src/projects/`, the field `project_review` of `end_turn`, the open items in the combined refusal of `endTurn`, and "Project" on the Done card. One end-to-end test with a scripted agent covers PR 4 and PR 5 together.

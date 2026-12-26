---
feature: first-run-walkthrough
spec: docs/superpowers/specs/2026-12-24-first-run-walkthrough-design.md
plan: docs/superpowers/plans/2026-12-24-first-run-walkthrough-plan.md
tracking_issue: 435
sub_pr_target: main
sub_pr_approval: autonomous
status: in-progress
---

# First-run walkthrough: setup and three tours

## Phases

- Phase 1, the first version: #436, #437, #438, #439, #440
- Phase 2, the reviews tour: #441
- Phase 3, the projects tour: #442. On hold until the owner finishes the evaluation of projects

## PRs / worktrees

| Issue | Plan steps | Branch                     | Worktree               | PR   | Status  |
| ----- | ---------- | -------------------------- | ---------------------- | ---- | ------- |
| #436  | 1          | feat/first-run-walkthrough | ../sessionhub-0c0ab331 | #455 | merged  |
| #437  | 2, 3       | feat/first-run-walkthrough | ../sessionhub-0c0ab331 | #455 | merged  |
| #438  | 4          | feat/setup-requests        | ../sessionhub-0c0ab331 | #462 | merged  |
| #439  | 5, 6       | feat/setup-screens         | ../sessionhub-0c0ab331 | #470 | merged  |
| #440  | 7          | docs/connect-agents        | ../sessionhub-0c0ab331 | #477 | merged  |
| #441  | 8, 9       | feat/reviews-tour          | ../sessionhub-0c0ab331 | #481 | merged  |
| #484  | tray icon  | feat/tray-and-close-notice | ../sessionhub-0c0ab331 | #485 | merged  |
| #442  | 10, 11     |                            |                        |      | on hold |

The PR of #436 and #437 also carries the design, the plan and this file.

## Pending snapshot

1. The sessions tour (#436, #437) merged in #455 on 2026-12-24.
2. The requests of setup (#438) merged in #462 on 2026-12-24.
3. Setup and the first launch (#439) merged in #470 on 2026-12-24. The app test of #440 came with it, so the branch `docs/connect-agents` holds only the README, which merged in #477.
4. The owner approved the reviews tour (#441) in Storybook on 2026-12-24.
5. Setup shows Gemini when the daemon lists it, which starts with the work of #429 (branch `feat/gemini-antigravity`). When that work is in main, replace `AgentStatus` and `signInCommand` in `features/setup/agents.ts` with the fields and `geminiSignInHint` of the protocol.
6. The reviews tour (#441) merged in #481 on 2026-12-26.
7. The tray icon and the close notice (#484) have their own design and plan: `2026-12-26-tray-icon-design.md` and `2026-12-26-tray-icon-plan.md`. They merged in #485 on 2026-12-26. The try on a real Mac is #489.
8. Since 2026-12-26, a merge needs no approval of the owner. It needs a clean Copilot review and green checks on the latest commit.

## Local review

Round 1, over the whole branch: one finding. A tour left entries in the history, so the back button of a mouse changed the address under a page that stays. `setAddress` in `load-page.ts` now replaces the address. Nothing was declined.

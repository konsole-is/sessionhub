---
feature: codex-pending-questions
spec: docs/superpowers/specs/2027-01-01-codex-pending-questions-design.md
plan: docs/superpowers/plans/2027-01-01-codex-pending-questions-plan.md
tracking_issue: 727
status: review
---

# Pending Codex questions

## Phases

- Implement and verify the full question flow for #727.

## PRs / worktrees

| Issue | Branch                       | Worktree path          | PR  | Status      |
| ----- | ---------------------------- | ---------------------- | --- | ----------- |
| #727  | feat/codex-pending-questions | ../sessionhub-711ce8bf | TBD | in-progress |

## Contracts

The plan defines the session, alert and question types for this PR.

## Bubble-up log

- The owner authorized issues and PRs. Request Copilot reviews until clean. Wait for all checks to pass on the latest commit before merge.

## Local review

Rounds so far: 17

The first two reviews covered keyboard shortcuts, free text, skips, clipped menus and independent prompts. The next two covered redraws, quick skips and interrupts from an earlier turn. The fifth and sixth covered incomplete records, messages waiting for the main prompt and scrolling to the group that raised an alert. The seventh covered saved prompts and menu positions while a reply is in flight. Regression tests cover the fixes.

The eighth and ninth covered typed replies, extra skips, messages interrupted between text and Enter, rapid answers during redraws and replacement terminals and threads. The tenth covered Enter on a clipped menu, typing a draft immediately after closing the menu and skipping twice before the transcript arrives.

The eleventh checked the order of records and redraws when someone skips or opens the queue, plus moving to Other and pressing Enter before the terminal draws the selection.

The twelfth found that a quick answer followed by a skip could leave the second question open when the transcript lagged behind the menu. It also found that an approval during a redraw could count as an answer. Both cases have regression tests.

The thirteenth covered rapid navigation before a new record arrives, a skip after an approval while the tool still runs and a private draft typed just as a queued message resumes. The daemon holds those keys until it submits the queued message.

The fourteenth covered answering an active question during a redraw while a message waits and choosing an option before the first record arrives. The daemon matches those actions to question IDs before processing replies in the same read.

The fifteenth covered text replies, including Other, when the first record arrives during or after typing. The daemon tracks the draft by position until Codex supplies the question ID.

The sixteenth covered a late interrupt from another turn and a redraw while sending a saved prompt. The sender checks for a menu again after the redraw.

The local review began at `8c69b645`. The branch shares `e6987157` with main.

The seventeenth review covered the full branch through `058ba920`. I found no remaining issue that blocks the PR. Two limits remain.

- Before Sessionhub detects a group, Shift+Left still moves focus. The existing shortcut already works this way. Changing it before detection would require a separate signal in the renderer or a change to normal focus shortcuts.
- A number and a skip typed across two unseen menus during one redraw can leave a stale card if both records are also missing. Without either menu or the records, the number can be a choice or part of a text reply. I treated this as a low risk for manual use because the owner would have to act on two questions before seeing either. Codex supplies no skip confirmation.

## Pending snapshot

- The installed Codex CLI 0.180.0 sent the selected answer with the right ID in an isolated test with a synthetic question. The daemon test covers a terminal reply while work continues and a separate MCP question at Stop.
- The unit suite passed in parts after reruns for timing and resource limits. On `058ba920` all 84 daemon question tests passed with coverage. The 64 menu, transcript and draft tests, seven saved prompt and queue tests, lint, formatting, type checks and desktop build also passed. After the Gemini test hit the host limit for file watches, all nine end-to-end tests passed with one Vitest worker thread and `CHOKIDAR_USEPOLLING=1`.
- The repository requests Copilot reviews on push. Follow Sessionhub notifications for review and CI. Keep the plan and state until checks pass. After cleanup require both a clean review and green checks on the final commit.

## Resume checklist

1. Read the plan and spec.
2. Check the branch and worktree. Follow the PR for #727 through Sessionhub.
3. Address each finding and check the commit that each review and CI report covers.

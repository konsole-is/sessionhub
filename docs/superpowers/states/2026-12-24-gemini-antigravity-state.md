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
integration_pr: 565
status: review
---

# Gemini in Antigravity

The owner approved autonomous work, issues and PRs. Review locally until satisfied before opening each PR. Request Copilot reviews until clean. Merge only with all CI checks green on the latest commit.

## Phases

- Foundation covers #430, #431 and #432.
- The standalone sender in #433 can run against the native CLI. Its queue and #434 use the binding from #432.

## PRs / worktrees

| Issue | Branch                                              | Worktree path                              | PR to feat/gemini-antigravity | Status      |
| ----- | --------------------------------------------------- | ------------------------------------------ | ----------------------------- | ----------- |
| #430  | feat/gemini-antigravity--launch-models              | ../gemini-antigravity--launch-models       | #445                          | self-merged |
| #431  | feat/gemini-antigravity--connect-agent              | ../gemini-antigravity--connect-agent       | #446                          | self-merged |
| #432  | feat/gemini-antigravity--route-conversations        | ../gemini-antigravity--route-conversations | #475                          | self-merged |
| #433  | feat/gemini-antigravity--deliver-messages           | ../gemini-antigravity--deliver-messages    | #492                          | self-merged |
| #434  | feat/gemini-antigravity--recover-sessions           | ../gemini-antigravity--recover-sessions    | #493                          | self-merged |
| #504  | fix/gemini-antigravity--integration-guards          | ../gemini-antigravity--integration-guards  | #505                          | self-merged |
| #508  | fix/gemini-antigravity--session-status              | ../gemini-antigravity--session-status      | #509                          | self-merged |
| #517  | fix/gemini-antigravity--terminal-replies            | ../gemini-antigravity--terminal-replies    | #531                          | self-merged |
| #532  | fix/gemini-antigravity--delivery-checks             | ../gemini-antigravity--delivery-checks     | #534                          | self-merged |
| #533  | fix/gemini-antigravity--delivery-checks             | ../gemini-antigravity--delivery-checks     | #534                          | self-merged |
| #540  | fix/gemini-antigravity--keep-conversation           | ../sessionhub-2ad21ee5                     | #544                          | self-merged |
| #541  | fix/gemini-antigravity--expire-choices              | ../sessionhub-6c3160fe                     | #547                          | self-merged |
| #576  | fix/gemini-antigravity--protect-client              | ../sessionhub-9a03bd1b                     | #586                          | self-merged |
| #599  | fix/gemini-antigravity--guard-approvals-and-removal | ../sessionhub-a71b3de1                     | pending                       | in progress |

## Contracts

| Name            | Realization | Realized in | Status |
| --------------- | ----------- | ----------- | ------ |
| Native launch   | data-only   | #445        | locked |
| Registration    | data-only   | #446        | locked |
| Visible binding | data-only   | #475        | locked |
| Acceptance      | data-only   | #492        | locked |

## Bubble-up log

- #432 reserves native Gemini delivery to prevent the terminal typing fallback. #433 supplies the sender after binding.
- The sender in #433 delivered three labelled requests in sequence on Antigravity 1.6.3. The visible client kept its draft.
- #430 and #432 both guard automatic delivery. On assembly, keep the direct agy guard behind the native conversation path and detach the visible binding when the shell reports an exit.
- #434 checks the original conversation before stopping. Its restart tests cover a turn still running, a missing response and an explicit cancellation. The native CLI omits zero task counts and false confirmation flags.

## Local review

The launch PR merged at d668c32b after Copilot reported no open issues and all 12 checks passed on f501a0c5. On Linux, Antigravity 1.6.4 restored a conversation from its saved ID. Bash, Zsh, Fish and tcsh returned to their original shells after exit. Retry refused to interrupt a foreground command and replaced the idle shell, stopping its background job.

The setup PR merged at 214cf438 after all 12 checks passed on 95b4c3e2. Both commits have the same file tree. The Windows check now has 90 minutes to finish. Native hooks ran under Bash, Zsh, Fish and Dash on Linux. The daemon matched 534 Bash and 7 Dash runs with a recording executable. It left the folder unspecified in 24 cases where the home depended on runtime input. Native Antigravity validation on Windows and macOS remains open.

The routing PR merged at ecba1861 after all 12 checks passed on 601ab180. On Linux, two Antigravity 1.6.4 sessions in one folder received separate prompts, transcripts and reports. Reopening one restored its conversation and left the other attached. Windows and macOS tests used a stand-in CLI for routing, approval waits and stale clients. Live Windows and macOS checks remain open.

On detach during an approval, the shared server may still be waiting for the owner. Recovery clears the stale permission alert and offers Reconnect. A detached client keeps its worktree and any settled question, wait or completion report.

Delivery #492 passed local review in round 23 at ddb16623. No findings were declined. The earlier Linux suite passed 8,291 tests with 46 skipped. After the last changes, 816 focused tests passed, including 73 daemon integration cases. Lint, formatting and type checks passed. The queue confirms each delivery against the original transcript. Feedback waits for a fresh read of its own pull request after restart. Native Windows and macOS checks remain open.

The delivery PR merged at 28e2633d after all 12 checks passed on e35b23cd. The last review had no open issues. Native macOS and Windows checks remain open for delivery through a second terminal and for shutdown during a send. The Windows test launcher is a batch file, so it only covers refusal.

Recovery #493 opened at 88c38680. The local run passed 506 tests with four skipped. Type checks, lint and formatting passed. The tests cover restarting without replay, losing a client during approval, and stopping one of two sessions. A real Git worktree survived a background task and loss of the server between Stop and Archive. The tests used a stand-in CLI.

Recovery #493 merged at 5b7a5ed7 after all 12 checks passed on 69b99c85. The last review had no open issues. Overlapping idle reports now produce one restart reminder. On Linux, Antigravity 1.6.4 failed to attach with the shared server offline. Stop and Archive kept both disposable worktrees and the other terminal. Cancellation during active work with two signed-in clients and native Windows and macOS validation remain open.

The integration checkout includes main at af34b0cb. The merge kept the terminal file links from main and the reconnect guard from #493.

The Linux integration run passed all six daemon end-to-end tests. A stand-in Antigravity client used the installed hooks, status command and MCP registration. A question appeared after Stop. Its answer reached the transcript once, the visible terminal kept its draft and Reconnect restored the conversation and model. The README and architecture guide describe setup, routing and recovery.

At 4f00308d, the Linux suite passed 8,726 tests with 48 skipped. The headless desktop run passed 34 tests with one skipped. The process cleanup checks, build, type checks, lint, formatting and ShellCheck passed. V8 reported 91.2% line coverage. It excluded the HTML entry point and the C reaper.

Integration review round 1 against af34b0cb found five defects. None were declined. #504 covers stale idle after a duplicate claim, worktree safety for a profile with another name, local reply timestamps, manual fixes lost on restart and delivery promises left pending at Archive.

The follow-up #505 merged into the feature branch at dbb24a33 after all 12 checks passed on 1a2ed309. It covers the five findings from round 1. Issue #504 is closed.

Integration review round 2 on a241830f against af34b0cb found four issues. None were declined. #508 covers an unavailable Retry, idle activity after a missed Stop, answers confirmed across a disconnect and transcript replies after a restart. Keep the existing safety check from #493 that prevents starting another conversation when the first client reports no ID.

The follow-up #509 merged at c7e479eb after Copilot recommended approval and all 12 checks passed on 0365c681. It covers the four findings from round 2. Issue #508 is closed. A separate session is investigating the desktop tour timeout that passed on rerun.

The integration checkout now includes main at f969b906. The merge retains the launch notice for agents that never report, the Claude permission checks and the Gemini transcript and reconnect checks.

On the combined branch, 8,887 tests passed and 51 were skipped. V8 reported 91.22% line coverage and excluded the HTML entry point and C reaper. All six daemon workflows, 15 process checks and 35 desktop tests passed. The headless desktop run skipped one tray test. Type checks, lint, formatting, ShellCheck and the build passed.

Integration review round 3 on 52e97350 against f969b906 found three issues. None were declined.

- A Gemini terminal can exit while the completion check waits for Git. The stale call can then publish a report without a final Stop.
- A comment answered after detach can stay unanswered in Sessionhub after a reconnect without a daemon restart.
- A manual fix can receive its timestamp after Gemini records the prompt. Transcript collection then skips the reply.

The follow-up for #517 fixes all three issues locally on fix/gemini-antigravity--terminal-replies. The branch starts at c7e479eb. Local review round 49 checked c5e8f41a. No findings were declined. Commit 25880b10 limits routine checks of earlier answers to the last 512 KB. Stop and reconnect still check the full transcript. Type checks, lint, formatting and all six daemon workflows passed. The Linux tests use a stand-in client. Native Windows and macOS checks remain open.

The owner decided that a direct answer can count before confirmation only on a new GitHub thread. The manual fix must have created the thread, and the matching receipt must show that Gemini received the prompt by the time of the reply. Existing GitHub threads still wait for their own answer. Commit 627bad5f applies the decision and covers both paths after restart.

The follow-up for #517 passed local review in round 55 at 7cee7d66. An earlier same-length edit followed by new rows can escape a routine scan if the old ending is unchanged. The base branch also skipped the correction, so I left that case for Stop or reconnect. All 217 focused cases, 322 related tests and 163 desktop tests passed. One related test was skipped. The wider run had 1,775 passes and one failure in the Ctrl+U test under TERM=dumb. That test passed with TERM=xterm-256color. Type checks, lint, formatting and all six daemon end-to-end tests passed on Linux. Native Windows and macOS checks remain open.

PR #531 merged into the feature branch at 16211dac. Its tree matches the reviewed head 5f72d7e3. Issue #517 is closed. Gemini now recovers private answers after a missed Stop. The last review had no open issues. On Linux, 128 focused tests, six daemon workflows, type checks, lint and formatting passed.

For #531 the owner requested a separate session for the unrelated macOS timeouts and a merge without a rerun. Eleven of twelve checks passed. The Gemini tests passed on macOS. A Git worktree cleanup test and two setup hooks timed out there. All three passed on Linux. A separate session is investigating the timeouts.

Integration review round 4 compared 466424c2 with main at 82c3c11e. The combined branch includes #531 and resolves ten conflicts with main. On Linux, 9,124 tests passed and 51 were skipped. Line coverage was 91.31%. Type checks, lint, formatting, ShellCheck, all six daemon workflows, 15 process checks and 35 desktop checks passed. The headless desktop run skipped one tray test.

The review found five issues. One follow-up covers them together.

- #532 prevents a change between owner input and automated feedback from carrying over the last report. A submission after Stop lets the next working status clear Done. Saved prompts cannot type into a known approval dialog or press Enter when approval becomes pending. The tests also exercise hooks stamped before the current prompt. Native hook timing remains unverified on Windows and macOS.
- #533 keeps status callbacks connected to the daemon that started the terminal even when the shell changes runtime folders. A delayed GitHub read can no longer make a missing pull request eligible for a retry.

The preparation branch fix/gemini-antigravity--turn-boundaries in ../gemini-antigravity--turn-boundaries holds c4087b25 for #532. The delivery-checks branch combines it with 956ca5e5 for #533 at cb9f4d42.

PR #534 merged into feat/gemini-antigravity at e25473ca. The merged code matches the reviewed head 813785ba. Issues #532 and #533 are closed. The last two tests found that a permission request can arrive while a foreground check waits or a fork is visible. Commit 992d58e1 blocks saved prompts in both cases. The full adapter run before those two extra cases passed 379 tests and skipped four. Nine related suites passed 677 tests and skipped five. On the final commit, 29 focused tests, all six daemon workflows, type checks, lint and formatting passed on Linux.

Copilot recommended approval. Eleven of twelve checks passed. Both changed daemon suites passed on macOS, where an unrelated desktop test timed out waiting for a Mermaid diagram. The owner requested a merge without a rerun. Independent session 7b2fad20-e330-4079-845e-15f769226042 is investigating the Markdown test.

Integration review round 5 compared 8466579d with main at 82c3c11e. On Linux, 9,142 tests passed and 51 were skipped. Line coverage was 91.3%. Type checks, lint, formatting, ShellCheck, all six daemon workflows, 15 process checks and 35 desktop checks passed. The headless desktop run skipped one tray test. Antigravity 1.6.4 reported that the isolated profile was signed out. Its MCP list showed Sessionhub after two setup runs and no longer listed it after removal.

The review found five issues and declined none. A Claude hook from a retained shell can claim a native Gemini session. A clean exit before the first status can leave Gemini starting indefinitely. A review can replace a detached question, and a queued choice can outlive the question it answers. The saved prompt bar can suggest that a running agent stopped when an approval interrupted submission. The follow-up starts at e25473ca.

Local commits d15306ec and 806415bc address all five findings. Tests reproduced the failures before the changes. On Linux, 418 daemon tests, 139 desktop tests, 121 focused Gemini tests and six daemon workflows passed. Type checks, lint, formatting and ShellCheck passed. The review found no remaining issue with those five cases. The new tests use a stand-in client.

The owner asked for sibling sessions to take the fixes through review. The preparation branch fix/gemini-antigravity--pending-answers in ../gemini-antigravity--pending-answers holds both commits. Applying the patches in either order to e25473ca reproduced the same nine tested files. Each sibling owns one patch and its PR into feat/gemini-antigravity.

- #540 belongs to session 2ad21ee5-4468-4872-a087-2a21e2707b31. It starts with d15306ec for conversation ownership, early exits and detached questions.
- #541 belongs to session 6c3160fe-eb6c-4079-80ec-1661720e46df. It starts with 806415bc for queued answers and saved prompts.

PR #544 merged at a9531882. Draft #565 takes the feature branch to main and links to #429. The merge of main at dbe8575f keeps the database upgrade from #560 ahead of the Gemini migrations. A private question or fix waits for the agent once the sender confirms delivery. A canceled turn gives the discussion back to the owner.

PR #547 merged at 8701cef7 after all 12 checks passed on ca37afe3. Both commits have the same tree. Issue #541 is closed. An answer in the original conversation prevents a queued choice from sending again. A draft, a reply in a fork or a failed Enter leaves the question open. A replacement question keeps its own choices.

The branch includes main through df0afef1. A database created by that commit kept its review marks, approvals and discussion ownership when it upgraded from schema 41 to 44. On Linux, two Antigravity 1.6.4 clients waited for workspace trust. Stop and Archive kept both clients and worktrees. Cancellation with two active conversations and native macOS and Windows delivery and shutdown still need live checks.

Integration review round 6 compared 8701cef7 with main at df0afef1. On Linux, 9,419 tests passed and 51 were skipped. Line coverage was 91.52%. All six daemon workflows, type checks, lint, formatting and ShellCheck passed.

The review found four issues and declined none. Archive can lose track of a wrapped client after it exits. A click can answer a newer question. A saved prompt can reach a replacement job, and an invalid status can let it reach an approval dialog in a fork. The follow-up for #576 starts at 8701cef7. Draft #565 links to it.

The local preparation branch fix/gemini-antigravity--guard-input holds 5cac552f and 8b8e4de0. On 8b8e4de0, 122 focused tests, six daemon workflows and static checks passed. The Gemini workflow uses a stand-in client.

Sibling session 9a03bd1b-6901-4166-94a0-513cbcd200d0 started from 8b8e4de0. Its review covers server checks, wrapped clients, process scans during Archive and automatic delivery when Claude or Codex resumes.

All 12 checks passed on #565 at db81bc94. The branch now includes main through cddbb998, including review drafts, the read_explanations tool and child session reporting. On Linux, 831 focused tests passed and three were skipped after the merge. The fixes for #576 are still on the sibling branch.

Main through 4ea2543a adds review tracking at schema 42. The Gemini preview used the same version for pending fixes. Databases made with 4ea2543a and 82b97fc0 both reopened at schema 45 with their review and message data intact. On Linux, 1,432 focused tests and six daemon workflows passed, with seven focused tests skipped. Type checks, lint, formatting and ShellCheck passed. Sibling session 23c61b99 is handling the separate Ubuntu window-close test that failed on 82b97fc0.

Draft #565 now includes the first five fixes for #576 through 7e4176fe. The CLI preserves explicit null fields. A malformed status blocks input and keeps any pending approval. The daemon remembers a client seen during refresh, checks the original job before text and Enter, and rejects clicks on an old question. On Linux, 1,765 tests passed and 22 were skipped. Six daemon workflows with stand-in clients and seven focused checks also passed.

Main through 5e17ada2 is in #565 at b4c19998. The macOS check reached its 30-minute limit during `make test`. The other 11 checks passed. The macOS check now has the same 90-minute limit as Windows. The owner authorized merging #565 once CI passes. Live cancellation with two active clients and native macOS and Windows delivery and shutdown remain unverified.

PR #586 merged into the Gemini branch at bb07f07e after all 12 checks passed on 719800c9. The merged tree matches the result of combining that commit with cbe7a0f7. Issue #576 is closed. Saved prompts and buffered input follow the original client through wrappers and pipelines. A replacement client cannot receive the remaining keys when Sessionhub detects the switch.

Integration review round 7 compared bb07f07e with main at 42e89c14. The Linux suite passed 10,225 tests with 51 skipped and 91.93% line coverage. The run allowed 20 seconds for each test and hook. All six daemon workflows, type checks, lint, formatting and ShellCheck passed.

The review found three issues and declined none. A buffered Enter can reach an approval in a fork. The Worktrees tab can offer to remove a detached Gemini checkout while work continues on the server. Archive can miss a wrapped client when the process list is unreadable. Sibling session a71b3de1-2981-4fdb-a1ab-889bf3060e21 is fixing them together in #599.

## Pending snapshot

1. Check the sibling PR for #599 and its merge into feat/gemini-antigravity. Confirm that #599 closes. The sibling session owns that PR.
2. Repeat the combined review and Linux checks on the feature branch. Update #565 with the results and mark it ready when clean. Keep the live test limits in the PR. The owner authorized merging it once the latest commit passes CI.

## Resume checklist

Use feature-dev-workflow:resuming-a-feature. Read the state, plan and spec. Check branch paths and unpublished commits with git worktree list and git status. Verify PR state and continue from the pending snapshot.

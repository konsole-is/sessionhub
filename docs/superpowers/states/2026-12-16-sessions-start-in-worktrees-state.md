---
feature: sessions-start-in-worktrees
spec: docs/superpowers/specs/2026-12-16-sessions-start-in-worktrees-design.md
plan: docs/superpowers/plans/2026-12-16-sessions-start-in-worktrees-plan.md
tracking_issue: #98
feature_branch: feat/sessions-start-in-worktrees
feature_worktree: .claude/worktrees/sessions-start-in-worktrees
sub_pr_approval: autonomous
sub_pr_review_loop: on # owner: review locally until clean first, then run the Copilot loop on each sub-PR
sub_pr_target: feature-branch
integration_pr:
status: consumer-wave
---

# Sessions start in worktrees: orchestration state

## Phases

- **Phase 1 (foundational)**: foundation PR (Task 1), towards `#99`, `#100`, `#102`
- **Phase 2 (consumers, parallel)**: `#99`, `#100`, `#101`, `#102`, `#103`, `#104`

## PRs / worktrees

| Issue                                | Branch                                                | Worktree path                                                      | PR (→ base)                             | Status      |
| ------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------- | ----------- |
| foundation (towards #99, #100, #102) | feat/sessions-start-in-worktrees--worktree-interfaces | .claude/worktrees/sessions-start-in-worktrees--worktree-interfaces | #105 → feat/sessions-start-in-worktrees | self-merged |
| #99                                  | feat/sessions-start-in-worktrees--repositories-tab    | .claude/worktrees/sessions-start-in-worktrees--repositories-tab    | #109 → feat/sessions-start-in-worktrees | self-merged |
| #100                                 | feat/sessions-start-in-worktrees--create-worktree     | .claude/worktrees/sessions-start-in-worktrees--create-worktree     | #114 → feat/sessions-start-in-worktrees | self-merged |
| #101                                 | feat/sessions-start-in-worktrees--push-check          | .claude/worktrees/sessions-start-in-worktrees--push-check          | #108 → feat/sessions-start-in-worktrees | self-merged |
| #102                                 | feat/sessions-start-in-worktrees--trust               | .claude/worktrees/sessions-start-in-worktrees--trust               | #112 → feat/sessions-start-in-worktrees | self-merged |
| #103                                 | feat/sessions-start-in-worktrees--checkout-warning    | .claude/worktrees/sessions-start-in-worktrees--checkout-warning    | #110 → feat/sessions-start-in-worktrees | self-merged |
| #104                                 | feat/sessions-start-in-worktrees--cleanup             | .claude/worktrees/sessions-start-in-worktrees--cleanup             | #111 → feat/sessions-start-in-worktrees | self-merged |

## Contracts

| Name                      | Realization       | Realized in | Status |
| ------------------------- | ----------------- | ----------- | ------ |
| `worktree-settings`       | pre-merge stub PR | #105        | locked |
| `created-worktree-record` | pre-merge stub PR | #105        | locked |
| `worktree-preparer`       | pre-merge stub PR | #105        | locked |
| `session-branch-prefix`   | pre-merge stub PR | #105        | locked |
| `session-worktree-path`   | in #109           | #109        | locked |

## Bubble-up log

- 2026-12-16: #114 (#100) self-merged after the orchestrator's full local review at b8f2ab9, on the owner's instruction "do it locally then and when you're satisfied then merge it" (Copilot rounds stopped after round 10; the round on b8f2ab9 had not landed). Rounds 5-10 added: no agent launch after a stop or archive; copy only files the worktree also ignores; escaped brackets in patterns; full branch refs in defaultBranch; CreatedWorktree.mainCheckout; withoutRepoFilters fails closed for every caller; fetchFromOrigin one at a time per repository with a compare-and-swap. Accepted limits (PR comment): a trust record stays after a later rollback; relative symlinks are copied as they are. Lesson: the orchestrator skipped its own review of #114 before round 1, against sub_pr_review_loop's "review locally first".
- 2026-12-16: Contract change approved by the orchestrator for #114 (Copilot round 7, thread 4949258054): `CreatedWorktree` in protocol model.ts gets an optional `mainCheckout` (real path of the main checkout), filled by `createSessionWorktree`. Reason: for a repository made with `git init --separate-git-dir`, git keeps no path from the git folder back to the checkout, so `repository().main` names the git folder and the main checkout watch read the wrong folder. The watch uses `mainCheckout` when set; otherwise, when `repo.main` is a git folder and not a checkout, it watches nothing. Amend the plan's contract row and the spec's warning section at the checkpoint. Also in round 7: `defaultBranch()` and the diff base look up full branch refs, so a tag `main` no longer wins.
- 2026-12-16: #111 (#104) self-merged after Copilot round 8 (clean, balanced effort). Rounds 6-7 added: reservations read before and after the process scan; outer worktree kept when another registered worktree is inside it ('holds-worktree'); the session's marked sibling worktrees claimed before removal; branch kept when another worktree has it checked out. Amend the spec's cleanup section with these. #114 must merge the feature branch (now with #111) and put #111's cleanup wait before the refusal check in inAdmission.
- 2026-12-16: #112 (#102) self-merged after Copilot round 7. Declined, with a thread reply: Codex folds the case of project paths on Windows only, and sessionhub ships for Linux and macOS only. If Windows support comes, the Codex lookup must fold ASCII case. #114 must merge the feature branch (now holding #112's preparers) before it merges, which answers its round-4 thread about `preparerFor` returning null.
- 2026-12-16: #110's read-limit test flaked on macOS in #112's CI (the 50 ms limit also hit the test's real git reads). Fixed in follow-up #121 (`test/sessions-start-in-worktrees--watch-test-flake`, Towards #103), self-merged. Test-only; no code change.
- 2026-12-16: Owner decision: no branch-name parameter on `spawn_session`. Instead its description, its `cwd` field and the skill's "Session worktrees" section say which folder to pass: your own worktree to share your branch, the main checkout to get a separate session worktree; and that two sessions editing one worktree at once can overwrite each other. Lands in #114 (#100). Amend the spec's "When sessionhub creates a worktree" section at the integration checkpoint.
- 2026-12-16: #110 (#103) self-merged after Copilot round 6 (no threads). Accepted known limits of the fallback warning, recorded on the PR: a change from a tool call that errors is seen at the next check; repeated edits inside an already dirty submodule and a mode-only change to an already dirty file are not seen. The 1200 ms first-snapshot wait (`FIRST_SNAPSHOT_WAIT_MS`) replaces the 1800 ms in the entry below. Still due in #114: call `see()` after creating the worktree.
- 2026-12-16: #111 (#104) Copilot round 4: reverses the earlier entry. `files.openInEditor` and `worktrees.openInEditor` now also wait for a running cleanup of their target folder and check it still exists (no archive check: not tied to a session). `declare_workspace` waits the same way, so a cleanup cannot remove a worktree that a live session just declared.
- 2026-12-16: #111 (#104) Copilot rounds 2-3: shells, external terminals, the editor and reopen of a session now refuse archived sessions and wait for a running worktree cleanup (`waitToOpen`, `waitForCleanup`). `Daemon.openInEditor` and `WorktreeService.openInEditor` open a path that the owner picks and are left unguarded on purpose. CI also runs `make lint-promises`, which the bounded lint line missed; all implementers now run it.
- 2026-12-16: #110 (#103) takes the main-checkout baseline at the first hook event (awaited up to 1800 ms). An edit before the first hook still lands in the baseline. Resolution: once #110 and #114 are both on the feature branch, #114 calls the watch's `see()` right after it creates the worktree. Propagation: follow-up to the #114 implementer at its feature-branch merge.
- 2026-12-16: Copilot on #111 (#104): the cleanup's `git status` bypassed the filter-sanitized environment (a repository filter could run programs in the daemon), plus batch-stop ordering, process folders, a create-during-cleanup race, and a wrong log on a second archive. Resolution: reuse the sanitizing mechanism of `git.ts`; clean up after the whole batch stopped; check `processFolders`; reserve folders under cleanup and make `create` wait; `removeUnusedWorktree` now returns `'removed' | 'kept' | 'branch-kept'` and the session's `createdWorktree` is cleared after removal. Propagation: fix sent to the #111 implementer; amend plan Task 8 contract at the final checkpoint.
- 2026-12-16: #114 (#100) opened before #109, #111 and #112 merged. It keeps a private `fillPathTemplate` (TODO #109) and its own guarded `update-ref -d` branch delete, which duplicates `deleteBranchAt` from #111. Resolution: merge #109, #111 and #112 first; then #114 merges the feature branch, calls `sessionWorktreePath` and `deleteBranchAt`, and deletes its copies. #114 also changed the preload bridge to keep RPC error codes (outside its file list, needed for `worktree_failed`); accepted. Propagation: follow-up message to the #114 implementer after those merges.
- 2026-12-16: #111 (#104) found that `git branch -d` refuses a branch whose base (a fresh `origin/<default>`) is ahead of the local default branch, so most unused worktrees would stay. Resolution: delete the branch with `git update-ref -d refs/heads/<branch> <baseCommit>`, which deletes only while the branch still points at the base commit; no force, no work lost. Propagation: fix sent to the #111 implementer; amend the spec's "Removing an unused worktree" section and plan Task 8 at the final checkpoint. Also asked #111 to export `tryGit` from `git.ts` instead of copying it.
- 2026-12-16: my review of #110 (#103): the MCP-reply checkout check had no time limit. Resolution: race it with `REMINDER_TIMEOUT_MS` and deliver a cut-off warning on the next check. Propagation: fix sent to the #110 implementer.
- 2026-12-16: my review of #109 found the path template filled in by a renderer-only copy, while #100 needs the same in the daemon. Resolution: new contract `session-worktree-path`, `sessionWorktreePath(template, mainCheckout, id): string` in `packages/protocol/src/worktree-settings.ts`, produced by #109 (#99). Propagation: fix sent to the #109 implementer; #100 implementer told to use it and merge the feature branch before opening its PR.
- 2026-12-16: #108 (#101) lets a push that deletes a remote `session/` branch through; the spec said to refuse any remote `session/` ref. Accepted: a deletion publishes no placeholder name. Propagation: amend the spec's "Push check" section at the final checkpoint.
- 2026-12-16: Copilot on #105 found that `CreatedWorktree.base` held a moving ref, and that deduplicating `copyFiles` breaks git pattern order. Resolution: the contract is now `{ path; branch; baseCommit; baseRef }` with `baseCommit` a SHA, and patterns are concatenated in order without deduplication. Propagation: fix routed to the #105 implementer; plan contract row and Task 8 updated; consumers not yet dispatched get the new shape in their prompts.
- 2026-12-16: the resolver is pure, so callers must pass `realpathSync(mainCheckout)`. Propagation: put in the dispatch prompts of #99 (Task 2) and #100 (Tasks 3 and 4).

## Pending snapshot

1. Six implementer subagents build #99 to #104 in their worktrees. For each draft PR: review it locally until clean, run `feature-dev-workflow:copilot-review-loop`, check CI, then squash-merge into the feature branch and `gh issue close` the sub-issue.
2. After all six merge, run `feature-dev-workflow:reviewing-feature-progress`, write end-to-end coverage and docs, then open the integration PR to main with `Closes #98`.

## Resume checklist

For a fresh session resuming this work: invoke `feature-dev-workflow:resuming-a-feature`. It executes the steps below, routes by the `status:` frontmatter, and works the `## Pending snapshot`. Fallback if that skill is unavailable:

1. Read this state file in full.
2. Read the plan at the path in the `plan:` frontmatter.
3. Read the spec at the path in the `spec:` frontmatter.
4. Verify each open PR's actual state via `gh pr view <num>`.
5. For each `in-progress` or `draft` row, `cd` to the worktree path and check `git status -sb`.
6. Re-dispatch subagents as needed per `feature-dev-workflow:developing-a-feature`, or work the `## Pending snapshot`.

# Archived worktree cleanup implementation plan

> For agentic workers, use the direct development workflow for these sequential tasks. Track steps with checkboxes.

**Goal** Remove eligible archived worktrees without deleting branches.

**Architecture** The daemon owns the eligibility check and removal. The desktop scans and confirms one set, then requests one recheck per selection so a slow folder cannot hide the other results.

**Tech stack** TypeScript, Git, SQLite, React, Vitest.

**Spec** [Cleanup design](../specs/2027-01-02-clean-archived-worktrees-design.md)

## Global constraints

Only act on archived sessions with a matching creation record and marker. Never force Git or delete a branch in the new paths. Keep the existing unused archive and individual Remove actions.

## Review focus

- Local edits and ignored settings survive cleanup.
- A different repository, branch or commit cannot pass on a PR number alone.
- A session, program or nested checkout blocks removal.
- Old open PR records require host confirmation.
- Stale selections stay on disk while other removals proceed.

## Conventions

Use the existing session cleanup reservation, host links, typed worktrees RPCs and confirmation dialog. Keep the inventory private.

## Archive and review one worktree

- [x] In `packages/daemon/test/worktree-cleanup.test.ts`, create a real linked checkout and record a merged PR. Assert `expect(existsSync(path)).toBe(false)` and `expect(branchExists(branch)).toBe(true)`. Add negative cases for the first four review risks.
- [x] Run `pnpm exec vitest run worktree-cleanup.test.ts` and see the merged folder remain.
- [x] Add `ArchivedWorktree` to `packages/protocol/src/model.ts` and the ownership and Git checks in `packages/daemon/src/worktrees/archived-worktrees.ts`. Connect them to `packages/daemon/src/sessions/session-service.ts` under the cleanup reservation.
- [x] Expose archived targets, inspection and removal through `packages/protocol/src/methods.ts`, `packages/daemon/src/daemon.ts` and `apps/desktop/src/main/renderer-methods.ts`. Recheck every confirmed row. Run the daemon tests again and commit when they pass.

## Select folders in Settings

- [x] In `apps/desktop/src/renderer/features/settings/ArchivedWorktrees.test.tsx`, use the new RPC rows to exercise selection and cancellation. Expect `screen.getByText('Removed')` alongside a reason for a skipped folder.
- [x] Run `pnpm exec vitest run ArchivedWorktrees.test.tsx` before building the view.
- [x] Add `ArchivedWorktrees()` to `RepositoriesSection.tsx` in the same folder. Show progress, inclusion reasons and a confirmation with paths and the effect on generated files.
- [x] Run the settings tests, exercise the assembled flow, then run lint, type checks, tests and build. Commit and review the full change locally.

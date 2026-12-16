# Sessions Start in Worktrees Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New sessions in a repository start in a git worktree that sessionhub creates, with settings per repository, a push check, trust handling, a main-checkout warning and cleanup on archive.

**Architecture:** A small foundation PR adds the shared interfaces (configuration schema and resolver, the session's created-worktree record, the agent preparer interface, the placeholder branch prefix). Six PRs then build on it in parallel, one per sub-issue of epic #98. All worktree logic lives in the daemon and uses git only. Agent-specific code lives only in `packages/daemon/src/agents/`.

**Tech Stack:** TypeScript, Node, zod, better-sqlite3 migrations in `packages/daemon/src/store/db.ts`, vitest, React for `apps/desktop`.

**Spec:** `docs/superpowers/specs/2026-12-16-sessions-start-in-worktrees-design.md`

## Global Constraints

- Folder template default: `{repoParent}/{repo}-{id}`. Branch: `session/{id}`. Id: first 8 characters of the session UUID, extended by more characters while the folder or branch exists.
- Branch created with `--no-track`.
- Base order: `git fetch origin <default branch>` with a 10 000 ms limit, then `origin/<default branch>`; else the local default branch; else HEAD of the main checkout.
- `copyFiles` default: `[".env", ".env.*"]`. Repository patterns add to the global list. Never overwrite a file in the worktree. Keep the file mode.
- `startSessionsInWorktree` default: `true`.
- No path of one agent (`.claude`, `.codex`, `.gemini`) outside `packages/daemon/src/agents/`.
- sessionhub never pushes, never uses `--force` on `git worktree remove` or `git branch -D`, and never falls back to the main checkout after a failed creation.
- Commit subjects carry the sub-issue: `feat(daemon): ... (#100)`.
- Run tests, typecheck and lint through the bounded wrapper (see the project's bounded-commands memory). Targeted tests: `--memory 4G --cpus 4`.

## Review Focus

- A start folder that is a subfolder of the main checkout which does not exist on the base branch: the session starts at the worktree root and the activity log says so. Test in Task 3.
- A repository whose path contains spaces or non-ASCII characters: creation, copy and the pre-push check all work. Test in Task 3 and Task 5.
- Two sessions started in the same second in the same repository: they get different folders and branches. Test in Task 3.
- The configuration key of a repository given through a symlink: the resolver uses the real path, so the override applies. Test in Task 1.
- A `.env` that is a symlink in the main checkout: copied as a symlink, not followed. Test in Task 3.

## Contracts

| Name                      | Producer (issue) | Consumer (issue) | Shape                                                                                                                                                                                                         | Realization                |
| ------------------------- | ---------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `worktree-settings`       | #99              | #100, #103, #104 | `resolveWorktreeSettings(config: Config, mainCheckout: string): RepositoryWorktreeSettings` in `packages/protocol/src/worktree-settings.ts`                                                                   | pre-merge stub PR (Task 1) |
| `created-worktree-record` | #100             | #104             | `SessionRecord.createdWorktree: CreatedWorktree \| null` with `CreatedWorktree = { path: string; branch: string; baseCommit: string; baseRef: string; mainCheckout?: string }` (`mainCheckout` added in #114) | pre-merge stub PR (Task 1) |
| `worktree-preparer`       | #102             | #100             | `preparerFor(agent: string): WorktreePreparer \| null` in `packages/daemon/src/agents/worktree-preparers.ts`                                                                                                  | pre-merge stub PR (Task 1) |
| `session-branch-prefix`   | #100             | #101, #104       | `SESSION_BRANCH_PREFIX = 'session/'` in `packages/daemon/src/worktrees/session-worktree-names.ts`                                                                                                             | pre-merge stub PR (Task 1) |

## Conventions

- Vocabulary: "main checkout" for the clone folder, "linked worktree" for others, "session worktree" for one sessionhub created. Never "primary", "root worktree" or "sandbox".
- New daemon code for creation and cleanup goes in `packages/daemon/src/worktrees/`. Agent code goes in `packages/daemon/src/agents/`. The warning goes in `packages/daemon/src/worktrees/main-checkout-watch.ts`.
- Git calls go through `git()` / `tryGit()` in `packages/daemon/src/git/git.ts`. Add helpers there when two modules need them.
- Tests make repositories with `packages/daemon/src/worktrees/test-repo.ts`. No test runs a real agent.
- Errors to the owner are `RpcError` with code `worktree_failed`.
- Settings UI follows `apps/desktop/src/renderer/features/settings/fields.tsx` controls and `SectionProps`.

---

## PR 0: Foundation (Towards #99, #100, #102)

### Task 1: Shared interfaces

**Files:**

- Create: `packages/protocol/src/worktree-settings.ts`, `packages/protocol/src/worktree-settings.test.ts`
- Modify: `packages/protocol/src/config.ts` (add `worktrees` to `configSchema`), `packages/protocol/src/index.ts` (export)
- Modify: `packages/daemon/src/store/db.ts` (new migration `ALTER TABLE sessions ADD COLUMN created_worktree TEXT;`), `packages/daemon/src/store/store.ts` (read and write the field as JSON, `null` default)
- Create: `packages/daemon/src/agents/worktree-preparers.ts`, `packages/daemon/src/worktrees/session-worktree-names.ts`
- Test: `packages/daemon/src/store/store.test.ts`

**Interfaces:**

- Produces:
  - `configSchema.worktrees`: `{ startSessionsInWorktree: boolean; path: string; copyFiles: string[]; repositories: Record<string, { startSessionsInWorktree?: boolean; copyFiles?: string[] }> }` with the defaults in Global Constraints.
  - `interface RepositoryWorktreeSettings { startSessionsInWorktree: boolean; path: string; copyFiles: string[]; overridden: boolean }`
  - `resolveWorktreeSettings(config: Config, mainCheckout: string): RepositoryWorktreeSettings`. Pure. The caller passes a real path; the daemon calls `realpathSync` before.
  - `interface CreatedWorktree { path: string; branch: string; baseCommit: string; baseRef: string }` and `SessionRecord.createdWorktree: CreatedWorktree | null`.
  - `interface WorktreePreparer { trust(mainCheckout: string, worktree: string, configDir: string | null): Promise<void>; readonly extraCopyFiles: readonly string[] }` and `preparerFor(agent: string): WorktreePreparer | null`, which returns `null` in this task.
  - `SESSION_BRANCH_PREFIX = 'session/'`, `shortId(sessionId: string, length = 8): string`.

- [ ] **Step 1: Write failing tests**

`worktree-settings.test.ts`: `defaults apply without a worktrees object` (expects `startSessionsInWorktree: true`, `path: '{repoParent}/{repo}-{id}'`, `copyFiles: ['.env', '.env.*']`, `overridden: false`); `a repository override wins over the global value`; `repository copyFiles add to the global list` (`['.env', '.env.*', 'apps/*/.env.local']`); `a repository without an entry follows the global value after the owner turns it off`.
`store.test.ts`: `createdWorktree round-trips and defaults to null`.

- [ ] **Step 2: Run and see them fail**

Run: bounded `pnpm exec vitest run packages/protocol/src/worktree-settings.test.ts packages/daemon/src/store/store.test.ts`
Expected: FAIL, module or field missing.

- [ ] **Step 3: Implement the interfaces above**
- [ ] **Step 4: Run the tests, then typecheck. Expected: PASS**
- [ ] **Step 5: Commit** `feat: add worktree settings, created worktree record and preparer interface (#99)`

---

## PR 1: Repositories settings tab (#99)

### Task 2: Repository list and Repositories tab

**Files:**

- Modify: `packages/daemon/src/launcher/launcher.ts` (add `repositories(): Promise<RepositoryRow[]>`), `packages/protocol/src/methods.ts` (`'repositories.list': { params: Record<string, never>; result: RepositoryRow[] }`), `packages/daemon/src/daemon.ts` (handler), `apps/desktop/src/renderer/api/queries.ts` (`useRepositories()`)
- Create: `apps/desktop/src/renderer/features/settings/RepositoriesSection.tsx`, `RepositoriesSection.test.tsx`
- Modify: `apps/desktop/src/renderer/features/settings/SettingsView.tsx` (`SectionId` gets `'repositories'` after `'github'`)
- Test: `packages/daemon/src/launcher/launcher.test.ts`

**Interfaces:**

- Consumes: `resolveWorktreeSettings` (Task 1).
- Produces: `interface RepositoryRow { name: string; path: string; found: boolean }`. `found` is false for a repository that only has an override.

- [ ] **Step 1: Write failing tests**

`launcher.test.ts`: `repositories lists main checkouts and leaves out linked worktrees`; `repositories keeps an overridden repository the scan no longer finds` (`found: false`).
`RepositoriesSection.test.tsx`: `turning a row to Off writes an override`; `choosing Default removes the override`; `the path template shows an example` (`~/Documents/sessionhub-3f9a2c1d` for `{repoParent}/{repo}-{id}`); `extra patterns of a repository are saved as copyFiles`.

- [ ] **Step 2: Run and see them fail**
- [ ] **Step 3: Implement the method and the tab.** Use the existing `save` path of `SettingsView`; the choice control is a select with Default, On, Off. Default shows the global value, such as "Default (on)".
- [ ] **Step 4: Run tests, typecheck and lint. Expected: PASS**
- [ ] **Step 5: Commit** `feat(desktop): add a Repositories settings tab for session worktrees (#99)`

---

## PR 2: Start new sessions in a worktree (#100)

### Task 3: Create a session worktree

**Files:**

- Create: `packages/daemon/src/worktrees/session-worktree.ts`, `session-worktree.test.ts`
- Modify: `packages/daemon/src/git/git.ts` (add `ignoredFiles(root: string): Promise<string[]>` with `ls-files --others --ignored --exclude-standard`)

**Interfaces:**

- Consumes: `resolveWorktreeSettings`, `SESSION_BRANCH_PREFIX`, `shortId`, `preparerFor` (Task 1).
- Produces: `createSessionWorktree(options: { sessionId: string; startFolder: string; mainCheckout: string; settings: RepositoryWorktreeSettings; agent: string; configDir: string | null; fetchTimeoutMs?: number }): Promise<{ created: CreatedWorktree; cwd: string; copied: string[]; baseNote: string }>`. Throws `RpcError(..., 'worktree_failed')` after it removes what it created.

- [ ] **Step 1: Write failing tests** (repositories from `test-repo.ts`, a bare repository as `origin`)

- `creates <repo>-<id> on session/<id> from origin/<default branch>`: folder exists, `git rev-parse --abbrev-ref HEAD` is `session/<8 chars>`, HEAD equals `origin/main`, `git rev-parse --abbrev-ref @{u}` fails.
- `writes the session marker into the private git folder`: `<common>/worktrees/<name>/sessionhub-session` holds the session id.
- `falls back to the local default branch when the fetch fails` (origin URL points nowhere), and `baseNote` names `main`.
- `falls back to HEAD without origin and without main`.
- `extends the id when the folder exists` (folder `<repo>-<8 chars>` made first): folder ends in 9 characters.
- `two sessions with ids that share 8 characters get different folders`.
- `copies matching ignored files and keeps the mode`: `.env` with mode 0600 and `apps/web/.env.local` with pattern `apps/*/.env.local`; untracked but not ignored files are not copied.
- `never overwrites a file that exists in the worktree`.
- `copies a symlinked .env as a symlink`.
- `starts in the same subfolder, or the root when the subfolder does not exist on the base`.
- `works in a repository path with spaces and non-ASCII characters` (`my repo ö`).
- `refuses with worktree_failed and leaves nothing behind in a repository without commits`: no folder, no `session/` branch.
- `calls the preparer and copies its extraCopyFiles`: a fake preparer passed through a test seam.

- [ ] **Step 2: Run and see them fail**
- [ ] **Step 3: Implement `createSessionWorktree`.** Use `defaultBranch` for the base name; `git worktree add --no-track -b <branch> <path> <base>`; write the marker with `MARKER_FILE` from `hooks.ts`; copy with `fs.cpSync(..., { verbatimSymlinks: true, force: false, errorOnExist: false })` per file after matching patterns with `git check-ignore`-style matching (use `picomatch` only if already a dependency, else `path.matchesGlob`).
- [ ] **Step 4: Run tests. Expected: PASS**
- [ ] **Step 5: Commit** `feat(daemon): create a session worktree from the default branch (#100)`

### Task 4: Use it at session start, and the launcher action

**Files:**

- Modify: `packages/daemon/src/sessions/session-service.ts` (`create`), `packages/protocol/src/methods.ts` (`CreateSessionParams.inMainCheckout?: boolean`), `apps/desktop/src/renderer/features/launcher/Launcher.tsx`, `Launcher.test.tsx`
- Test: `packages/daemon/test/daemon.test.ts`

**Interfaces:**

- Consumes: `createSessionWorktree` (Task 3), `repository()` from `git.ts`.
- Produces: `sessions.create` with `inMainCheckout: true` skips the worktree. `spawn_session` never passes it. The session's `cwd` is the worktree folder and `createdWorktree` is set.

- [ ] **Step 1: Write failing tests**

`daemon.test.ts`: `a session in a main checkout starts in a session worktree` (cwd ends in `-<8 chars>`, `createdWorktree.branch` starts with `session/`, activity names the base and the copied files); `inMainCheckout starts in the main checkout`; `the setting off starts in the main checkout`; `a linked worktree starts in place and gets the marker`; `a failed creation rejects sessions.create with worktree_failed and stores no session`; `spawn_session in a main checkout creates a worktree for the child`.
`Launcher.test.tsx`: `Shift+Enter starts in the main checkout`; `a worktree_failed error shows the message and a Start in the main checkout button`; `starting in a linked worktree that a live session uses shows a warning first`.

- [ ] **Step 2: Run and see them fail**
- [ ] **Step 3: Implement.** Resolve before `insertSession`, so a failure stores nothing. The Tab key keeps choosing the agent; Shift+Tab stays as today.
- [ ] **Step 4: Run tests, typecheck and lint. Expected: PASS**
- [ ] **Step 5: Commit** `feat: start new sessions in their own worktree (#100)`

---

## PR 3: Agent guidance and push check (#101)

### Task 5: Instruction, skill text and pre-push check

**Files:**

- Modify: `packages/daemon/src/agents/tool-schemas.ts` (server instructions), `packages/daemon/src/agents/skill.ts`, `packages/daemon/src/worktrees/hooks.ts` (`SCRIPT`)
- Test: `packages/daemon/src/worktrees/hooks.test.ts`, `packages/daemon/src/agents/mcp-tools.test.ts`

**Interfaces:**

- Consumes: `SESSION_BRANCH_PREFIX` (Task 1), interpolated into `SCRIPT`.

- [ ] **Step 1: Write failing tests**

`hooks.test.ts`: `pre-push refuses a session/ branch when SESSIONHUB_SESSION is set` (exit 1, stderr contains `still has its placeholder name` and `git branch -m`, the repository's own pre-push did not run); `pre-push refuses a push to a remote session/ ref`; `pre-push forwards a renamed branch to the repository's hook`; `pre-push without SESSIONHUB_SESSION forwards as before`; `works in a repository path with spaces`.
`mcp-tools.test.ts`: `server instructions tell the agent to rename a session/ branch before the first push` and contain no `.claude`.

- [ ] **Step 2: Run and see them fail**
- [ ] **Step 3: Implement.** The check reads stdin lines `<local ref> <local sha> <remote ref> <remote sha>`, keeps them, and passes them on to the forwarded hook's stdin. Message text as in the spec.
- [ ] **Step 4: Run tests and lint. Expected: PASS**
- [ ] **Step 5: Commit** `feat(daemon): refuse to push placeholder session branches (#101)`

---

## PR 4: Trust new worktrees (#102)

### Task 6: Preparers for Claude, Codex and Gemini

**Files:**

- Modify: `packages/daemon/src/agents/worktree-preparers.ts`
- Create: `packages/daemon/src/agents/worktree-preparers.test.ts`

**Interfaces:**

- Produces: `preparerFor('claude' | 'codex' | 'gemini')` returns a preparer; any other name returns `null`.

- [ ] **Step 1: Check each agent's current trust record** in its docs or installed CLI before writing code. Record the format found in the PR body. Expected today: Claude `projects[<path>].hasTrustDialogAccepted` in `.claude.json` (see `mcpFile` in `claude-install.ts`); Codex `[projects."<path>"] trust_level = "trusted"` in `~/.codex/config.toml`; Gemini `~/.gemini/trustedFolders.json`.
- [ ] **Step 2: Write failing tests** with a temporary home folder: `claude trusts the worktree when the main checkout is trusted`; `claude leaves an untrusted main checkout alone`; the same two for codex and gemini; `a file that does not parse is left unchanged`; `claude names .claude/settings.local.json in extraCopyFiles`.
- [ ] **Step 3: Implement.** Write files with a temporary file and rename, as `claude-install.ts` does.
- [ ] **Step 4: Run tests. Expected: PASS**
- [ ] **Step 5: Commit** `feat(daemon): trust session worktrees in each agent's trust record (#102)`

---

## PR 5: Main checkout warning (#103)

### Task 7: Watch the main checkout of worktree sessions

**Files:**

- Create: `packages/daemon/src/worktrees/main-checkout-watch.ts`, `main-checkout-watch.test.ts`
- Modify: `packages/daemon/src/daemon.ts` (`mcp.call` appends the warning to `text`; `answerHook` adds it to the Stop reason), `packages/protocol/src/model.ts` (`attentionKind` gets `'checkout'`)

**Interfaces:**

- Consumes: `repository()` and `uncommittedFiles()`/`headCommit()` from `git.ts`.
- Produces: `class MainCheckoutWatch { check(session: SessionRecord): Promise<string | null> }`. Returns the warning text once per change, takes the snapshot on first sight, and sets attention `Changed files in the main checkout of <repo>` with kind `'checkout'`.

- [ ] **Step 1: Write failing tests**: `no warning on first sight`; `a new file in the main checkout warns once and names it`; `a moved HEAD warns`; `names at most 5 files and counts the rest`; `changes inside the worktree never warn`; `a session whose folder is the main checkout never warns`; `an outside session never warns`; `the warning sets attention kind checkout`.
- [ ] **Step 2: Run and see them fail**
- [ ] **Step 3: Implement.** Snapshots live in memory; after a daemon restart the first check takes a new one.
- [ ] **Step 4: Run tests, typecheck. Expected: PASS**
- [ ] **Step 5: Commit** `feat(daemon): warn when a worktree session changes the main checkout (#103)`

---

## PR 6: Remove unused worktrees on archive (#104)

### Task 8: Cleanup on archive

**Files:**

- Create: `packages/daemon/src/worktrees/remove-unused.ts`, `remove-unused.test.ts`
- Modify: `packages/daemon/src/sessions/session-service.ts` (`archive` calls it after the stop), `packages/daemon/src/worktrees/folders-in-use.ts` if a helper for live sessions is needed

**Interfaces:**

- Consumes: `CreatedWorktree`, `SESSION_BRANCH_PREFIX` (Task 1).
- Produces: `removeUnusedWorktree(created: CreatedWorktree, inUseByOtherSession: boolean): Promise<'removed' | 'kept' | 'branch-kept' | 'holds-worktree'>` (as built in #111).

- [ ] **Step 1: Write failing tests**: `removes an unused worktree and its branch`; `keeps a worktree with a commit`; `keeps one with an uncommitted change`; `keeps one whose branch was renamed`; `keeps one with an upstream`; `an ignored .env alone does not keep it`; `keeps one another live session uses`; `ending a session removes nothing` (in `daemon.test.ts`).
- [ ] **Step 2: Run and see them fail**
- [ ] **Step 3: Implement** by comparing HEAD with `created.baseCommit` (a SHA; `baseRef` is for the log only), with `git worktree remove` and a guarded `git update-ref -d refs/heads/<branch> <baseCommit>` (as built in #111; `git branch -d` refuses most of these branches), no `--force`. Log the result in the session activity.
- [ ] **Step 4: Run tests, typecheck. Expected: PASS**
- [ ] **Step 5: Commit** `feat(daemon): remove unused session worktrees on archive (#104)`

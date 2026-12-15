# Worktrees tab: track the worktrees that agents make

## Intent

Agents make git worktrees to work on several branches at once. They often leave them behind after the pull request merges. Old worktrees fill the disk, and the Changes tab compares their old copies with main, so merged work looks open. On 2026-12-15 the owner found 22 such worktrees in one repository.

sessionhub knows every session, so it can know which worktrees each session made, whether each one is still needed, and remove it when it is not. The owner wants this to be deterministic. sessionhub must not depend on an agent that remembers to report its worktrees, and it must work the same for every agent.

## Goals

- sessionhub knows which session made a worktree, without help from the agent.
- sessionhub finds the pull request of a worktree's branch, without help from the agent.
- The Overview's side panel has a Worktrees tab. It lists the worktrees of the session, each with a state and the reason for that state.
- The owner can open a worktree in the editor, and remove a worktree that is safe to remove.

## Non-goals

- A general worktree manager. Worktrees that no session claims are not listed.
- A reminder to the agent at the end of a turn. The marker makes it unnecessary.
- Windows support. The hook is a POSIX shell script, like the rest of sessionhub's terminal setup.

## Anti-goals

- sessionhub must never remove work that is not saved somewhere else. A removal must fail rather than lose a commit or an uncommitted file.
- No paths or behavior specific to one agent, such as `.claude/worktrees`. The design uses git and the session environment only.
- sessionhub must never change a repository's hooks, its configuration, or the global git configuration.

## Design

### Who made a worktree: a marker written by a git hook

sessionhub already sets `SESSIONHUB_SESSION` in the environment of each agent terminal. Every git command that the agent runs inherits it.

For agent terminals, sessionhub adds one git configuration entry through the environment: `core.hooksPath` points at a hooks folder that sessionhub owns, in its state folder. Git reads the entry from `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`. sessionhub appends its entry after any entries that the environment already has. Nothing on disk changes outside sessionhub's own folder. Shell tabs do not get the entry.

`core.hooksPath` replaces the repository's hooks folder, so each hook in sessionhub's folder forwards to the repository's real hook. The hook finds its own entry among the `GIT_CONFIG_*` variables by its folder. It then finds the real folder by asking git again with only the entries before its own (`GIT_CONFIG_COUNT=<index> git rev-parse --git-path hooks`). It does not keep the index in a variable of its own, because a tool can pass on the `GIT_CONFIG_*` variables and drop the others. It then runs the real hook with the same arguments and the same input, and exits with its exit code. If the real folder is sessionhub's own folder, it runs nothing. sessionhub's folder holds one forwarding script for every hook name that git documents.

Git runs `post-checkout` when `git worktree add` checks out the new worktree. The first argument is then the null commit, and the hook runs inside the new worktree. In that case, and only when the worktree's private git folder (`git rev-parse --git-dir`) differs from the common one, the hook writes a file `sessionhub-session` into the private git folder, with the value of `SESSIONHUB_SESSION`. A failure to write the marker does not change the hook's exit code.

The private folder (`<common git dir>/worktrees/<name>/`) is not part of the worktree's files, so the marker never shows as an untracked file. Git deletes it with the worktree.

Git skips the hook for `git worktree add --no-checkout`, and tools that use a git library instead of the git command do not run hooks. For those cases a folder that the agent declares with `declare_workspace` still claims the worktree.

### Which worktrees belong to a session

For each repository that a session works in (its folder and its declared folders, as the Changes tab finds them), sessionhub reads `git worktree list --porcelain -z`. A linked worktree belongs to the session when one of these is true:

- its marker names the session;
- the session's folder is inside it;
- the session declared a folder inside it.

A worktree that the marker claims also becomes a declared folder of the session, so the Changes tab shows it without help from the agent.

### The pull request of a worktree

For each worktree with a branch and a GitHub remote, sessionhub asks GitHub for the pull requests whose head branch has that name, in the repository of the remote that the branch pushes to. A pull request matches only when its head commit is the worktree's current commit or is in its history. Branch names get reused, so the name alone is not proof. When several match, an open one wins, then the newest.

A matched pull request becomes a pull request artifact of the session, as if the agent had reported it. The existing polling then keeps its state current, and the Overview lists it. Without network access, or with GitHub turned off in the configuration, no pull request is detected.

### The state of a worktree

Each worktree gets one state, checked in this order:

| State             | When                                                                                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| In use            | A process on the machine has its current folder inside the worktree. sessionhub reads `/proc/<pid>/cwd` on Linux and `lsof` on macOS.                                 |
| Unsaved work      | It has uncommitted or untracked files (ignored files do not count), or its current commit is not on any remote branch and is not the head commit of its pull request. |
| Pull request open | Its pull request is open or a draft.                                                                                                                                  |
| Safe to remove    | Its pull request is merged or closed, and none of the above.                                                                                                          |
| No pull request   | None of the above, and no pull request matched.                                                                                                                       |

Each state comes with a short reason, such as "3 uncommitted files" or "Pull request #48 merged".

An editor that has the folder open usually does not change its current folder to it, so the process check cannot see it. That is why every removal asks the owner to confirm.

### The Worktrees tab

The Overview's side panel gets a third tab, Worktrees, next to Artifacts and Activity. The tab shows the number of worktrees, as the other tabs do. Each row shows the folder name, the branch, the repository, the age, the state, its reason and the pull request. Every row has "Open in editor", which runs the editor command from the configuration with the worktree's folder. Rows that are safe to remove also have "Remove", which asks for confirmation and says what is deleted. There is no button that removes all safe worktrees at once: each removal is a decision about one folder.

### Removing a worktree

The daemon checks the state again at the moment of removal and refuses unless it is still "Safe to remove". It then runs `git worktree remove <path>` without `--force`, and `git branch -D <branch>`. When the pull request merged and the remote branch still points at the pull request's head commit, it also deletes the remote branch. A failure to delete the remote branch does not undo the local removal, and the result reports it.

## Approaches considered

- **Agent reports only** (`declare_workspace`). Simple, but an agent that forgets leaves the worktree untracked. This was the cause of the 22 stale worktrees. It stays as a fallback.
- **A reminder at the end of the turn** that asks the agent about new, unclaimed worktrees. More deterministic than reports only, but still depends on the agent. The marker replaces it.
- **A `git` wrapper on the PATH of agent terminals.** Deterministic, but it sits in front of every git command, and agents that call git by its full path skip it.
- **Configuration-based hooks** (`hook.<name>.command`). They would need no forwarding, but git 2.53 ignores them. Tested on 2026-12-15.
- **The marker hook through `core.hooksPath` in the environment** (chosen). Deterministic and the same for every agent. The cost is the forwarding layer, which must keep the repository's own hooks working.

## Risks

- A bug in the forwarding scripts breaks commits in agent sessions. Tests run real git commands against repositories with their own hooks, with `core.hooksPath` set in the repository, and with other `GIT_CONFIG_*` entries already in the environment.
- Each hook call costs one extra shell and one `git rev-parse`. `reference-transaction` runs several times per commit, which adds a few milliseconds.
- `lsof` on macOS is slow on machines with many processes. The list runs it once per refresh, every 30 seconds while the Overview is open. If that is too slow, a short cache is the next step.

## What is left to the builder

The names of the new protocol methods and types, how often the tab refreshes, and the exact wording of the reasons, within the rules above.

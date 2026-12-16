# Sessions start in worktrees

## Intent

The owner wants no session to change the main checkout of a git repository. The main checkout is the folder where the repository was cloned, as opposed to a linked worktree (a second working folder that `git worktree add` makes). Work in the main checkout mixes the changes of several sessions, blocks the owner's own work there, and makes it hard to review what one session did.

The first idea was to let the agent create a worktree when it needs one, and to block or warn when it changes the main checkout. That depends on each agent's hook system, which only Claude Code has in sessionhub today, and on the agent following the rule. The owner chose a more reliable way: sessionhub creates the worktree when it starts a session in a repository, and the agent starts inside it. sessionhub starts every agent in a folder that it chooses, so this works the same for Claude, Codex and Gemini.

## Goals

- A new session that the owner starts in the main checkout of a repository starts in a new linked worktree of that repository.
- A new session that starts in a linked worktree uses that worktree. sessionhub creates nothing.
- The owner turns the behavior on or off for all repositories, and overrides it for each repository, in a new Repositories tab of the settings.
- An agent cannot push a branch that still has its placeholder name.
- sessionhub removes a worktree that it created and that the session never used.
- An agent that changes the main checkout anyway gets a warning, and the owner sees it in the app.

## Non-goals

- Moving or renaming a worktree folder while a session runs. Agents and shells hold the folder's path, and Claude Code ties its resume to the path.
- Readable folder names. The folder carries the session's short id. The owner accepted this. The branch gets a readable name from the agent.
- A pre-tool hook that blocks edits before they happen. sessionhub can add one per agent later, in that agent's adapter.
- Installing dependencies in a new worktree. The agent runs the install that the project needs. Copying ignored files is limited to the patterns in the configuration.
- Changing sessions that already exist. They keep their folder, also when they reopen.

## Anti-goals

- sessionhub must never remove work. It removes a worktree only when the worktree holds no commit and no file that exists nowhere else.
- No paths or behavior specific to one agent outside that agent's adapter. Everything in this design uses git, the daemon and the MCP server, which all agents share.
- sessionhub must never push, and must never make a branch that pushes to the default branch by accident.
- sessionhub must not decide the final branch name. The agent picks it from the owner's own instructions.

## Approaches

1. The agent creates the worktree, and sessionhub enforces the rule. A Claude PreToolUse hook denies edits in a main checkout, and a neutral check warns about changes there. This keeps worktree names and timing with the agent, which knows the task. But only Claude can be blocked before the edit, and every agent must remember the rule.
2. sessionhub creates the worktree when the session starts. This is reliable and the same for every agent. The cost is a placeholder name for the folder and the branch, an empty worktree for a session that only reads, and a new worktree without installed dependencies.
3. A per-session or per-repository switch on approach 1. This only changes where the rule applies, not how reliable it is.

The owner picked approach 2, with the neutral warning of approach 1 as a fallback.

## Design

### When sessionhub creates a worktree

When the owner starts a session (from the launcher, or a child session through `spawn_session`), sessionhub resolves the repository of the start folder:

- The folder is not in a git repository: the session starts in the folder, as today.
- The folder is in a linked worktree: the session starts in the folder. sessionhub writes its session marker into the worktree's private git folder if no live session holds the worktree yet, so the Worktrees tab shows it under the new session.
- The folder is in the main checkout, and the setting for the repository is off: the session starts in the folder, as today.
- The folder is in the main checkout, and the setting is on: sessionhub creates a worktree and starts the session in it. If the start folder was a subfolder of the main checkout, the session starts in the same subfolder of the worktree.

If another live session already works in the chosen linked worktree, the launcher shows a warning before it starts. It does not block the start.

The launcher has a second action, "Start in the main checkout", on Shift+Enter. It starts the session in the folder that the owner picked and creates no worktree, whatever the setting says. `spawn_session` has no such option, so an agent cannot opt out.

`spawn_session` takes no branch name either. Its description, its `cwd` field and the skill tell the agent which folder to pass: its own worktree, to let the child work on the same branch, or the main checkout, to give the child a session worktree on a separate branch. The skill also warns that two sessions that edit one worktree at the same time can overwrite each other's work. (Owner's decision during the build.)

A main checkout whose git folder is elsewhere, made with `git init --separate-git-dir`, counts as a main checkout and not as a linked worktree.

### When sessionhub cannot create the worktree

If any step of the creation fails, for example because the repository has no commits, the disk is full or the branch name is taken in a way that sessionhub cannot work around, the session does not start. sessionhub never falls back to the main checkout on its own. It removes what it created up to that point. The launcher shows the git error and offers "Start in the main checkout". `spawn_session` returns the error to the calling agent, and the CLI's create command prints it.

The setting is read when the session starts. A session that reopens keeps its folder.

### Name, place and base

The short id is the first 8 characters of the session's id, which is a UUID.

- Folder: the path template `{repoParent}/{repo}-{id}` by default, for example `~/Documents/konsole-is/sessionhub-3f9a2c1d`. `{repo}` is the folder name of the main checkout, and `{repoParent}` is the folder that holds it. The owner can change the template in the Repositories tab.
- Branch: `session/{id}`, for example `session/3f9a2c1d`. The branch prefix is fixed, because the push check recognizes it.
- If the folder or the branch already exists, sessionhub adds the next characters of the session id until both are free.

The base of the branch is `origin/<default branch>`. sessionhub runs `git fetch origin <default branch>` with a limit of 10 seconds first. It finds the default branch from `refs/remotes/origin/HEAD`, else from the branches `main` and `master`, looked up by their full names so that a tag called `main` never counts. The fetch runs in a scratch repository that shares the objects of the main checkout and has its own configuration, so no program of the repository's configuration runs. Fetches of one repository run one at a time, and the time a start waits for an earlier fetch counts toward its 10 seconds. A fetch never moves `origin/<default branch>` back: when another git moved it during the fetch, that value stays. If the fetch fails or there is no `origin`, the base is the local default branch, and if that does not exist, the HEAD of the main checkout. The session's activity log names the base that sessionhub used.

sessionhub creates the branch with `--no-track`. A branch that tracks `origin/main` could push to `main` with a plain `git push`. Without an upstream, the first push names its target, and by then the branch has its real name.

sessionhub runs `git worktree add` itself, not in an agent terminal, so its git hook does not run. sessionhub writes the session marker into the new worktree's private git folder directly, the same file that the hook writes.

The repository is not trusted yet when sessionhub creates the worktree, so its git calls run none of the repository's programs: no hooks, no fsmonitor, and no filter driver that the repository's own configuration defines. When git cannot list the repository's filters, the creation fails. The session record keeps the real path of the main checkout, because git cannot find it from the worktree when the main checkout's git folder is elsewhere.

The agent starts after sessionhub took the first snapshot of the main checkout for the warning below, or after 1.2 seconds. A start that waits while the owner archives the parent session, or while the daemon stops, starts no agent.

### Local files that git does not copy

A new worktree holds only tracked files. Files such as `.env` exist only in the main checkout, and without them a session can fail its first run. After `git worktree add`, sessionhub copies the files of the main checkout that git ignores and that match a list of patterns. The global list is `.env` and `.env.*` by default. Each repository can add patterns in the Repositories tab. Patterns are relative to the repository root and use git's pattern syntax, so `apps/*/.env` works.

sessionhub finds candidates with `git ls-files --others --ignored --exclude-standard`, so it never walks `node_modules` unless a pattern asks for it. It keeps the file mode, copies a symlink as a symlink, and never overwrites a file that exists in the worktree. It copies a file only when git ignores it in the worktree too: a file that only an uncommitted `.gitignore` rule of the main checkout ignores would be an ordinary untracked file there, and a `git add .` could commit it. The session's activity log names the files that it copied and the files that it did not copy for this reason.

Each agent adapter can add files that the agent keeps for each folder, such as `.claude/settings.local.json` for Claude Code. That list lives in the adapter, not in the core.

### Trust prompts

Claude Code, Codex and Gemini can ask whether the owner trusts a folder that they have not seen, and a new worktree is always such a folder. The prompt could catch the first prompt that sessionhub types. So each agent adapter marks the new worktree as trusted in that agent's own trust record, but only when the main checkout is already trusted there. An adapter that cannot tell leaves the record alone, and the owner answers the prompt. The builder checks each agent's current trust format.

### Repositories tab

The settings view gets a Repositories tab after GitHub. It holds:

- A switch: "Start new sessions in a worktree". It is on by default.
- The path template for new worktrees, with an example of the result.
- The file patterns that sessionhub copies into each new worktree, `.env` and `.env.*` by default.
- A list of repositories. Each row shows the name, the path of the main checkout, a choice of Default, On or Off, and the extra file patterns of the repository. Default follows the switch.

The list holds the repositories that the launcher's scan finds (the `roots` folders to `scanDepth`), without linked worktrees, and every repository that has an override, also when the scan no longer finds it. A row with an override has a way to remove the override.

The configuration holds:

```json
"worktrees": {
  "startSessionsInWorktree": true,
  "path": "{repoParent}/{repo}-{id}",
  "copyFiles": [".env", ".env.*"],
  "repositories": {
    "/home/user/Documents/notes": { "startSessionsInWorktree": false },
    "/home/user/Documents/shop": { "copyFiles": ["apps/*/.env.local"] }
  }
}
```

The keys of `repositories` are the real paths of main checkouts. The daemon and the tab fill the path template with one shared function, `sessionWorktreePath`. A repository without an entry follows the global value. The `copyFiles` of a repository add to the global list.

### What the agent is told

The MCP server instructions in `tool-schemas.ts` reach every agent. They get one short rule: when the session runs in a worktree on a `session/` branch, work there and not in the main checkout, and rename the branch with `git branch -m` to a name that fits the task and the repository's conventions before the first push. The skill text repeats the rule with an example. Neither text names a path or a naming convention for the final branch.

### Push check

sessionhub's hooks folder already forwards every git hook for agent terminals. The `pre-push` script gets a check before it forwards. When `SESSIONHUB_SESSION` is set and a line on its input names a local ref under `refs/heads/session/` or a remote ref under `refs/heads/session/`, it prints the text below. A push that deletes a remote `session/` branch passes, because it publishes no placeholder name.

```
sessionhub: the branch session/3f9a2c1d still has its placeholder name. Rename it with
git branch -m <name>, using a name that fits the task, then push again.
```

and exits with status 1. Shell tabs do not get sessionhub's hooks folder, so the owner can still push such a branch by hand.

### Warning about the main checkout

A session in a worktree can still change the main checkout, for example by absolute path. Sessions from before this feature also still run in main checkouts.

For each repository that a session works in, sessionhub keeps a snapshot of the main checkout: its HEAD and its uncommitted files with their modification times. It takes the first snapshot when the session starts or when the daemon first sees the session. On each sessionhub MCP call of the session, and at the end of each Claude turn, sessionhub compares the main checkout with the snapshot. If HEAD moved or files changed, sessionhub:

- adds a warning to the reply of that MCP call (or to the Stop reminder for Claude), which names up to 5 files and says to move the work into the session's worktree and restore the main checkout,
- marks the session as needing the owner, with the message "Changed files in the main checkout of <repo>",
- takes a new snapshot, so the same change warns once.

The check runs only for a session whose own folder is in a linked worktree. A session whose folder is the main checkout, such as a session from before this feature or one in a repository whose setting is off, works there on purpose, so it gets no warning. The check also does not run for a session marked `outside`. (Builder's call, settled in review.) When the main checkout's git folder is elsewhere, sessionhub watches the main checkout that it recorded at the creation. For a linked worktree of such a repository that sessionhub did not create, it cannot find the main checkout and does not watch it.

### Removing an unused worktree

When the owner archives a session, sessionhub removes each worktree that it created for the session, if all of these hold:

- HEAD is still the base commit.
- `git status --porcelain` is empty, ignored files aside.
- The branch has no upstream and is still named `session/<id>`.
- No other live session works in it, no process has a folder in it, and sessionhub is not opening it in an editor or a terminal.
- No other registered worktree lies inside it, because removing it would delete that worktree's uncommitted files.

Before the removal, sessionhub records the session's other marked worktrees, so that they stay in the Changes and Worktrees tabs. It removes the worktree with `git worktree remove`, without `--force`. It deletes the branch with `git update-ref -d refs/heads/<branch> <base commit>`, which deletes it only while it still points at the base commit, and keeps it when another worktree has it checked out. `git branch -d` would refuse most of these branches, because their base, a fresh `origin/<default branch>`, is often ahead of the local default branch. If any step fails, the worktree stays and the Worktrees tab shows it. A new session, an editor or `declare_workspace` that names a folder under removal waits for the removal to end. sessionhub removes nothing when a session ends, because an ended session can reopen.

## Risks

- Copied `.env` files put secrets in more folders. They stay on the same machine, and cleanup removes them with the worktree.
- A new worktree has no installed dependencies, so the first test or build in a session takes longer.
- `git fetch` at every start needs the network. The 10 second limit and the fallback keep a session start from hanging.
- An agent that ignores the instruction keeps the placeholder name until the push check stops it. The owner then sees one failed push.
- The warning compares states, not actions. If the owner edits the main checkout while a session runs, the session can get a warning for the owner's change. The warning text says so.

## Left to the builder

- Where the daemon method lives that lists repositories for the tab.
- The exact text of the instruction, the skill section and the warning, within the rules above.
- How the snapshot for the warning is stored, as long as it survives a daemon restart or is taken again after one.

# Architecture

sessionhub has three programs. The daemon owns the sessions and the data. The desktop app shows them. The command line tool connects agents to the daemon.

```mermaid
flowchart LR
  subgraph agent["Agent session (Claude Code)"]
    claude[claude]
    hook["sessionhub hook"]
    mcp["sessionhub mcp"]
  end
  daemon["Daemon (sessionhubd)"]
  db[(SQLite)]
  app["Desktop app (Electron)"]
  gh["gh api graphql"]

  claude -- "hook events on stdin" --> hook
  claude -- "MCP tool calls (stdio)" --> mcp
  hook -- "hooks.event" --> daemon
  mcp -- "mcp.call" --> daemon
  daemon -- "PTY: types comments, reads output" --> claude
  daemon --- db
  daemon -- "polls pull requests" --> gh
  app <-- "JSON-RPC over a Unix socket" --> daemon
```

## The daemon

The daemon (`packages/daemon`) is a Node.js process, separate from the app. From a checkout it runs on the system Node.js. In a packaged app it runs on the Node.js inside Electron (see [Packaged app](#packaged-app)). It owns:

- One pseudo-terminal (PTY) per agent and per shell, through node-pty. An agent terminal starts your shell as an interactive shell that is not a login shell (`$SHELL -i`), and types the agent command into it, so your interactive startup file, direnv and shell functions apply. Other variables come from the environment of the daemon. A start prompt goes into the variable `SESSIONHUB_PROMPT` of that terminal, and the typed command reads it, so the shell never reads the prompt as input. The variable stays in the environment of the agent terminal and of the programs that the agent starts. The daemon refuses a prompt that starts with `-`, because an agent can read it as an option, unless the agent's `prompt` template puts the prompt after `--`. It also refuses a prompt that is one lowercase word, such as `logout`, because an agent can read it as a subcommand, and a prompt larger than 100 KB. The folder of a session must be an absolute path. The daemon stores the real path of the folder, with each symlink resolved. A session that another session starts can give a folder relative to the folder of that session. The daemon removes the variables that Claude Code sets for its own child processes, such as `CLAUDECODE` and `CLAUDE_CODE_ENTRYPOINT`, and `ELECTRON_RUN_AS_NODE` from the environment of each terminal. Owner settings such as `CLAUDE_CONFIG_DIR` stay. A ring buffer keeps the output, so a client that attaches later sees the screen.
- A SQLite database (`node:sqlite`) with sessions, status reports, activity, artifacts, explanations, test links, coverage reports, comment threads and review marks.
- A poller that reads linked pull requests through `gh`, with GraphQL queries of up to 20 pull requests each. It reads the pull requests of running sessions more often than the others.

Clients talk to the daemon over a Unix socket with newline-delimited JSON-RPC. `packages/protocol/src/methods.ts` lists every method with its parameters and result, and the daemon and every client type-check against that one list. The daemon pushes three notifications: `changed` (a topic and a session id, so clients read the data again), `terminal.data` and `terminal.exit` (only to clients that attached to that terminal).
Each `terminal.data` carries `start`, the position of its output in all the output of the terminal. `terminals.attach` returns `end`, the position where its buffer ends. Both count UTF-16 code units, so a client can drop output that the buffer already holds.

When the daemon stops, it kills the terminals that it hosts. The agents that it kills do not end their sessions: while the daemon stops, an agent terminal that exits changes no session, and the daemon answers each hook event with an error, so the hook spools it. When the daemon starts, it marks sessions that ran before as "needs reopen", because their processes did not survive. Then it reopens them one at a time with the agent's resume command. A session that does not reopen keeps the mark, and the daemon logs the error. The owner can then reopen it with the Reopen button.

## The command line tool

`packages/cli` holds the `sessionhub` command.

- `sessionhub hook claude <event>` runs for every Claude Code hook. It reads the event from stdin and sends it to the daemon over the same Unix socket. It always exits 0, and it prints only what the daemon answers for a `Stop` event (see below). When the hook cannot connect within 800 ms, or cannot send the event within 1500 ms (2500 ms for a `Stop`), it appends the event to `~/.local/state/sessionhub/spool.jsonl`. It also spools the event when the daemon does not answer within 1500 ms (2500 ms for a `Stop`), or answers with an internal error. It does not spool an event that the daemon refused as invalid, because the daemon would refuse it again. The daemon reads the spool when it starts, before it marks sessions for a reopen, and every 30 seconds while it runs. Each event carries a random id, and the daemon skips an id that it handled, so an event that reached a slow daemon and then went to the spool counts once. A spooled event whose time is older than the newest accepted event of its session that came over the socket changes no state, and no session id, transcript or configuration folder. A spooled `SessionEnd` of a hosted session from before the start of the daemon does not end the session, because the earlier daemon killed that agent when it stopped. When the spool reaches 4 MiB, the hook drops new events and counts them, and the daemon logs the count when it reads the spool. The daemon skips a spooled event that it cannot handle and logs it. If a daemon stopped while it read the spool, the next daemon adds that whole spool, handled events included, to the end of `spool.jsonl.bad` and does not read it.
- `sessionhub mcp` is the MCP server that each Claude session starts. It lists the tools and forwards every call to the daemon. When the daemon does not run, it starts the daemon first. It also sends the server instructions: the short rules for when an agent calls each tool.
- `sessionhub install` writes the hooks into the `settings.json` of a Claude configuration folder, writes the `sessionhub` skill (`packages/daemon/src/agents/skill.ts`) to `skills/sessionhub/SKILL.md` there, and registers the MCP server with `claude mcp add`. The skill holds the longer guidance on how to write reports, which Claude loads only when it uses the tools. `sessionhub uninstall` removes all three, with `claude mcp remove` for the MCP server, and keeps the hooks of other tools.

## How the daemon finds the session of a hook or a tool call

The agent terminal of a session that sessionhub starts gets `SESSIONHUB_SESSION` in its environment, and hooks and the MCP server pass it on. Shell tabs do not get it, so a Claude that you start in a shell tab is a session of its own. The daemon ignores hooks in that environment whose Claude session id differs from the one it recorded, such as those of a `claude -p` that the agent runs. Each hook event also carries the names of its parent processes. The Claude that ran a hook is the parent of the hook, or its grandparent when the parent is a shell. The daemon records that Claude for the first hook of a run. It takes a new Claude session id while the session starts. After that, it takes one only from a `SessionStart` after a clear or a resume, or any `SessionStart` while the session is ended, and only when the recorded Claude ran the hook. For a `claude -p` that the agent runs, the agent is a farther parent, so its id is ignored. A compaction never changes the id. If the session ended and its recorded Claude no longer runs, a new Claude takes over when its `SessionStart` comes over the socket, and its parent processes reach the shell of the agent terminal with no process on the way that ran a hook of the session itself. These rules use only what the hook recorded, so they also work for spooled events.

The agent of a session runs while the shell of its agent terminal has a job in the foreground: the foreground process group of the terminal is not the process id of the shell. A script that starts the agent without `exec` counts too. On Linux the daemon reads the group from `/proc/<pid>/stat` when it needs it. On macOS it runs one `ps` call for all agent terminals every second, and before it types a comment or answers a permission prompt. Comments and answers need a running agent and a session that has not ended. If the daemon cannot read the group, it types nothing and logs this once. The daemon applies no state change from a hook to an archived session, or to a hosted session whose agent terminal has no foreground job. A reopen keeps an agent terminal with a foreground job, also when the session ended. A session that started in another terminal has no such variable. The hook then sends the chain of its parent process ids, which includes the agent process, and the daemon creates an "outside" session for the agent's session id. The agent also starts the MCP server, so the parent process id of the MCP server is the agent process. An MCP call carries that id, and the daemon finds the session whose chain contains it. The hook reads the chain from `/proc` on Linux, and from one `ps` call on macOS.

## The agent tools

The MCP server gives the agent these tools. Their schemas are in `packages/daemon/src/agents/tool-schemas.ts`.

| Tool                | Purpose                                                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_status`       | Returns the summary, phases and diagram that the overview shows now, so that the agent changes them                                                                                                        |
| `report_status`     | A short recap of the session, optional phases with collapsible steps, each with optional links to pull requests, issues, artifacts, files and web pages, and an optional Mermaid diagram for the overview  |
| `explain_changes`   | Groups changed files into changes with a summary and a note per file                                                                                                                                       |
| `link_tests`        | Links a test file to the code it covers, with one line per test. With a coverage report from running only those tests (`coverage_file`), sessionhub checks that the tests run the changed lines.           |
| `report_coverage`   | A coverage report of the full suite: LCOV, Cobertura XML or a Go cover profile                                                                                                                             |
| `add_artifact`      | A pull request, issue, document or link for the overview                                                                                                                                                   |
| `reply_to_comment`  | The agent's answer to a comment thread                                                                                                                                                                     |
| `ask_owner`         | Hands review feedback from a pull request or issue back to the owner with a question. The entry waits for the owner in the Git tab, with the question.                                                     |
| `spawn_session`     | Starts a child session in another folder. Sessions nest at most 3 levels below a session that the owner started, and a session runs at most 10 child sessions at a time.                                   |
| `send_to_session`   | Sends a message to the parent session or to a direct child session. sessionhub types it into that agent after a `[sessionhub message from session ...]` line. `read_status` lists the parent and children. |
| `declare_workspace` | Adds another folder that the session changes                                                                                                                                                               |
| `name_session`      | Gives the session a short title for its task. A title that the owner typed stays.                                                                                                                          |
| `end_turn`          | The last call of a turn. It says whether the agent waits for an answer from the owner, and the question. At the `Stop`, the session shows "Needs you" with the question, or "Idle".                        |

Hooks also collect artifacts without the agent's help: issue and Claude artifact links in tool output, the link of a pull request that a call opens (the link that `gh pr create` prints, or the `html_url` or bare link in the answer of `gh api` with a POST to `repos/<owner>/<repo>/pulls` or of an MCP tool named `create_pull_request`), and Markdown files that the agent writes. Only those pull requests, and the ones the agent adds with `add_artifact`, are tracked.

## Comments

When you comment on code, the daemon types the comment into the agent terminal. It starts with a reference such as `[sessionhub comment 12 · internal/restore.go lines 52-53]`. The agent answers with `reply_to_comment`. When it answers in plain text instead, the daemon reads the answer from the transcript (the JSONL log that Claude Code writes for each session) when the agent's turn ends, that is, on the `Stop` hook. It takes the answer only when the prompt of that turn starts with the comment's reference, so one turn answers at most one comment.

A GitHub review thread is a thread like any other. Each session that tracks the pull request keeps its own copy of it. The Changes view of a session shows the threads of the session and of all its descendants, and shows each GitHub thread once, with each GitHub comment once and the messages written in every copy. The daemon picks the copy for a reply when the reply arrives. A session runs here when its agent runs, as described above, and the session has not ended. The reply goes to the copy of the viewing session when that session runs. Otherwise it goes to the copy whose agent wrote last, if that session runs, or else to the copy of another running session in the view. When no session with a copy in the view runs, the reply is refused. Your first message to a copy also carries the reviewer's comment to the agent. Each message of the session in the thread has a "Post to GitHub" button, which posts that message as a reply on GitHub. "Resolve on GitHub" resolves the thread there and marks every copy of it. A reply to a resolved thread opens every copy of it again here.

## Auto-fix

When auto-fix is on in Settings, under Review alerts, the daemon sends new review feedback to the session that owns the pull request or issue. It looks again after each read of the code host and after each change of a session. A session gets its new entries in as few messages as fit in 8000 characters, one block per entry, with the owner's instructions once at the end of each message. In the default mode the daemon sends only while the agent waits for input. It never types into a prompt for a permission. An entry that waited when auto-fix was turned on is never sent, and an entry stays waiting for the owner while the agent of its session does not run. A review thread that the session has no copy of also stays waiting.

The session answers each entry with `reply_to_comment` and `resolved: true`, and the daemon posts the answer and shows the entry as Auto-fixed. When an entry needs the owner's decision, the session calls `ask_owner` instead. The entry then waits for the owner with the question, until the owner reads it, asks the session, or sends it to fix again.

## Desktop notifications

The daemon decides which review feedback notifies the owner, and sends each such alert once to the connected apps as a `git.alert` event. With auto-fix off, each new entry that waits for the owner alerts. With auto-fix on, only a question that a session asked with `ask_owner` does. Several new entries of one item make one alert. What waits when notifications are turned on alerts nothing, and an alert that no app hears is not sent again, so no notification shows for feedback that came while the app was closed. The entries still wait.

The main process of the app shows the alert as a desktop notification, without the sound of the system. It skips the alert when the focused main window shows the alert's session and "Not while I look at this session" is on. The main window plays the chosen sound, which ships with the app. A click on the notification opens the entry in the Git tab of its session.

## The reminder at the end of a turn

At the end of a turn, the daemon can ask the agent of a session that sessionhub started to report before it stops. Sessions that started outside sessionhub, such as scripted `claude -p` runs, get no reminder. A `UserPromptSubmit` starts a turn: the daemon notes the HEAD commit of each git repository of the session and each uncommitted file with its modification time. During the turn it notes the files that Edit, MultiEdit, Write and NotebookEdit write, the pull requests that the agent opens, and the sessionhub tools that it calls. At the `Stop`, a file counts as changed in the turn when git lists it as uncommitted and it was not uncommitted at the start, its modification time changed, or an edit tool wrote it. The files of commits made during the turn count too, but not commits that a remote branch holds, so a pull or a rebase adds nothing. Ignored files never count. If an explanation or a test link of the session or one of its child sessions does not cover a counted file, or if the turn opened a pull request without `explain_changes`, or changed a test file (such as `x.test.ts`, `x_test.go` or `test_x.py`) or called `link_tests` without sending coverage through `link_tests` or `report_coverage`, or changed files without `report_status`, or did not call `end_turn`, the hook prints `{"decision": "block", "reason": ...}`. Claude Code then keeps the agent going with that reason as a note. A worktree that the session made holds only its own work, so at each `Stop` the daemon also lists the files of such a worktree that no explanation covers, whatever turn changed them, unless its pull request is merged or closed or its files are on the base branch already. The reminder names each of these files once in the life of the session, and asks for `report_status` too. This catches work that the daemon did not see as it happened, for example after a restart of the daemon. The daemon waits 1.2 s at most for this list and goes on without it. The daemon keeps the `end_turn` choice of a session until its next turn starts, so a call that comes after a reminder still applies at the next `Stop`. A question shows the session as `needs_you` with the attention kind `question`. Claude Code's `idle_prompt` notification does not clear it, and the restart check counts such a session as between turns. When the agent stops again, the payload has `stop_hook_active`, and the daemon lets it stop, so a turn gets one reminder at most. A reminder that takes longer than 1.8 s is dropped. Set `remindToReport` to `false` to turn the reminder off.

## Worktrees that an agent makes

The daemon writes a hooks folder, `git-hooks`, into its state folder. Agent terminals get it as `core.hooksPath` through the environment (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>`), after any entries that the environment already has. Shell tabs do not get it. sessionhub writes nothing into a repository's configuration or hooks.

Each script in the folder runs the repository's own hook of the same name. It finds that hook by asking git for its hooks folder with only the configuration entries that came before sessionhub's. It finds sessionhub's entry by its folder. The folder has no `push-to-checkout`, because git runs that hook in place of its own update of the working tree.

When `git worktree add` checks out a new worktree, the `post-checkout` script also writes the file `sessionhub-session`, with the session id, into the worktree's private git folder (`<git dir>/worktrees/<name>/`). The file is not part of the worktree's files, and git deletes it with the worktree.

### The worktree list

`worktrees.list` gives the linked worktrees of a session and the sessions that it started. The daemon reads `git worktree list` in each repository of their folders. A worktree belongs to a session when its marker names the session, when the session runs in it, or when the session declared a folder in it. A worktree with a marker also becomes a declared folder of its session, so the Changes tab shows it. Other worktrees of the repository are not listed.

Each worktree gets the first state that applies:

1. In use: a process works in it (from `/proc` on Linux, or from `lsof`), or git locked it.
2. Unsaved work: it has uncommitted files, or commits that no remote branch holds and that are not the last commit of its pull request.
3. Pull request open: its pull request is open or a draft.
4. Safe to remove: its pull request is merged or closed.
5. No pull request.

The pull request of a worktree is a pull request of the session whose head branch has the worktree's branch name and whose last commit is in the worktree's history. An open one wins over a merged one. When the session has none, the daemon asks GitHub for the pull requests of the branch, at most once per idle interval of the GitHub configuration, and adds the match to the session as a pull request artifact.

`worktrees.remove` checks the state again and removes only a worktree that is safe to remove. It runs `git worktree remove` without `--force`, then deletes the local branch. When the pull request merged, it deletes the remote branch through the GitHub API, but only when the remote branch still points at the last commit of the pull request. `worktrees.openInEditor` runs the editor command of the configuration with the worktree folder as `{file}` and `{dir}`.

## The changes view

For each folder of a session, the daemon diffs the working tree against a base commit, and adds untracked files. The base is the merge base of HEAD with the branch that the session's pull request merges into, so a stacked pull request shows only its own work. The daemon picks the pull request of the session whose branch is the branch of the folder, an open one before a merged one. Without such a pull request, or with GitHub polling off, the base is the merge base with the default branch. After each poll of a pull request, the daemon fetches its base branch, without prompts, so that a merge shows up without a manual fetch.

The daemon fetches into a mirror (a bare repository that only the daemon writes), one for each GitHub repository of a pull request, under `mirrors/` in the state folder. It never writes into the folder of a session, because the agent controls that folder and its `.git`. From the folder, the daemon reads only the URL of `origin`. The fetch runs only when that URL is one HTTPS or SSH URL on github.com, of the same repository as the pull request. The fetch uses the system and global git configuration of the user. It downloads commits and trees but no file contents, because the diff reads only commits and trees from the mirror. The first fetch of a repository downloads the whole base branch and can take ten minutes. Later fetches download only what is new and can take one minute.

Before each fetch, the daemon removes the temporary files and the lock files that a killed fetch left in the mirror. If a fetch times out, the daemon does not fetch into that mirror for one minute. Each further timeout doubles the wait, up to 30 minutes. A timeout or a network error stops the fetch for that poll. Only a folder that cannot fetch, for example because its `origin` is not on github.com, makes the daemon try another folder of the same repository. After each fetch, git packs the mirror when it holds too many loose files. The daemon fetches at most three base branches at the same time, so one slow repository does not hold up the others. The poll of pull requests does not wait for these fetches, and it starts no second fetch of a base branch whose fetch still runs.

When the mirror has the base branch, the diff uses its tip instead of the `origin/<branch>` of the folder. Git then also reads the objects of the mirror. If the session has a pull request and the mirror does not have its base branch yet, the daemon does not trust the refs of the folder for the tip, and the last group described below stays empty. Git ignores replace refs (refs that make git show one object in place of another) in every folder of a session.

A squash merge of an earlier pull request does not move the merge base, because its commits never reach the base branch. So the daemon also compares each changed file with the tip of the base branch. Files that are the same there, or deleted there too, go into a last group, "Already on <branch>", which starts folded. A file also goes there when a commit of the base branch after the merge base had it as it is here, because a later pull request can change the file again after the squash merge. They drop out of the view when the branch is rebased.

It folds (collapses) a file only when it can check a fact about the file: a lockfile name, `linguist-generated` in `.gitattributes`, a "Code generated ... DO NOT EDIT" header, a pure rename, or a change that only edits relative imports, where each import keeps its imported names and still names the same existing file, at its old place or where a rename that git found in the same diff moved it (in JavaScript, TypeScript, Solidity and Python files). Files that the agent did not explain appear first, under "Not explained".

## The desktop app

`apps/desktop` is an Electron app built with electron-vite.

- The main process keeps one connection to the daemon for all windows, starts the daemon when it does not answer, and reconnects when the daemon restarts.
- The preload script gives the page a small typed API (`src/shared/bridge.ts`): requests, notifications, the clipboard and opening links. The page has no Node.js access.
- The renderer is React with TanStack Query. A `changed` notification marks the queries of its topic stale, so the page never polls.

On Wayland, no window can keep itself above other windows. To keep the floating panel on top, the app runs under XWayland when the `floatingPanelX11` setting is true, which is the default. Electron reads `--ozone-platform=x11` only from the command line that it starts with, so the app starts itself again with that switch (`src/main/x11-setting.ts`). A source run waits for the restarted app, because electron-vite stops when the Electron that it started exits. The [README](../README.md#configuration) lists every setting.

On macOS, the app has an application menu, because Command+C and Command+V work only through its Edit menu. The page reads the platform from the bridge and uses the Command key for its shortcuts (`src/renderer/platform.ts`).

The page builds one map of its shortcuts from the defaults of the platform and the `shortcuts` key of the configuration (`src/renderer/keys/shortcuts-map.ts`). One key listener on the window, in the capture phase, matches each key against the map before the terminal gets it, and runs the action (`src/renderer/App.tsx`). Keys match by `KeyboardEvent.code`, the position of the key on a US keyboard. So shortcuts work on layouts without Latin letters, and on a layout such as AZERTY the owner presses the key that sits where the US key would be. The labels on buttons, tabs and the More menu come from the same map. The actions of the session header are in `SessionHeader`, which gives them to `App` through a ref, so a shortcut and a menu item run the same code.

The page may read the configuration but not write it: `config.set` is not one of the methods that the main process passes on from the page (`src/main/renderer-methods.ts`). The Settings page (`src/renderer/features/settings/`) saves the whole configuration through the bridge method `saveConfig`, on the channel `sessionhub:save-config`. The main process checks it against the configuration schema, and compares the agent commands, the editor command and the external terminal command with the saved ones (`src/main/save-config.ts`). When one of them changed, it shows a native dialog with each old and new command, and calls `config.set` only after the owner approves. A changed command runs a program, so a page that something took control of cannot set one without the owner. The daemon sends a `changed` notification for the `sessions` topic after `config.set` and after it reads the file again, so every window reads the new configuration.

The window has fixed focus zones: the sessions list, the session name, the header buttons, the tab row, the open Overview or Changes tab, the agent terminal and each shell row. A shell row is one zone, also when it holds more than one shell as tabs. Each zone registers its element with `useFocusZone` (`src/renderer/keys/FocusZones.tsx`). The registry remembers the shell row that last held the focus, so Shift Right from the agent terminal goes back to that row. A terminal zone focuses its terminal through the xterm.js API, because xterm.js keeps its own focus state. One pure function, `nextZone` in `src/renderer/keys/focus-map.ts`, maps a zone and a move to the next zone, so a move never depends on where things sit on the screen. In the sessions list, the header buttons and the tab row, a move along the zone steps through its buttons first. The sessions list zone ends with the restart status and the gear button for Settings. The zone of the open Overview or Changes tab is the whole tab. Its columns that scroll take the focus on a click, so the keys that scroll start there, and the tab shortcut focuses the column marked `data-main-scroller`, so the focus never stays in a hidden terminal. Shift Down from the tab row focuses its first focusable control, else that column, and Shift Up from any control in it goes back to the tab row. When a session has no agent terminal, the notice with its Reopen or Take over button is the agent zone. The same key listener in `App` runs the moves and the single keys. Escape waits for the bubble phase, so a menu, a dialog or a comment field that uses Escape keeps it. The zone that holds the focus gets a `data-zone-focused` attribute, which draws its focus ring.

## Speech to text

The owner can speak a prompt. The text goes into the agent terminal as typed input, without Enter. Speech never leaves the computer. A run is one listening, from its start to its final text.

- The page records the microphone at 16 kHz and sends the audio to the speech process on a `MessagePort`. The audio does not go through the main process. The preload script keeps the port and gives the page the `speech` member of the bridge.
- The speech process is an Electron utility process (`out/main/speech.js`, from `src/speech/worker.ts`). It loads `sherpa-onnx-node` and keeps the loaded model between runs. A crash of the speech process does not stop the window. The main process sends the page an `engine` error and forks a fresh process at the next start (`src/main/speech/speech-service.ts`).
- The silero voice activity detector (VAD) cuts the audio into pieces at pauses of half a second, or after 20 seconds of speech. Each closed piece is decoded once. The open piece is decoded again for partial text when no decode runs, at least a second passed, and half a second of new audio arrived (`src/speech/transcriber.ts`). One decode runs at a time, so on a slow computer the partial text comes less often but does not fall behind. At stop, only the last piece is left to decode.
- The models are Moonshine base (the default) and Parakeet TDT 0.6B, both int8 and English. `speech.model` in the configuration picks one. The app downloads a model at its first use into `<userData>/speech-models/<model>/`. Each file has a fixed URL, size and SHA-256 sum in `src/main/speech/models.ts`. A download goes into a hidden partial folder and moves into place only when every file is right, so a failed download leaves no model that looks complete. The download is the only network request of the feature.
- The permission handlers allow `media` only when every requested media type is `audio` and the request comes from the app page (`src/main/speech/permissions.ts`). Every other permission stays refused. On macOS, the main process asks the system for the microphone, and `Info.plist` holds the text that the system shows.

`node scripts/speech-benchmark.ts --model <id> <wav>...` downloads a model and prints the decode time of each 16 kHz mono WAV file.

## Packaged app

electron-builder (`apps/desktop/electron-builder.yml`) packages the app as a `.deb` for Linux and a `.dmg` for macOS. A packaged app needs no Node.js on the system:

- electron-vite builds a second bundle beside the main process, `out/main/cli.js`, with the command line tool and the daemon. Only node-pty stays outside the bundle. It uses Node-API, so the same native binary loads in Node.js and in Electron.
- `sherpa-onnx-node` also stays outside the bundles. It loads its native binary from a package for each system and CPU, such as `sherpa-onnx-linux-x64`. The macOS release builds an arm64 app and an x64 app on one Mac, so `supportedArchitectures` in `pnpm-workspace.yaml` installs the packages of both CPUs.
- The launcher `resources/bin/sessionhub` (`apps/desktop/build/bin/sessionhub`) runs that bundle with the app's own executable and `ELECTRON_RUN_AS_NODE=1`. It sets `SESSIONHUB_CLI` to its own path, so that the hooks and the MCP registration call the launcher.
- The main process starts the daemon through the launcher. An app that starts from the Dock or a desktop menu has a short `PATH`, so it first reads the `PATH` of the login shell, which the daemon needs to find `claude`, `git` and `gh`.

# sessionhub design

Date: 2026-12-13. Status: approved by the owner for implementation on 2026-12-13.

## Intent

The owner runs many AI agent sessions at once, across many repositories and folders. Today each session lives in its own terminal. It is hard to see what each session does, what it changed, and which session waits for an answer. The owner is also afraid to restart the laptop, because a terminal somewhere can hold work that cannot stop.

sessionhub is one keyboard-first desktop app that holds this work context:

- It starts and hosts agent sessions as tabs, with a terminal and extra shell tabs for each session.
- It shows what each session is doing, and which session needs an answer.
- It explains what each session changed, grouped into changes that a person can review, with comments that go straight to the session.
- It survives a closed window, and it makes a restart of the machine safe.

Claude Code is the first agent. The design keeps the agent behind an adapter so that other command line agents (Codex, Gemini) can follow.

## Goals

1. Start a session from the keyboard in a few keys: a launcher that searches configured roots and pinned folders, or takes a typed path. Folders do not need to be git repositories.
2. Host each session in a pseudo-terminal (PTY) that a background daemon owns. If the window closes, the sessions keep running.
3. Open more shell tabs for a session, in the folder the agent works in, and open an external terminal there.
4. Show the state of every session: working, needs you, done, ended. Pick up sessions that were started outside the app.
5. Show a session overview: a summary, phases, an optional diagram, artifacts (pull requests, issues, Claude artifacts, files) with live pull request status, and activity.
6. Show a changes view. It groups the diff of the session into changes that the agent explains. It sorts files by role, folds generated files, and links tests to the code they cover. Comment threads go to the session as chat, and GitHub review threads use the same form. It has a whole-file view with syntax highlighting, and "open in editor".
7. Make a restart safe: show which sessions are in the middle of a turn, and reopen sessions after a restart with the agent's resume command.
8. If the main window closes, show a small always-on-top panel.

## Non-goals

- No hosted service. Everything runs on the owner's machine.
- No batching of review comments. Each comment goes to the session at once.
- No AI reviewer agent in this version. It is an idea to revisit.
- No workspace shortcuts or scripted actions from the owner's shell setup.
- No automatic deletion of worktrees.
- No packaged installer in this version. The app runs from the repository (see `docs/development.md`).

## Anti-goals

- A terminal manager with constraints that make the owner slower than a plain terminal.
- Branch names as the identity of a session. A session is named by its task.
- Copies of data that live elsewhere. Transcripts are read in place, diffs come from git, and pull request data comes from GitHub. The database holds only what sessionhub creates.

## Architecture

| Part     | Package             | Role                                                                                                                               |
| -------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Protocol | `packages/protocol` | Types, schemas and the framed JSON-RPC client shared by every other part                                                           |
| Daemon   | `packages/daemon`   | `sessionhubd`: owns the PTYs, the SQLite database, hook events, git, GitHub polling and coverage parsing. Listens on a Unix socket |
| CLI      | `packages/cli`      | `sessionhub`: the hook entry point, the MCP server that agents call, install and daemon control                                    |
| Desktop  | `apps/desktop`      | Electron and React app. Talks to the daemon over the socket through the main process                                               |

The daemon runs on the system Node.js, so node-pty is built once for Node.js and never for Electron. If the socket does not answer, the app starts the daemon.

### Data

One SQLite file under `$XDG_STATE_HOME/sessionhub` (default `~/.local/state/sessionhub`), written only by the daemon through the built-in `node:sqlite`. It stores sessions, shell tabs, events, status reports, phases, change explanations, test links, comment threads and messages, artifacts, and coverage records. Configuration is a JSON file at `$XDG_CONFIG_HOME/sessionhub/config.json`.

### Sessions

A session starts from a folder and an agent. The daemon opens the owner's interactive shell in the folder and types the agent command into it. Thus the shell profile, direnv and shell functions apply, for example a function that sets `CLAUDE_CONFIG_DIR` per folder. Hosted sessions get the environment variable `SESSIONHUB_SESSION`.

States: `starting`, `working`, `needs_you`, `idle`, `ended`, `archived`. Sessions that start outside the app have the flag `outside`. They have no PTY. After such a session ends, "take over" resumes it inside the app.

### Agent adapter and hooks

The Claude adapter installs hooks into a Claude configuration folder (`~/.claude` or any `CLAUDE_CONFIG_DIR`). Each hook runs `sessionhub hook claude <event>`. This command reads the hook input and adds `SESSIONHUB_SESSION`, `CLAUDE_CONFIG_DIR` and the chain of parent process ids. Then it sends the event to the daemon. If the daemon does not answer, the event goes to a spool file that the daemon reads at start.

Events map to states: `UserPromptSubmit` and `PreToolUse` mean working, a permission `Notification` or `PermissionRequest` means needs you, `Stop` means idle, `SessionEnd` means ended. `PostToolUse` output is scanned for GitHub pull request and issue links and for Claude artifact links, which become artifacts.

When a session shows no `SessionStart` event, the app offers to install the hooks and the MCP server into the configuration folder that session uses.

### MCP server

`sessionhub mcp` is registered at user scope. Its instructions tell the agent the rules in a few lines. Tools:

| Tool                | Use                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------- |
| `report_status`     | Summary, optional phases (title, state, note), optional Mermaid diagram                |
| `explain_changes`   | Groups of hunks with a title, a summary, file roles and notes                          |
| `link_tests`        | Test file for a code file, one line per new test with its line, optional coverage file |
| `report_coverage`   | Path of a coverage report (LCOV, Cobertura XML or Go cover profile)                    |
| `add_artifact`      | Kind, title, path or URL                                                               |
| `reply_to_comment`  | Reply to a comment thread, optionally resolve it                                       |
| `spawn_session`     | Start a child session in another folder with a prompt                                  |
| `declare_workspace` | Declare an extra folder the session works in                                           |

The MCP process finds its session by `SESSIONHUB_SESSION`, or else by matching its parent process id against the process chains that hooks reported.

### Changes

The daemon computes the diff of each workspace against the merge base with the default branch, plus uncommitted changes. Hunks are parsed from `git diff`. sessionhub folds a file only if a fact says that the file is generated or mechanical: a "Code generated ... DO NOT EDIT" header, `linguist-generated` in `.gitattributes`, a lockfile name, or a rename that git detects. A claim by the agent alone does not fold a file. Hunks that no change claims appear under "Not explained". A change with more than 15 core files is flagged as too big.

### Comments

A comment on lines, on a whole file, or on a test file is a thread. Sending it types a message into the session's PTY with a reference such as `[sessionhub comment 12 · internal/restore.go lines 52-53]`. The agent replies with `reply_to_comment`. When it does not, the daemon reads the reply from the transcript and marks it "answered in terminal".

GitHub review threads of linked pull requests appear in the same form. Messages stay in sessionhub until the owner posts one to GitHub. Resolving on GitHub is the owner's action.

### Pull request status

The daemon polls all tracked pull requests with one GraphQL query through the `gh` command line tool: state, draft, review decision, the check rollup of the latest commit, and review threads. It polls every 2 minutes while checks run or the session is live, every 15 minutes otherwise, and stops for merged or closed pull requests. Changes become activity events, and a failing check or a request for changes marks the session as needing the owner.

### Coverage

The daemon parses LCOV, Cobertura XML and Go cover profiles into "lines that ran per file". If the coverage report of a linked test file shows that it runs the linked lines, the link is confirmed. "No test covers" comes from a full coverage report. A report records the commit and file hashes, and turns stale when the code changes.

### Terminal

xterm.js renders each PTY. Required keys, tested in the first terminal pull request:

- Shift+Enter inserts a new line (sends ESC then carriage return).
- Ctrl+V pastes the clipboard as a bracketed paste. When the clipboard holds only an image, Ctrl+V passes through so that the agent reads the image itself.
- Ctrl+C copies when text is selected and clears the selection. Without a selection it sends the interrupt.
- Right-click copies a selection, and pastes when nothing is selected.
- Ctrl+Shift+C and Ctrl+Shift+V copy and paste.

### Floating panel

On Wayland an app cannot keep a window on top or place it. The app runs under XWayland (`--ozone-platform=x11`) by default, so the panel can stay on top and move. A setting turns this off.

### Restart

"Safe to restart?" lists the sessions in the middle of a turn. When the daemon starts after a reboot, every session that was live becomes "reopen". Reopening starts the shell and types the agent's resume command (`claude --resume <id>`). Shell tabs reopen empty in their folder.

### Worktrees

Only worktrees that sessionhub created belong to it. A worktree is safe to remove when it has no uncommitted changes, no unpushed commits, and its branch is merged or its remote branch is gone. A cleanup view offers removal. Nothing is removed automatically.

## Approaches considered

1. Daemon plus Electron app (chosen). The daemon owns the PTYs, so sessions outlive the window, and the app stays a client. Cost: two processes and a socket protocol.
2. Electron app only, with PTYs in the main process. Simpler, but closing the app ends every session, which defeats the restart goal.
3. tmux as the PTY host, with the app as a viewer. Sessions survive, but key handling, scrollback and status depend on tmux, and the app becomes a tmux front end with its constraints.

## Constraints

- Linux with GNOME on Wayland is the first platform. XWayland is required for the floating panel.
- Node.js 26 or later (for `node:sqlite`), pnpm, git, and the `gh` command line tool for GitHub features.
- The repository is public. Test data is synthetic.

## Left to the builder

Library choices inside each package, the database schema, the exact socket protocol, the layout of components, and the polish of each view, within the look of the approved sketch (dark, Geist type, amber for needs you, blue for working, green for done).

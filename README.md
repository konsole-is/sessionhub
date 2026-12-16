# sessionhub

sessionhub is a desktop app for people who run many AI coding agents at once. Each agent session gets a tab with its terminal, an overview of what it did, and a review view of what it changed. Comments that you write on its code go straight back to the session as a chat.

It runs on Linux and macOS. Claude Code is the first supported agent. Codex and Gemini start and resume in the same tabs, but they do not report status yet.

## What you get

- A launcher (Ctrl+Space, or Command+K on macOS) that finds your repositories and starts an agent in one.
- A worktree and branch of its own for each new session in a git repository, so that sessions do not change each other's files or yours. See [Sessions in worktrees](#sessions-in-worktrees).
- Agent terminals that a background daemon owns. When you close the window, the sessions keep running.
- An overview per session: a summary, phases, an optional diagram, and the pull requests, issues and documents that the session made. Pull requests show their checks, review decision and unresolved review threads.
- A changes view that groups the diff as the agent explained it, compares against the branch that the pull request merges into, folds generated files and files that the base branch already has, and shows which tests run the changed lines. GitHub review threads appear in the same view, as a chat with the session.
- A floating panel that stays above other windows and lists the sessions that wait for you. It opens when you minimize the main window.
- A restart check that tells you if a session is in the middle of a turn before you restart the computer, and reopens every session after the restart.

## Requirements

- Linux with a desktop session (X11 or Wayland) on x64, or macOS 12 or later.
- git.
- Claude Code (`claude` on your `PATH`). Another agent, and the editor and terminal commands in the configuration, must be on your `PATH` too.
- Optional: the GitHub CLI (`gh`), logged in, for pull request status and review threads.

The app brings its own Node.js. To build it from source, you also need Node.js 26.13 or later, pnpm 12.16 or later and make. The repository pins both versions in `.tool-versions`.

## Install

Download the package for your system from the [latest release](https://github.com/konsole-is/sessionhub/releases/latest).

On Debian, Ubuntu and other Linux systems that use `.deb` packages, install it with apt. Then start sessionhub from the application menu, or run `sessionhub-app`:

```sh
sudo apt install ./sessionhub-0.1.0-linux-amd64.deb
```

On macOS, take `sessionhub-0.1.0-mac-arm64.dmg` for Apple silicon or `sessionhub-0.1.0-mac-x64.dmg` for Intel. Open it and drag sessionhub to Applications. The app is not signed with an Apple Developer certificate, so macOS refuses to open it. Before the first start, remove the download mark that macOS checks:

```sh
xattr -dr com.apple.quarantine /Applications/sessionhub.app
```

When the app starts, it starts the daemon in the background. When you close the window, the app quits, but the daemon and its sessions keep running. Start the app again to see them.

The app does not need the `sessionhub` command. To use the command line examples below, link the command into a folder on your `PATH`, such as `~/.local/bin`:

```sh
# Linux
ln -s /opt/sessionhub/resources/bin/sessionhub ~/.local/bin/sessionhub
# macOS
ln -s /Applications/sessionhub.app/Contents/Resources/bin/sessionhub ~/.local/bin/sessionhub
```

### Run from source

Clone the repository and start the app:

```sh
git clone https://github.com/konsole-is/sessionhub.git
cd sessionhub
make start
```

`make start` installs the dependencies when they are missing or older than the lockfile, then builds and runs the app. `make dev` runs it with hot reload. The first start downloads the Electron binary.

On Ubuntu 24.04 and later, Electron can use its sandbox only with an AppArmor profile, and `make start` stops with a hint until one exists. Run `make dev-sandbox` once. It asks for sudo and installs `/etc/apparmor.d/sessionhub-dev`, which covers the Electron of every checkout under your home folder, also after a reinstall. The installed package brings its own profile.

A source run has no launcher entry, so the dock shows a generic icon for it. Run `make dev-launcher` once to show the sessionhub icon. It needs no sudo: it writes `~/.local/share/applications/sessionhub-dev.desktop` and a copy of the icon. `make link-cli` puts the `sessionhub` command of the checkout in `~/.local/bin`. If you change from a checkout to a release or back, click Install again: the hooks must run the `sessionhub` command of the app that you use.

## Connect Claude Code

sessionhub learns what a Claude session does from Claude Code hooks and from an MCP server. A skill, `sessionhub`, tells Claude how to write the reports that the app shows. All three are installed per Claude configuration folder, `~/.claude` by default.

1. If you use more than one configuration folder, add each one to `claudeConfigDirs` in the configuration (see [Configuration](#configuration)).
2. Open the app. For each folder whose hooks or MCP server are missing, or run another copy of sessionhub, the sidebar shows a notice with an Install button.
3. Click Install.

You can also run `sessionhub install --config-dir <folder>`. Without `--config-dir`, it installs into `$CLAUDE_CONFIG_DIR`, or into `~/.claude` when that variable is not set. If one folder needs its own `CLAUDE_CONFIG_DIR`, set it in the startup file of your interactive shell (such as `~/.bashrc`) or with direnv. The terminals of sessionhub use the value of the daemon wherever the shell sets none. The install keeps the hooks of other tools in `settings.json`, and you can run it again safely.

To remove sessionhub from a configuration folder, run `sessionhub uninstall --config-dir <folder>`. It picks the folder in the same way as the install. It removes the sessionhub hooks from `settings.json`, the `sessionhub` skill and the MCP server registration. The hooks of other tools stay. It does not need a running daemon.

With the MCP server, Claude can start a child session in another folder (`spawn_session`). Sessions nest at most 3 levels below a session that you started, and one session runs at most 10 child sessions at a time. A Claude that you start in a Shell tab of a session is a session of its own, not that session.

After the install, Claude sessions that you start in another terminal also appear in sessionhub, marked "outside". sessionhub cannot type comments into such a session. To move it into sessionhub, exit Claude in the other terminal. Then open the session in sessionhub and click Take over on its Terminal tab: sessionhub resumes the session in its own terminal.

## Use it

Press Ctrl+Space (Command+K on macOS), type part of a repository name or a path, and press Enter. The launcher finds repositories below the folders in `roots`, and a path that starts with `/`, `~` or `.` lists the folders there. Before you press Enter, Tab cycles through the agents in your configuration, starting with `defaultAgent`. The footer of the launcher names the agent that Enter starts. In a git repository, Enter starts the session in a new worktree, and Shift+Enter starts it in the folder that you picked. See [Sessions in worktrees](#sessions-in-worktrees).

| Linux                        | macOS                              | Action                                                                                                                             |
| ---------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Ctrl+Space                   | Command+K                          | Open the launcher                                                                                                                  |
| Ctrl+1, Ctrl+2, Ctrl+3       | Command+1, 2, 3                    | Show the Terminal, Overview or Changes tab, and put the focus in it                                                                |
| Ctrl+`                       | Ctrl+`                             | Open a shell in the folder of a running session that is not marked "outside"                                                       |
| Alt+Up, Alt+Down             | Option+Up, Option+Down             | Go to the previous or next session, when not in a text field                                                                       |
| Ctrl+Tab, Ctrl+Shift+Tab     | Control+Tab, Control+Shift+Tab     | Hold Ctrl and press Tab to mark the next active session in the sidebar. Release Ctrl to open it. Escape cancels.                   |
| Ctrl+Shift+E                 | Command+Shift+E                    | Open the session folder in the editor                                                                                              |
| Ctrl+Shift+X                 | Command+Shift+X                    | Open the session folder in an external terminal                                                                                    |
| Alt+R                        | Control+Option+R                   | Rename the session, when not in a text field                                                                                       |
| Alt+A                        | Control+Option+A                   | Archive the session, when not in a text field. It always asks first, as the Archive item of the More menu and the single key A do. |
| Ctrl+Shift+W                 | Command+Shift+W                    | Close the shell that has the focus. The focus goes to another tab of its row.                                                      |
| Ctrl+Page Down, Ctrl+Page Up | Command+Page Down, Command+Page Up | Open the next or previous shell tab in the row that has the focus. The agent terminal keeps these keys.                            |
| Ctrl+,                       | Command+,                          | Open Settings. See [Settings](#settings).                                                                                          |
| Alt+V (hold)                 | Control+Option+V (hold)            | Speak a prompt into the agent terminal. See [Speech to text](#speech-to-text).                                                     |

These shortcuts do nothing while a dialog is open. They work also when the focus is in a terminal, so the program in the terminal does not get these keys. For example, Alt+R no longer resets the line in bash. To change or turn off a shortcut, see `shortcuts` in [Configuration](#configuration).

### Sessions in worktrees

A new session in a git repository gets its own worktree, so that its changes do not mix with yours or with those of other sessions. A worktree is a second folder of the same repository, with its own branch. The session works there and not in your main checkout, the folder that you cloned.

When you start a session in a main checkout, sessionhub does this before the agent starts:

1. It fetches the default branch from `origin`, for at most 10 seconds. Without a network, the start waits those 10 seconds at most and then goes on.
2. It creates the folder `<repo>-<id>` next to the main checkout, on a new branch `session/<id>`. `<id>` is the first 8 characters of the session id, for example `sessionhub-3f9a2c1d` on `session/3f9a2c1d`. The branch starts from `origin/<default branch>`. If the fetch fails or the repository has no `origin`, it starts from the local default branch. If there is no local default branch either, it starts from the commit that the main checkout has checked out. The branch has no upstream.
3. It copies the files of the main checkout that git ignores and that match `.env` or `.env.*`, in any folder, such as `.env.local` or `apps/web/.env.local`, because a pattern without a `/` matches in every folder, as in `.gitignore`. It never overwrites a file. It does not copy a file that git would not ignore in the worktree, for example when the `.gitignore` rule that ignores it is not committed yet: a `git add .` in the worktree could then commit the file.
4. If you trust the main checkout in Claude Code, Codex or Gemini, it marks the worktree as trusted there too, so the agent does not ask again.

The session then starts in the same subfolder of the worktree as the folder that you picked. Its activity log names the folder, the branch, the base and the copied files. The Worktrees tab of the session lists the worktree.

The agent renames the branch to a name that fits its task before it pushes. An agent terminal cannot push a branch that still starts with `session/`: the push fails with the message "the branch session/<id> still has its placeholder name". Rename the branch with `git branch -m <name>` and push again. A shell tab has no such check.

A session does not get a worktree in these cases:

- You press Shift+Enter in the launcher. The session starts in the folder that you picked.
- The folder is in a worktree already. If another running session works in that worktree, the launcher says so first and offers "Start anyway", which starts the session in that worktree too.
- The folder is not in a git repository, or the setting is off for the repository (see below).

If sessionhub cannot create the worktree, the session does not start, and the launcher shows "could not create a worktree for the session:" followed by the error of git. Fix the cause and start again, for example make a first commit in a repository that has none. Or click "Start in the main checkout" to start the session without a worktree.

A session can still change the main checkout, for example through an absolute path. When it does, sessionhub tells the agent to move the work to its worktree and restore the main checkout, and the session shows "Changed files in the main checkout of <repo>". The check compares the commit and the uncommitted files of the main checkout with the last check, so a change that you make there yourself can also cause the warning. Look at the files that the warning names. If you changed them, there is nothing to do. If the agent changed them, check that it moved the work and restored the main checkout.

When you archive a session, sessionhub removes the worktree that it created for the session and deletes its branch, if nothing was done in it: no commit, no uncommitted file, the branch not renamed or pushed, and no other session, program or editor in the folder. Otherwise the worktree stays, and you can remove it from the Worktrees tab.

To change this behavior, open the Repositories section of [Settings](#settings). It has a switch for all repositories, the folder of a new worktree, the files to copy, and a list of your repositories where you can turn the worktree on or off for one repository and add files to copy for it. The settings are under `worktrees` in [Configuration](#configuration).

### Shell rows

The shells show in one strip to the right of the agent terminal. In the strip, each shell opens in a row below the last one, up to the number of rows in `terminal.shellRows` (2 by default). When no shell is open, the agent terminal uses the full width. When every row holds a shell, the next shell opens as a tab in a row. The rows take these shells in turn: with 2 rows, the third shell becomes the second tab of the top row, and the fourth shell becomes the second tab of the second row. A new shell becomes the open tab of its row, so its row shows it. A row with more than one shell shows a tab for each shell. Click a tab, or press Ctrl+Page Down or Ctrl+Page Up in a shell of the row, to open the next or previous tab. In the agent terminal, these keys go to the program in the terminal. A hidden tab keeps its shell running and its screen.

When you close a shell, its tab goes away and the next tab of its row opens, or the previous tab when it was the last one. When a row has no shell left, the row goes away, and the other shells stay where they are. If you lower `terminal.shellRows` while shells are open, the shells of the removed rows become tabs of the remaining rows, in turn.

A vertical handle sits between the agent terminal and the strip. Drag it to change the width of the agent terminal and the strip. A horizontal handle sits between two shell rows. Drag it to change the height of the rows above and below it. You can also put the focus on a handle with Tab and press Left or Right for the vertical handle, or Up or Down for a horizontal handle. Hold Shift for a larger step. A double click on the vertical handle gives the agent terminal and the strip the same width. A double click on a horizontal handle gives every shell row the same height. The agent terminal and the strip stay at least 160 pixels wide, and each row stays at least 100 pixels high. The app keeps the width, and the heights for each number of rows, for the next start.

The session header shows the Shell button and a More button. The More menu holds Open in editor, External terminal, Rename, Stop or Reopen, Archive and Settings, with the single key and the shortcut of each. In the open menu, Up and Down move, Enter or the single key of an item runs the item, and Escape closes the menu.

### Speech to text

You can speak a prompt instead of typing it. The speech becomes text on this computer. No audio and no text leave it.

1. Hold Alt+V (Control+Option+V on macOS) and speak. You can also click the microphone button at the top right of the agent terminal, speak, and click it again.
2. While you speak, a box at the bottom of the agent terminal shows "Listening", the level of the microphone, and the words so far.
3. Let go of the keys. The box shows "Transcribing" until the text is ready.
4. The text goes into the input of the agent, followed by one space. It is not sent. Read it, correct it if necessary, and press Enter.

The text goes to the session that showed when you started to speak, also if you move to another session before it is ready. If the agent of that session no longer runs, the text is not sent, and the box says so. Newlines and other control characters are removed from the text, so it cannot send a prompt by itself.

The first time you speak, the app downloads the speech model, about 290 MB for the default model. The box shows the progress, and listening starts when the download is complete. If you let go of the keys during the download, the download goes on, and nothing is recorded.

The Speech section of Settings selects the model and lists the downloaded models, each with its size and a Delete button. A deleted model downloads again the next time you speak. To hold another key, select it for Push to talk in the Shortcuts section.

### Settings

The Settings page changes the configuration and the shortcuts. To open it, do one of these:

- Click the gear button at the bottom of the sidebar.
- Press Ctrl+, (Command+, on macOS).
- Click Settings, the last item of the More menu of a session.
- When no session is open, click Open Settings on the empty screen.

The page replaces the session view. Click a section on the left, or press Up and Down there, to show it: General, Agents, Terminal, Speech, Windows, GitHub, Repositories or Shortcuts. Press Escape or click Back to go back to the session view. In a text field that holds an edit that is not saved yet, the first Escape takes the edit back.

A change saves when you make it. A text or number field saves when you press Enter or leave the field. Most changes apply at once, also in other windows of the app. Open terminals start again with a new font size or scroll-back length. The XWayland switch applies when the app starts again. If the configuration refuses a value, such as a font size of 40 (the font size goes from 8 to 32), the page shows the reason next to the field and saves nothing.

The agent commands, the editor command and the external terminal command are programs that sessionhub runs. When you change one of them, the app shows a system dialog that names each old and new command. The change saves only when you click Save. Cancel saves nothing. The page itself cannot change the configuration without this check.

In the Shortcuts section, click Change next to an action and press the new keys. Escape cancels. The page refuses a key that another action already has, and names that action. It also refuses a key that the rules in [Shortcuts](#shortcuts) do not allow, and says why. Turn off removes the shortcut, Reset gives the action its default key again, and Reset all does that for every action. A new key works at once.

You can still edit `config.json` by hand. The page shows the change within a few seconds.

### Move with the keyboard

Shift and an arrow key move the focus between the parts of the window: the sessions list, the session name, the header buttons, the tab row, the agent terminal and each shell row. A thin line marks the part that has the focus.

| From                                                             | Key                  | To                                                                                                                                                            |
| ---------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent terminal                                                   | Shift+Left           | Sessions list                                                                                                                                                 |
| Agent terminal                                                   | Shift+Right          | The shell row that last had the focus, else the top shell row                                                                                                 |
| Shell row                                                        | Shift+Left           | Agent terminal                                                                                                                                                |
| Shell row                                                        | Shift+Down           | The row below                                                                                                                                                 |
| Shell row                                                        | Shift+Up             | The row above, or the open tab in the tab row from the top row                                                                                                |
| Agent terminal                                                   | Shift+Up             | The open tab in the tab row                                                                                                                                   |
| Tab row                                                          | Shift+Right or Right | Next tab                                                                                                                                                      |
| Tab row                                                          | Shift+Left or Left   | Previous tab                                                                                                                                                  |
| Tab row                                                          | Shift+Up             | Session name                                                                                                                                                  |
| Tab row                                                          | Shift+Down           | The agent terminal, or the first focusable control of the Overview or Changes tab when it is open. A tab without a control gets the focus on its main column. |
| Any control in the Overview or Changes tab, outside a text field | Shift+Up             | Tab row                                                                                                                                                       |
| Session name                                                     | Shift+Right          | First header button                                                                                                                                           |
| Session name                                                     | Shift+Down           | Tab row                                                                                                                                                       |
| Header buttons                                                   | Shift+Right or Right | Next button. The last one is More.                                                                                                                            |
| Header buttons                                                   | Shift+Left or Left   | Previous button, then the session name                                                                                                                        |
| Header buttons                                                   | Shift+Down           | Tab row                                                                                                                                                       |
| Sessions list                                                    | Shift+Down or Down   | Next session, or the Ended button after the last active session                                                                                               |
| Sessions list                                                    | Shift+Up or Up       | Previous session                                                                                                                                              |
| Sessions list                                                    | Shift+Right          | Agent terminal                                                                                                                                                |
| Anywhere outside a terminal and outside a text field             | Escape               | Agent terminal                                                                                                                                                |

A key that the table does not list does nothing. For example, Shift+Right in the agent terminal does nothing when no shell is open, and Shift+Down in the bottom shell row does nothing. The focus does not wrap around at the end of a list. Enter acts on the item that has the focus: it opens a session or a tab, starts a rename from the session name, presses a button, or opens the More menu. A move to a tab puts the focus on it, and Enter opens it. A click in a column of the Overview or Changes tab puts the focus on that column, so Page Down, Space and the arrows scroll it. Ctrl+2 and Ctrl+3 (Command+2 and Command+3 on macOS) put the focus on the main column of the tab. When the focus leaves the tab row or the sessions list, Tab comes back to the open tab or the open session.

The sessions list holds the active sessions, then the Ended button, which shows or hides the ended sessions, then the ended sessions while they show. When no control has the focus, Shift and an arrow key start from the open tab: from the agent terminal on the Terminal tab, and from the Overview or Changes tab when it is open. A move to a shell row puts the focus on the shell of its open tab. When a shell with the focus closes, the focus goes to the tab of its row that opens. When its row goes away, the focus goes to the row above, or to the agent terminal when no shell is left. When a session has no agent terminal, because it ended or runs outside sessionhub, a move to the agent terminal, Escape and T go to the Reopen or Take over button instead.

Shift and the arrow keys work also in a terminal, so the program in the terminal does not get them. Outside a terminal, while text is selected where the focus is, they extend the selection as usual. Escape always reaches the program in a terminal, because Claude Code and editors such as vim need it. In a text field, such as the rename field, every arrow and letter types or selects text as usual.

These single keys act when the session view shows, the focus is outside a terminal and outside a text field, and no dialog is open. They do nothing on the Settings page. On a row of another session in the sessions list, only T acts, so that a key does not act on the open session by mistake.

| Key | Action                                          |
| --- | ----------------------------------------------- |
| T   | Go back to the agent terminal                   |
| R   | Rename the session                              |
| A   | Archive the session. It always asks first.      |
| E   | Open the session folder in the editor           |
| X   | Open the session folder in an external terminal |

To change or turn off a move or a single key, see `shortcuts` in [Configuration](#configuration).

In a terminal on Linux:

| Key                        | Action                                                                        |
| -------------------------- | ----------------------------------------------------------------------------- |
| Shift+Enter                | New line in the agent prompt, without sending                                 |
| Ctrl+C                     | Copy the selection. With no selection, interrupt.                             |
| Ctrl+V                     | Paste. With only an image on the clipboard, the agent reads the image itself. |
| Ctrl+Shift+C, Ctrl+Shift+V | Copy and paste                                                                |
| Right-click                | Copy the selection. With no selection, paste.                                 |

In a terminal on macOS:

| Key         | Action                                                                        |
| ----------- | ----------------------------------------------------------------------------- |
| Shift+Enter | New line in the agent prompt, without sending                                 |
| Command+C   | Copy the selection                                                            |
| Command+V   | Paste. With only an image on the clipboard, the agent reads the image itself. |
| Ctrl+C      | Interrupt                                                                     |
| Ctrl+V      | Sent to the agent, which reads an image from the clipboard itself             |
| Right-click | Copy the selection. With no selection, paste.                                 |

To comment on code, open the Changes tab and click a line number. Shift+click extends the selection. Type your comment and press Enter: sessionhub types it into the session with a reference to the lines. The agent does the work you asked for, such as a change to those lines, and answers in the same thread. "Comment on file" comments on the whole file.

## Configuration

The configuration file is `~/.config/sessionhub/config.json`. You can change every key on the [Settings](#settings) page or in the file. Every key is optional. The daemon reads the file again within a few seconds of a change, so you do not need to restart anything. The one exception is `floatingPanelX11`, which applies when the app starts. The app reads `panelOnMinimize` itself, at each minimize. This example changes the most common keys:

```json
{
  "roots": ["~/Documents", "~/src"],
  "pinned": ["~/notes"],
  "editor": "zed {file}:{line}",
  "externalTerminal": "gnome-terminal --working-directory={dir}",
  "claudeConfigDirs": ["~/.claude", "~/.claude-work"]
}
```

| Key                                 | Default                                           | Meaning                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roots`                             | `["~/Documents"]`                                 | Folders that the launcher searches for git repositories                                                                                                                                                                                                                                                                                                     |
| `scanDepth`                         | `3`                                               | How many folder levels below a root the launcher searches                                                                                                                                                                                                                                                                                                   |
| `pinned`                            | `[]`                                              | Folders that the launcher always lists, git repositories or not                                                                                                                                                                                                                                                                                             |
| `agents`                            | `claude`, `codex`, `gemini`                       | Per agent: `command` starts it, `resume` resumes a session (`{id}` is the session id, which sessionhub quotes for the shell), and the optional `prompt` gives the arguments of a start prompt (`{prompt}` is the prompt; the default for `claude` is `-- {prompt}`)                                                                                         |
| `defaultAgent`                      | `"claude"`                                        | The agent that Enter starts in the launcher                                                                                                                                                                                                                                                                                                                 |
| `editor`                            | `"code -g {file}:{line}"`                         | The command for "Open in editor". `{file}` is the full path, `{line}` the line number. For the session folder, `{file}` and `{dir}` are the folder and `{line}` is `1`.                                                                                                                                                                                     |
| `externalTerminal`                  | `"x-terminal-emulator --working-directory={dir}"` | The command for "External terminal". `{dir}` is the session folder. The default on macOS is `"open -a Terminal {dir}"`.                                                                                                                                                                                                                                     |
| `claudeConfigDirs`                  | `["~/.claude"]`                                   | Claude configuration folders that the install notice checks. Folders that running sessions report are checked too.                                                                                                                                                                                                                                          |
| `github.enabled`                    | `true`                                            | Read pull request status with `gh`                                                                                                                                                                                                                                                                                                                          |
| `github.liveIntervalMinutes`        | `2`                                               | How often a pull request of a running session is read                                                                                                                                                                                                                                                                                                       |
| `github.idleIntervalMinutes`        | `15`                                              | How often other open pull requests are read                                                                                                                                                                                                                                                                                                                 |
| `terminal.fontSize`                 | `13`                                              | Terminal font size                                                                                                                                                                                                                                                                                                                                          |
| `terminal.rightClick`               | `"paste"`                                         | Right-click with a selection always copies. Without a selection, `"paste"` pastes and `"menu"` does nothing.                                                                                                                                                                                                                                                |
| `terminal.scrollback`               | `10000`                                           | Lines that each terminal keeps                                                                                                                                                                                                                                                                                                                              |
| `terminal.shellRows`                | `2`                                               | The most shell rows, stacked to the right of the agent terminal, from 1 to 4. More shells open as tabs in these rows. A file that still has the old `terminal.shellColumns` and no `terminal.shellRows` uses that value. See [Shell rows](#shell-rows).                                                                                                     |
| `floatingPanelX11`                  | `true`                                            | Linux only. On Wayland, run the app under XWayland so that the floating panel can stay on top                                                                                                                                                                                                                                                               |
| `panelOnMinimize`                   | `true`                                            | Minimizing the main window shows the floating panel, and restoring it hides the panel. Minimizing the panel leaves the app minimized in the taskbar                                                                                                                                                                                                         |
| `speech.model`                      | `"moonshine-base"`                                | The speech to text model: `"moonshine-base"` (small and fast, about 290 MB) or `"parakeet-tdt-0.6b"` (more accurate, more CPU, about 660 MB). The app downloads it at its first use, into the `speech-models` folder of its user data folder.                                                                                                               |
| `shortcuts`                         | `{}`                                              | Changes the keys of the app shortcuts. See [Shortcuts](#shortcuts).                                                                                                                                                                                                                                                                                         |
| `worktrees.startSessionsInWorktree` | `true`                                            | A new session in the main checkout of a git repository starts in a new worktree on a `session/<id>` branch. See [Sessions in worktrees](#sessions-in-worktrees).                                                                                                                                                                                            |
| `worktrees.path`                    | `"{repoParent}/{repo}-{id}"`                      | The folder of a new worktree. `{repo}` is the folder name of the main checkout, `{repoParent}` the folder that holds it, and `{id}` the first 8 characters of the session id. `~` is your home folder.                                                                                                                                                      |
| `worktrees.copyFiles`               | `[".env", ".env.*"]`                              | Patterns of the ignored files of the main checkout that sessionhub copies into a new worktree. They are relative to the repository root and use the syntax of `.gitignore`, such as `apps/*/.env.local`.                                                                                                                                                    |
| `worktrees.repositories`            | `{}`                                              | Settings of one repository, by the path of its main checkout: `startSessionsInWorktree` overrides the global value, and `copyFiles` adds to the global list. The key is the full path, with symlinks resolved and no `~`. The Repositories section of Settings writes it for you. For example `{ "/home/me/notes": { "startSessionsInWorktree": false } }`. |
| `remindToReport`                    | `true`                                            | At the end of a turn that changed files without an explanation or a status report, or changed or linked tests without coverage, ask the Claude Code agent of a session that sessionhub started once to call `explain_changes`, `report_status` or send coverage before it stops                                                                             |

### Shortcuts

The `shortcuts` key maps an action to a key. An action that is not in the map keeps its default. `null` turns the shortcut off:

```json
{
  "shortcuts": {
    "rename": "Alt+N",
    "archive": null
  }
}
```

A key is zero or more modifiers and one key, joined by `+`. The modifiers are `Mod`, `Ctrl`, `Alt` and `Shift`. `Mod` is Ctrl on Linux and Command on macOS. `Ctrl` is the Control key on both. The key is a letter, a digit, one of `` , . / ; ' [ ] \ - = ` ``, or one of `Space`, `Enter`, `Escape`, `Tab`, `Backspace`, `Delete`, `Insert`, `Home`, `End`, `PageUp`, `PageDown`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight` and `F1` to `F12`. Case does not matter. The app matches the position of the key, as on a US keyboard. So a shortcut also works on a layout without Latin letters, such as Cyrillic or Greek. On a layout such as AZERTY, you press the key that sits where the US key would be: `Alt+A` is the key that types Q on AZERTY. On macOS, Option and a letter types a character, so the defaults use Control+Option there. An action needs `Mod`, `Ctrl` or `Alt` in its key, because the shortcut also works in a terminal, and Shift alone does not count. A move is the exception: it needs at least one modifier, and Shift alone is enough. A single key can be any key except `Enter`, `Tab` and an arrow without a modifier, which act on the focused item. No action can use `Escape`, which the terminal needs. The app ignores an unknown action, a value that is not a string or `null`, and a key that breaks these rules, and uses the default for that action. Give each action its own key. When two actions have the same key, only one of them runs. The Settings page refuses a key that another action has.

| Action           | Default                         |
| ---------------- | ------------------------------- |
| `launcher`       | `Ctrl+Space` (`Mod+K` on macOS) |
| `tab1`           | `Mod+1`                         |
| `tab2`           | `Mod+2`                         |
| `tab3`           | `Mod+3`                         |
| `shell`          | `` Ctrl+` ``                    |
| `closeShell`     | `Mod+Shift+W`                   |
| `prevSession`    | `Alt+ArrowUp`                   |
| `nextSession`    | `Alt+ArrowDown`                 |
| `editor`         | `Mod+Shift+E`                   |
| `external`       | `Mod+Shift+X`                   |
| `rename`         | `Alt+R` (`Ctrl+Alt+R` on macOS) |
| `archive`        | `Alt+A` (`Ctrl+Alt+A` on macOS) |
| `settings`       | `Mod+,`                         |
| `moveLeft`       | `Shift+ArrowLeft`               |
| `moveRight`      | `Shift+ArrowRight`              |
| `moveUp`         | `Shift+ArrowUp`                 |
| `moveDown`       | `Shift+ArrowDown`               |
| `nextShellTab`   | `Mod+PageDown`                  |
| `prevShellTab`   | `Mod+PageUp`                    |
| `pushToTalk`     | `Alt+V` (`Ctrl+Alt+V` on macOS) |
| `letterTerminal` | `T`                             |
| `letterRename`   | `R`                             |
| `letterArchive`  | `A`                             |
| `letterEditor`   | `E`                             |
| `letterExternal` | `X`                             |

A text field keeps every key with Alt or Ctrl+Alt and no Command, so that Option types characters on macOS. Rename and archive, and Alt+Up and Alt+Down, do nothing while you type in a text field.

## Command line

```text
sessionhub open [folder] [--agent <name>] [--prompt <text>] [--title <text>]
sessionhub status
sessionhub install [--config-dir <folder>]
sessionhub uninstall [--config-dir <folder>]
sessionhub daemon start|stop|status|run
```

`--agent` takes a name from `agents`: `claude`, `codex` or `gemini` by default. `sessionhub daemon stop` stops the daemon and every session that it hosts. While the desktop app is open, it starts the daemon again within about 10 seconds; quit the app first to keep the daemon stopped. After you upgrade sessionhub, run `sessionhub daemon stop` once, so that the new version starts its own daemon.

## Where sessionhub keeps its data

| Path                                            | Content                                                                                                                                |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.config/sessionhub/config.json`              | Configuration                                                                                                                          |
| `~/.local/state/sessionhub/sessionhub.db`       | Sessions, comments and reports (SQLite)                                                                                                |
| `~/.local/state/sessionhub/spool.jsonl`         | Hook events that arrived while the daemon did not run. The daemon reads them when it starts.                                           |
| `~/.local/state/sessionhub/spool.jsonl.dropped` | One line for each hook event that the hook dropped because the spool was full. The daemon logs the count when it starts.               |
| `~/.local/state/sessionhub/spool.jsonl.bad`     | The spool of a daemon that stopped while it read the spool, handled events included. The daemon does not read it again.                |
| `~/.local/state/sessionhub/daemon.log`          | Daemon log                                                                                                                             |
| `$XDG_RUNTIME_DIR/sessionhub/daemon.sock`       | The socket of the daemon. Only your user can open it. Without `XDG_RUNTIME_DIR`, as on macOS, it is `~/.cache/sessionhub/daemon.sock`. |

## More

- [Architecture](docs/architecture.md): how the daemon, the app, the hooks and the MCP server work together.
- [Development](docs/development.md): the repository layout, the checks, releases, and how to add an agent.

## License

No license file exists yet, so all rights are reserved by the authors.

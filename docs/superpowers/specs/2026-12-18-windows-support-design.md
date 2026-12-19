# Windows support

## Intent

The owner wants sessionhub to run on Windows. Today it runs on Linux and macOS only, and the daemon depends on Unix process groups, signals, sockets and paths in many places.

The owner has no Windows computer. GitHub Actions is the only place where this project can run Windows code, so each part of the port must have a test that runs there.

## Goals

- sessionhub runs natively on Windows 10 and Windows 11, on x64.
- Claude Code sessions have the same features as on Linux and macOS: terminals, hooks, MCP tools, comments, worktrees, Changes and Review.
- CI runs the checks, the tests and a packaged app on Windows for each pull request that can break them.
- A release contains a Windows installer.

## Non-goals

- PowerShell or `cmd.exe` as the shell of a terminal. The first version requires Git for Windows and uses its Git Bash.
- Agents that run inside WSL (Linux inside Windows) with the app outside it. The app and the daemon would then run on two systems.
- An arm64 build. The native libraries publish arm64 binaries, so it can follow later.
- A code signing certificate. It costs money each year, and the owner can add it later without a change to this design.

## Anti-goals

- sessionhub must never type a comment into a shell that waits for a command. Windows must not weaken this rule.
- Behavior on Linux and macOS must not change.
- sessionhub must not change the files of the owner's shell, such as `~/.bashrc`.

## What the tests on Windows showed

Three throwaway runs on a `windows-latest` machine gave these results. The code is on the branch `spike/windows-terminal`, which does not merge. No real agent ran. A small Node.js program stood in for it.

| Question                                                                   | Result                                                                                                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Do the dependencies install, and do the type check and the app build pass? | Yes, without changes.                                                                                                        |
| How many of the existing tests pass?                                       | 2781 of 3285. 497 fail, and 290 of those fail because the daemon cannot listen on a socket file.                             |
| Does electron-builder make an installer?                                   | Yes. The packaged command line tool runs in 65 ms directly and about 100 ms through Git Bash. The app window was not opened. |
| Does a prompt with quotes, line breaks, `$` and emoji arrive unchanged?    | Yes, through the same `"$SESSIONHUB_PROMPT"` variable as on Linux.                                                           |
| Does a prompt such as `/review` arrive unchanged?                          | No. Git Bash changes it to `C:/Program Files/Git/review`.                                                                    |
| Can the process list tell an agent from a background job?                  | No. Both look the same, and the foreground process group reads as `-1`.                                                      |
| Can the shell itself record whether it runs a command?                     | Yes. The record was right at idle, with an agent, after the agent, and with only a background job.                           |
| Does closing a terminal stop the programs in it?                           | Yes, all of them. A signal name, which sessionhub passes today, makes node-pty throw.                                        |
| Can another user of the computer open a named pipe of Node.js?             | Yes, for reading. The pipe gives read access to everyone.                                                                    |
| How long does the process list take to read?                               | 400 ms or more through PowerShell, and 4 ms through the Windows API.                                                         |

## Approaches

The owner chose the first approach.

1. Native Windows with Git Bash. The start commands, the quoting and the git hooks stay POSIX shell, so one set of rules serves all systems. The cost is that Git for Windows is required. sessionhub already requires git.
2. Native Windows with PowerShell. It needs no Git Bash, but it needs a second version of the quoting, the start commands and the configuration templates of the agents. It can follow later.
3. The app on Windows with the daemon in WSL. Little of the daemon changes, but it serves only owners who work in WSL, and it needs a connection between two systems.

## Design

### The shell

On Windows, a terminal runs `bin\bash.exe` of Git for Windows. sessionhub finds it from the folder that `git --exec-path` prints. It does not use the `SHELL` variable, because Git Bash sets it to a path that Windows cannot open. If sessionhub finds no Git Bash, a session start fails with a message that names Git for Windows and its download page.

### Whether an agent runs

On Windows, sessionhub starts Git Bash with a startup file of its own (`--rcfile`). This file first loads what a Git Bash window of the owner loads: `/etc/profile`, and the first login file of the owner or else `~/.bashrc`. It then makes the shell write its state to a file in the runtime folder of sessionhub: `busy` before each command, through `PS0`, and `idle` before each prompt, through `PROMPT_COMMAND`. It keeps the values that the owner gave these two variables.

`TerminalHost.runsJob` reads this file on Windows. `busy` means that a job runs, and `idle` means that none runs. If the file is missing or has other content, the answer is unknown. With an unknown answer, sessionhub does not type, as it does today when it cannot read the process groups. A reopen then treats the agent as running, so that it never ends a live agent.

A shell that the owner starts inside the terminal counts as a job. This is the same as on Linux.

### The prompt

Git Bash changes arguments that look like Unix paths before it starts a Windows program. For a prompt, sessionhub adds the first word of the prompt to `MSYS2_ARG_CONV_EXCL` in the environment of the agent terminal. Git Bash then leaves each argument that starts with that word alone. The word ends at white space or `;`, because `;` separates the entries of the variable. Entries of the owner stay.

sessionhub does not set `MSYS_NO_PATHCONV`. The agent would inherit it, and commands that the agent runs with a path such as `/tmp/x` would then fail. The same inheritance applies to `MSYS2_ARG_CONV_EXCL`, but there it changes only arguments that start with the first word of the prompt.

### The connection to the daemon

On Windows, `resolvePaths` gives the path of a named pipe (the Windows form of a local socket) in place of `daemon.sock`. Two rules keep other users of the computer out:

- The daemon proves who it is. sessionhub creates a random key once and keeps it in a file in the state folder, inside the profile of the owner. All users can list the pipe names, so another user can listen on the name while no daemon runs. A client thus sends a random challenge first, and sends a request only after the server answers with the HMAC of the challenge under the key. The pipe name is a hash of the key, so each state folder has a pipe of its own and the name does not give the key away.
- The daemon sends nothing to a connection before that connection sends a valid request. Windows lets other users only read from the pipe, so they cannot send one. This rule applies on all systems.

File modes such as `0600` have no effect on Windows. The state, runtime and configuration folders stay in the profile of the owner, which Windows closes to other users who are not administrators. Their places stay `.local\state`, `.cache` and `.config` below the home folder, so the documentation has one set of paths.

### Processes

One module holds the functions that differ by system, so that the rest of the daemon does not ask for the platform.

- Process list: on Windows, sessionhub reads it through the Windows API with koffi, a library that calls system functions from Node.js. The spike ran it inside the packaged app. The hook command, the restart check and the Claude adapter use this list. PowerShell is too slow, because a hook runs at each step of an agent.
- End of a terminal: `kill()` without a signal name.
- End of git and the programs that it started: `taskkill /T /F`. Today the process group is killed, and on Windows that call fails without a message.
- Programs without a window: each start of a background program sets `windowsHide`, so that no console window opens.
- Names: a process name loses `.exe` before a comparison, so `bash.exe` is a known shell and `claude.exe` is Claude Code.
- Commands that are `.cmd` files, such as tools that npm installs: Node.js refuses to start them directly. sessionhub starts them through `cmd.exe`, with the arguments escaped for it.

The restart check looks for commands that an agent started in the background. Windows has no process groups to find them, so a shell below the agent counts as such a command. This can report a helper of the agent, and the owner then sees a warning that was not needed. That error is safe.

### Folders in use

Before sessionhub removes a worktree, it looks for programs that run inside it. Windows has no call that gives the current folder of another program, so sessionhub reads it from the memory of each process of the owner. A test rename of the folder would also move it away from a running agent for a moment.

### Paths

A path that the daemon stores or compares is the real path from `realpathSync.native`, with `\` and an upper case drive letter. Output of git has `/`, so sessionhub converts an absolute path from git before it uses it. A path relative to a repository keeps `/` on all systems, as git writes it.

One helper answers whether a folder is inside another one. It replaces the comparisons with `+ '/'` across the daemon. It ignores upper and lower case on Windows. The tests of the limits of a session folder must also run on Windows, with drive letters, `\\server\share` paths and links.

The page of the app shows paths with both separators. Functions there that take the last part of a path accept both.

### Git hooks

The hook script stays as it is. Git for Windows runs it with its own shell. Two of its tests fail on Windows, and the port must find out why. One cause can be the file mode, which Windows does not keep.

### Hooks and MCP of Claude Code

The hook command stays a shell command, because Claude Code runs it with Git Bash. The command names `sessionhub.exe` with the path of the command line tool and sets `ELECTRON_RUN_AS_NODE`. The launcher `resources/bin/sessionhub` also finds `sessionhub.exe`, for the owner in Git Bash. Claude Code starts an MCP server without a shell, so on Windows its registration names `sessionhub.exe` with the path of the command line tool as argument and `ELECTRON_RUN_AS_NODE` in its environment. The type `CliCommand` gets an optional environment for this.

A file `sessionhub.cmd` beside the launcher lets the owner run `sessionhub` from PowerShell.

### The app

- The app skips the login shell that reads `PATH` on Linux and macOS. A Windows app gets the full `PATH` from the system.
- The voice input uses the Windows package of its library, which electron-builder already selects.
- The app draws its title bar on Windows already.

### The installer

electron-builder makes an NSIS installer for the current user, without administrator rights. The daemon runs from the installed files, and Windows cannot replace files that a program uses. If the daemon runs during an update, the installer says that the update ends the running agents, and asks before it stops the daemon. The owner can reopen the sessions after the update.

The installer has no signature, so Windows can show a warning when the owner starts it. The README explains how to continue.

### Shared projects with members on other systems

A member on Windows must be able to work in one project with members on Linux and macOS. Sharing between machines (phase 2 of the shared projects design) does not exist yet. Its design has no part that belongs to one system: the messages are lines of JSON, the keys are Ed25519, and an agent always runs on the machine of its own member. The native modules of Hyperswarm publish Windows binaries for x64 and arm64.

Phase 2 must keep these rules:

- No path of a machine is in the project record. The event `repository.added` holds the local path of the main checkout today, and identifies a repository by that path. Between two machines this fails on all systems. Phase 2 must identify a repository by its GitHub slug, as the shared projects design says, and each daemon must keep its own local path.
- A file in a shared explanation, thread or diff has a path relative to the repository, with `/`.
- The test of two daemons must also run with one daemon on Windows and one on Linux. The daemon on Windows must connect from the packaged app, because the Windows firewall can ask the owner about it.

### Tests and CI

- The jobs `check` and `e2e` run on `windows-latest` too. Until the port is complete, the test step on Windows runs a list of test files that pass, and each pull request makes the list longer. The last pull request removes the list.
- Tests that start a shell script as a fake program get a helper that works on all systems.
- A test that checks only a Unix feature, such as a FIFO or a file mode, is skipped on Windows with the reason in its name.
- The agent detection gets tests against a real Git Bash: idle, agent, background job, stopped job, and a `~/.bashrc` that sets `PS0` and `PROMPT_COMMAND`.
- The smoke test of the package and the Playwright tests of the app run on Windows, with screenshots as artifacts. The owner can then see the app on Windows without a Windows computer.
- A `.gitattributes` file keeps line ends as LF, because git for Windows can change them at checkout.

## Risks

- No test runs a real Claude Code on Windows. The hooks and the MCP registration follow its documentation. Before the first release, a person with a Windows computer must run one full session. Until then, the release notes call Windows support a preview.
- CI shows no console windows that flash on the screen, no warning of Windows about the installer, and no problem with a microphone. The same person must look for these.
- A virus scanner can slow down the start of programs. The hook has a limit of 5 seconds, and it takes about 100 ms in CI.
- Codex and Gemini use the same terminal path, but their Windows versions are not tested.

## Implementation breakdown

The work is several pull requests: the CI job and the connection, the paths, the processes, the terminal with its agent detection, the command line tool with the hooks, the app with its installer, and the documentation.

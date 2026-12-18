# Windows Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** sessionhub runs natively on Windows 10 and 11 (x64) with Git Bash, proven in CI.

**Architecture:** Each task is one pull request into main, in order. A list of test files that do not pass on Windows yet makes CI useful from the first pull request, and each task shortens it. Code that differs by system lives in small modules, so the rest of the daemon does not ask for the platform.

**Tech Stack:** TypeScript on Node.js 26, node-pty 1.1.0 (ConPTY), koffi, Vitest, electron-builder (NSIS), GitHub Actions `windows-latest`.

**Spec:** `docs/superpowers/specs/2026-12-18-windows-support-design.md`

**Tracking:** epic #267. Sub-pull requests merge directly to main (no integration branch), run one after the other, and are built in one session. This file holds the state: the table below and the check boxes. The last task deletes this file.

| Task                               | Issue | Branch                           | Pull request | State |
| ---------------------------------- | ----- | -------------------------------- | ------------ | ----- |
| 1 CI on Windows                    | #268  | `feat/windows-support`           | #276         | done  |
| 2 Named pipe                       | #269  | `feat/windows-daemon-pipe`       | #278         | done  |
| 3 Paths                            | #270  | `feat/windows-folder-paths`      | #281         | done  |
| 4 Processes                        | #271  | `feat/windows-processes`         | #282         | done  |
| 5 Git Bash sessions                | #272  | `feat/windows-git-bash-sessions` | #300         | doing |
| 6 Claude Code and the command line | #273  | `feat/windows-claude-hooks`      |              | next  |
| 7 Installer                        | #274  | `feat/windows-installer`         |              | next  |
| 8 Documents                        | #275  | `docs/windows-support`           |              | next  |

## Global Constraints

- Behavior on Linux and macOS must not change, except the connection gate of Task 2, which applies on all systems.
- sessionhub must never type into a shell that waits for a command. An unknown state means: do not type.
- sessionhub must not change the files of the owner's shell, such as `~/.bashrc`.
- No test starts a real agent.
- Merge only when a local review, a Copilot review without findings, and all CI checks on the latest commit are good.
- The pull request of each task takes its test files off the list. A test that checks only a Unix feature is skipped on Windows with the reason in its name.

## Conventions

- Platform tests read `process.platform === 'win32'` in the module that owns the difference, never in its callers. A pure function takes the platform as a parameter with that default, so Linux tests cover the Windows branch.
- Absolute paths that the daemon stores or compares have the form of the system. Paths relative to a repository have `/`.
- Words: "named pipe", "Git Bash", "state file" (the busy or idle record). Not "ConPTY shell", "marker" (that is the worktree marker) or "sentinel".

## Review Focus

1. A prompt or folder with a space, an apostrophe or `ü` in it, such as `C:\Users\Jón Þór\my repo`. It must work in the shell, the hook command and the MCP registration. Tasks 5 and 6.
2. The same folder named with another case or as a short name (`RUNNER~1`). It must be one folder, not two. Task 3.
3. An agent that crashes or is stopped with Ctrl+C. The state must return to idle, and nothing may be typed into the shell. Task 5.
4. A `~/.bashrc` that prints text, sets `PROMPT_COMMAND` as an array, or ends with `exec`. The shell must start, and a missing record must refuse typing. Task 5.
5. A daemon that was killed and left its files. The next start must work without help. Task 2.

---

### Task 1: CI on Windows

**Files:**

- Create: `.gitattributes`, `test/windows-pending.ts`, `test/windows-pending.test-list.ts` (only if the check cannot live in the first file)
- Modify: `vitest.config.ts`, `apps/desktop/vitest.config.ts`, `.github/workflows/ci.yml`

**Interfaces:**

- Produces: `windowsPending: string[]` (paths from the repository root) and `pendingFor(project: string, platform?: NodeJS.Platform): string[]` (exclude patterns relative to that project, empty off Windows; throws when a listed file does not exist).

- [x] Add `* text=auto eol=lf` to `.gitattributes`, and make sure that `git add --renormalize .` changes no file.
- [x] Add the list with the 43 files that failed in the spike, and use it as `exclude` of each project.
- [x] Add `windows-latest` to the matrix of `check`. ShellCheck stays on Linux.
- [x] Push, and make sure that the Windows job is green and reports the same number of test files as Linux minus the list.

### Task 2: Named pipe

**Files:**

- Modify: `packages/protocol/src/node.ts`, `packages/daemon/src/server/socket-server.ts`, `packages/daemon/test/helpers.ts`
- Test: `packages/protocol/src/node.test.ts`, `packages/daemon/src/server/socket-server.test.ts`

**Interfaces:**

- Produces: `resolvePaths(env, platform?)` with `socket` as `\\.\pipe\sessionhub-<32 hex characters>` on Windows; the characters are a hash of the key in the file `pipe-key` in the state folder, made on first use. `socketKey: string | null` is that key, and null for a socket file. `connectToDaemon(paths, ...)` and `SocketServer.listen(paths)` use it to prove the daemon to each client. `isPipe(path: string): boolean`.

- [x] Test: two state folders give two names, one folder gives one name twice, two processes that start together agree on one name.
- [x] Test: a connection that sent nothing gets no broadcast. After its first valid request it gets them.
- [x] Implement. For a pipe, skip `existsSync`, `chmodSync`, `rmSync` and `makePrivateDir`.
- [x] Take the files that now pass off the list.

### Task 3: Paths

**Files:**

- Create: `packages/daemon/src/fs/folders.ts`, `packages/daemon/src/fs/folders.test.ts`
- Modify: every file with its own prefix comparison: `changes-service.ts`, `folders-in-use.ts`, `launcher.ts`, `claude-adapter.ts`, `gemini-trust.ts`, `coverage/parse.ts`, `config.ts`, `mcp-tools.ts`, `git.ts`, `copy-ignored-files.ts`, and `format.ts`, `AgentIcon.tsx`, `ChangesView.tsx`, `highlight.ts`, `Phases.tsx` in the app

**Interfaces:**

- Produces: `isWithin(root: string, path: string, platform?): boolean` (equal or below), `isBelow(root, path, platform?): boolean` (below only), `sameFolder(a, b, platform?): boolean`, `systemPath(gitPath: string, platform?): string`, `realPath(path: string): string | null`.

- [x] Test each helper with POSIX and Windows paths: `C:\a` and `c:\A\b`, `C:\a` and `C:\ab`, `D:\a`, `\\srv\share\a`, `C:/a/b`, a root (`C:\`, `/`).
- [x] Replace the comparisons, and convert absolute paths where git output is parsed.
- [x] Take the files that now pass off the list.

### Task 4: Processes

**Files:**

- Create: `packages/protocol/src/windows-processes.ts`, `packages/daemon/src/processes/stop-tree.ts`, with tests
- Modify: `process-tree.ts`, `background-commands.ts`, `terminal-host.ts`, `git.ts`, `child-process.ts`, `claude-install.ts`, `folders-in-use.ts`, `daemon-control.ts`, `daemon-connection.ts`, `claude-adapter.ts`, `electron-builder.yml`, `pnpm-workspace.yaml`

**Interfaces:**

- Produces: `windowsProcesses(): { pid: number; ppid: number; name: string }[]` (name without `.exe`), `stopTree(child: ChildProcess): void`, `folderIsFree(folder: string): boolean` (rename and rename back), `commandFor(command: string, args: string[], platform?): { command: string; args: string[]; windowsVerbatimArguments?: boolean }`.

- [x] Test against real processes on Windows: the list holds this process and its parent; `stopTree` ends a child and its child; `folderIsFree` is false while a process has the folder as its current folder, and all files are still there.
- [x] Test `commandFor` with a `.cmd` file and the arguments `a b`, `"`, `%PATH%`, `&`, `^`.
- [x] Implement, set `windowsHide` on each start, and take the files that now pass off the list.

### Task 5: Git Bash sessions

**Files:**

- Create: `packages/daemon/src/pty/git-bash.ts`, `packages/daemon/src/pty/shell-state.ts`, with tests
- Modify: `terminal-host.ts`, `session-service.ts`, `background-commands.ts`

**Interfaces:**

- Consumes: `windowsProcesses` from Task 4.
- Produces: `findGitBash(): Promise<string>` (rejects with an `RpcError` that names Git for Windows and `https://git-scm.com/download/win`), `shellStateFiles(dir: string, terminalId: string): { rcFile: string; stateFile: string }`, `readShellState(stateFile: string): 'busy' | 'idle' | null`, `excludePrompt(env, prompt): Record<string, string>` (adds the first word to `MSYS2_ARG_CONV_EXCL`).

- [x] Test against a real Git Bash: idle, agent, agent stopped with Ctrl+C, job stopped with Ctrl+Z, background job only, owner `PROMPT_COMMAND` as a string and as an array, owner `PS0`, owner output at start.
- [x] Test prompts: `/review`, `/a:/b`, quotes, two lines, `ü`, emoji. Test a folder with a space and an apostrophe.
- [x] Implement, remove the state files when the terminal exits, and take the files that now pass off the list.

### Task 6: Claude Code and the command line

**Files:**

- Create: `apps/desktop/build/bin/sessionhub.cmd`
- Modify: `apps/desktop/build/bin/sessionhub`, `packages/protocol/src/node.ts` (`CliCommand.env?: Record<string, string>`), `claude-install.ts`, `daemon-control.ts`, `daemon-connection.ts`, the Codex and Gemini code that reads `CliCommand`

- [ ] Test: the hook line runs in Git Bash from a folder with a space; the MCP registration has the program, the arguments and `ELECTRON_RUN_AS_NODE`; on Linux and macOS the output of the installer stays the same, byte for byte.
- [ ] Add `windows-latest` to the `e2e` job.
- [ ] Take the last files off the list, and delete the list and its code.

### Task 7: Installer

**Files:**

- Create: `apps/desktop/build/installer.nsh`
- Modify: `electron-builder.yml`, `package.yml`, `release.yml`, `ci.yml` (`e2e-app`), `scripts/smoke-test-package.sh`

- [ ] Build the installer, install it silently in CI, run the smoke test on the installed app, then install again with a running daemon.
- [ ] Run the Playwright tests on Windows, and keep the screenshots as an artifact.
- [ ] Publish the `.exe` in the release workflow.

### Task 8: Documents

- [ ] Update `README.md`, `docs/architecture.md` and `docs/development.md`.
- [ ] Delete this plan and the branch `spike/windows-terminal`.

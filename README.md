# sessionhub

One AI coding agent is easy to follow. Five at once are chaos: a terminal for each, no idea which one is stuck on a question, and a mountain of changes to read at the end. sessionhub is a desktop app that keeps all of those agents in one window and tells you what each one did.

sessionhub is not another code editor. It is mission control for your agents.

- One window for every agent. Stop hunting through terminal tabs.
- Know who needs you. Agents that wait for you stand out, even when the app is minimized.
- Read the story, not the scrollback. Every agent keeps a live summary of what it did and what comes next.
- Review like a pull request, fix like a chat. Comment on a line, and the agent picks it up.
- Ship without leaving the app. Your git changes, pull requests and CI checks sit next to the agent that made them.
- Hand off review feedback. Comments on GitHub go straight to the agent, which answers and resolves them.
- Review the pull requests of others in the app. An agent groups the files, answers your questions and proposes comments. You write the review beside the code, and nothing goes to GitHub before you submit it.
- Follow a review until it is settled. The agent checks each change against what you asked for, and tells you only what needs you. When nothing is open any more, sessionhub approves for you, if you allow it.
- Hand over a whole review. The agent comments on the pull request, follows the fixes, resolves the discussions and approves. A label such as `[Claude Autoreview]` marks each comment, and you can take over at any time.
- Talk instead of type. Hold a key and speak your next instruction.
- Close the window, and your agents keep working. sessionhub stays in the system tray and tells you when an agent needs you.
- Nothing gets lost. After a restart of your computer, open sessionhub, and your agents pick up where they left off.

## Take a tour

To see what sessionhub does before you start an agent, take a tour. A tour shows the app with demo data in seven stops, and changes no session, repository or setting of yours.

- The sessions tour shows how you start an agent, answer it, review its changes and follow its pull request.
- The reviews tour shows how you review a pull request of someone else: read the briefing, ask about a line, decide on the comments that the agent suggests, submit, and follow your concerns.

To start a tour, open **Settings** > **General** > **Walkthrough**. If no session is open, you can also click **Take the sessions tour** in the middle of the window. While you have no review, the Reviews section of the sidebar offers the reviews tour. To go back to your own sessions, press Escape.

## Projects

A project groups the sessions that work toward one goal, also across repositories, and holds one plan of steps. To make one, click + next to Projects in the sidebar, or choose New project from this session in the More menu of a session. Each phase of that session becomes a step that it holds. To add a session, choose Add to project in its More menu. To change the name of a project, right-click it in the sidebar and choose **Rename project**. The More menu of the project page has the same action.

The agents of a project read the plan and link their phases to its steps, so each step shows who works on it and how far it is. An agent can propose a change to the plan. If the change touches a step that another session holds, it waits until you confirm it with a reason or drop it. Click a project in the sidebar to see its summary, plan, repositories and the changes that wait for you.

You can start work from the plan. Click the arrow of a phase to choose the steps that a new session takes. The steps that an agent recommended to do together are already selected. The arrow of a step starts only that step, and **Start next** starts the next step that is ready. The session holds only its own steps, so you can start another session on the rest of the phase. It works in the repository of the newest session of the project, unless you choose another one beside **Start**.

Agents record in the plan which step has to wait for another one, and why. Such a step has no arrow until the other step is done. To start it anyway, point at the step and choose **Start anyway**.

Work out the first design in any session in the project. When you agree on it, ask the agent to publish the plan and design and link each step to the requirements it needs. **Design** shows the current requirements across your sessions on this machine.

To change a requirement, ask your agent to propose a decision. By default, you decide. Open **Decisions** to review the design and plan changes together. Type a question below the changes and choose **Ask my agent**. The reply appears in the discussion. If you want different edits, ask the proposing session to revise the proposal before you accept it.

The number on the **Decisions** tab counts the proposals and corrections that wait for you. In the list, **New** marks one that you did not open yet, and **To review** marks one that you opened. Sessions that a pending proposal can affect keep to the current design until approval.

Choose **Accept** or **Reject** for the entire proposal, with an optional comment. Accepting applies the displayed edits together and tells affected sessions which change to read. Rejecting leaves the plan and design alone.

Sessionhub reminds an agent to record a change after you answer its question or it opens a pull request. Before a session with steps is done, its agent must also say for each linked requirement and decision whether the work changed it. The Done card shows these answers.

To keep an original sketch for reference, open the project's **Artifacts** tab and choose **Share file**. Sessionhub saves a copy that survives edits to the original. Choose **Share new version** to add another copy while keeping earlier versions. Files you share only in a session stay in that session.

### Start work automatically

Autopilot starts independent steps in parallel as the plan changes. For example, to start a parser and a guide in separate sessions, leave them ungrouped and follow these steps.

1. Open the project's **Overview**. Under **Plan**, open **Autopilot settings**. Leave **Active session limit** at two if both slots are free.
2. Open **Dependencies** under each step. If each says **No prerequisites**, choose **Confirm dependencies** for each. If the project has several repositories, select a **Repository** for each step before you confirm. With one repository, Sessionhub uses it automatically.
3. Choose **Start autopilot**. Each new session for a step uses your default agent in a separate Git worktree. Steps grouped together can share a session in the same repository.

If the guide needs the parser first, ask your agent to record that dependency. Check the list again after a change. Autopilot skips steps with unconfirmed dependencies and waits for every prerequisite to finish. A later phase can start before an earlier one finishes. Only the recorded dependencies make a step wait.

An agent that discovers a missing prerequisite can update the plan and wait for it. Autopilot resumes that session when its prerequisites are done. A question for you stays open while other steps continue. Manual sessions at work count toward the limit, but you can still start work by hand. **Pause autopilot** prevents new automatic starts and resumes. Running sessions continue. Choose **Start autopilot** to turn it back on.

Set **Default autopilot prompt** in **Settings** > **Agents** > **Instructions**. To replace it for one project, open **Autopilot settings**, clear **Use default** and edit **Project prompt**. Leave the field empty to give that project no extra instructions. Select **Use default** to follow the current default again. Choose **Save changes** while paused or **Save and retry failed starts** while autopilot is on. Prompt changes apply only to new automatic sessions.

### Choose who approves project decisions

Open **Autopilot settings** in the project plan. Under **Project decisions**, choose a mode and save the change. If autopilot is off, choose **Start autopilot**.

- **Manual** is the default. You accept or reject each proposal.
- **Delegated** starts a separate agent to review each proposal and explain its verdict. The reviewer waits for an available session slot. A Sessionhub agent with turn hooks and message delivery can pause for the verdict, let the reviewer use its slot and resume afterward. If the agents waiting for verdicts occupy every slot and cannot resume automatically, the decisions return to you. You can decide first. If the review fails or takes over ten minutes after it starts, the proposal returns to you.
- **Fully autonomous** accepts the proposing agent’s choice immediately. No second agent reviews it.

The mode applies to new proposals, corrections and revisions from project sessions while autopilot runs. A mode change never approves older proposals. If you pause autopilot or leave Delegated, you take over pending reviews. Restarting autopilot leaves those reviews with you. Changes to a step that another session holds still need your approval, including changes to its design links.

Open **Decisions** to see who decided and why. **Agent reviewing** marks a review in progress. The count on the tab and the bell include only proposals that need you.

### Troubleshoot automatic starts

If a start fails, fix the problem shown in the plan and choose **Retry failed starts**. After a restart, **Needs you** can warn that an agent hasn't confirmed a turn. Sessionhub holds the slot to avoid sending the same task twice. Check the agent's terminal. Send a prompt yourself only if the agent is running, idle and has no queued work. If the agent has exited, check for unfinished jobs before choosing **Stop** in the session's **More** menu to release the slot.

## Zoom

To make everything in sessionhub bigger or smaller, open **Settings** > **General** > **Accessibility** and change **Zoom**. It goes from 75% to 200% in steps of 5%. You can also press Ctrl + and Ctrl - from anywhere, and Ctrl 0 to go back to 100%. On macOS, use Command. The terminals follow the zoom, and their font size stays a setting of its own.

## Themes

Open **Settings** > **Themes** to change how sessionhub looks. Each theme shows a small picture of the app. Click **Apply** to change every window at once. Choose **In the Matrix** for falling green code, **Octopus's Garden** for swimming fish or **Christmas** for snow. Turn off **Animate themes** to hide the drawings of every theme.

To make a theme of your own, click **Customize** on a theme. Pick a section of the app, such as the sidebar, and change its colors, borders, corners or fonts. The sample shows each change, and the app stays as it is until you click **Save and apply**. You can save up to five themes, and edit or delete them on the same page.

You can also ask the agent in a session for a look, for example "make the sidebar dark green and square off the corners". The whole app then shows that look, and a small window asks if you want to keep it. If you do not click **Keep** within 10 seconds, the look you had comes back by itself. So a look that hides half of the app cannot lock you out. The agent can also draw animations for a theme, for example "let it rain in the sidebar". Save a look that you kept at the top of the **Themes** page. The agent can also change a theme that you saved, when you ask for that theme by name.

sessionhub picks the text colors itself, so that text stays readable in each theme. If you want the default look back, run `sessionhub theme reset` in a terminal.

## Supported agents

sessionhub supports Claude Code, Codex CLI and [Gemini through Antigravity](#connect-gemini-through-antigravity). Use Codex with native hooks (tested with 0.178.0). For pull request reviews in untrusted worktrees, use the built-in Claude Code profile. Sessionhub requires a direct Claude command there so it can disable repository settings and MCP servers. It refuses Codex, Gemini, shell wrappers and extra Claude flags in these worktrees.

## Installation

sessionhub runs on Linux (x64), macOS 12 or later, and Windows 10 or later (x64). Install Git and at least one of Claude Code (`claude`), Codex CLI (`codex`) or Antigravity CLI (`agy`). Pull requests, reviews and auto-fix also need the [GitHub CLI](https://cli.github.com) (`gh`), signed in with `gh auth login`. Windows support for Claude Code and Codex CLI is in preview. The Windows tests use scripts in place of the agents. Native Gemini testing so far covers Linux only.

Download the package for your system from the [latest release](https://github.com/konsole-is/sessionhub/releases/latest).

On Debian, Ubuntu and other Linux systems that use `.deb` packages, install the package with apt. Then start sessionhub from the application menu.

```sh
sudo apt install ./sessionhub-<version>-linux-amd64.deb
```

On macOS, download the `.dmg` file. Use `mac-arm64` for Apple silicon or `mac-x64` for Intel. Open the file and drag sessionhub to Applications. The app does not have an Apple signature, so macOS refuses to open it. Before you start the app for the first time, run this command:

```sh
xattr -dr com.apple.quarantine /Applications/sessionhub.app
```

On Windows, first install [Git for Windows](https://git-scm.com/downloads/win), because sessionhub runs each session in its Git Bash. Then download the `.exe` file and open it. It installs sessionhub for your user and needs no administrator rights. The installer has no signature, so Windows can show the message "Windows protected your PC". To continue, click More info and then Run anyway. If sessionhub runs while you install a new version, the installer asks before it stops sessionhub and its agents. After the update, the installer starts sessionhub again. You can then reopen each session, and its agent picks up where it left off.

### Start sessionhub for the first time

The first time you open sessionhub, it shows a welcome screen. Click **Set up sessionhub** and follow three steps. Each change saves at once.

1. **Connect your agents.** Click **Connect** next to Claude Code, Codex or Gemini. If you have several agents, choose which one new sessions start. After you connect Codex, [approve its hooks](#approve-codex-hooks).
2. **Find your repositories.** sessionhub searches `~/Documents` until you change it. If your repositories are somewhere else, click **Choose a folder**. The step shows how many repositories each folder holds.
3. **Recommended settings.** Decide if review comments go straight to the agent (auto-fix), and if each new session gets its own branch and folder. The step also shows if the GitHub CLI is ready.

Then take the sessions tour, or click **Open a repo** to start your first session.

You can leave setup at any time. To go on, or to run it again later, open **Settings** > **General** > **Walkthrough** and click **Run again** next to Setup. If you left setup before the end and no session is open, you can also click **Continue setup** in the middle of the window.

If a step does not find an agent or the GitHub CLI, click **How to install**. After the installation, click **Look again** in that step. On Windows, close and open sessionhub first. If you finished setup before you installed the program, run setup again to get to the step.

You can also change these things without setup. If an agent is not connected, or its integration is incomplete or out of date, the sidebar shows a card with **Connect** or **Repair**. To see each configuration folder, or to remove an integration, open **Settings** > **Agents** > **Integrations**. To change the folders that sessionhub searches, open **Settings** > **General** > **Launcher**.

### Connect an agent from a terminal

If you prefer a terminal, run this command after you install sessionhub:

```sh
sessionhub install
```

On macOS and Windows, the installation does not add `sessionhub` to your PATH. If your terminal does not find it, use its full path in each command of this page. On macOS:

```sh
/Applications/sessionhub.app/Contents/Resources/bin/sessionhub install
```

On Windows, in Git Bash:

```sh
"$LOCALAPPDATA/Programs/sessionhub/resources/bin/sessionhub" install
```

Sessionhub checks your PATH for `claude`, `codex` and `agy`. Choose an agent from the list. The `both` option connects Claude Code and Codex. If it finds one, type `y` to connect it. Press Enter without typing anything to cancel. The command installs the hooks, the MCP server and the `sessionhub` and `sessionhub-project` skills for the agents you choose. After you connect Codex, [approve its hooks](#approve-codex-hooks).

Claude Code and Codex sessions started in sessionhub can share one local MCP server. If you connected Codex before this update, choose **Repair** for its configuration folder under **Settings** > **Agents** > **Integrations**, or run `sessionhub install --agent codex`. Repair copies your existing SessionHub tool approvals to `sessionhub_hosted`. Codex saves later changes to the two servers separately. Start a new session or reopen a stopped one to use the shared server. Outside terminals, older installations and custom commands that cannot take the connection settings keep using the `sessionhub mcp` helper.

To choose a target directly, use one of these commands. Plain `sessionhub install` defaults to Claude when any standard stream is not a terminal. Scripts can inherit a terminal, so pass `--agent` explicitly to avoid a prompt.

| Goal                          | Command                                                       |
| ----------------------------- | ------------------------------------------------------------- |
| Connect Claude Code           | `sessionhub install --agent claude`                           |
| Connect Codex                 | `sessionhub install --agent codex`                            |
| Connect Gemini                | `sessionhub install --agent gemini`                           |
| Connect Claude Code and Codex | `sessionhub install --agent both`                             |
| Check Claude Code and Codex   | `sessionhub install --agent both --status`                    |
| Connect a separate Codex home | `sessionhub install --agent codex --config-dir ~/.codex-work` |
| Remove Claude Code            | `sessionhub uninstall --agent claude`                         |
| Remove Codex                  | `sessionhub uninstall --agent codex`                          |

Before the launcher or an interactive `sessionhub open` starts a session, it checks the selected profile. If the integration is missing or incomplete, you can install or repair it, skip it for this session, or cancel. Skipping can leave session activity and reports unavailable. To start new sessions with Codex by default, select `codex` under **Default agent** in Settings.

### Connect Gemini through Antigravity

1. Run `agy login --status`. If you need to sign in, run `agy login` and select your Google account. Antigravity manages model access and billing.
2. Open **Settings** > **Agents** > **Integrations** and choose **Connect** for Gemini. Look for **Connected**. From a terminal, run `sessionhub install --agent gemini` and check the result with `sessionhub install --agent gemini --status`.
3. Choose `gemini` when you start a session. Answer workspace trust and permission prompts in the Antigravity terminal. You can use its slash commands there.

Sessionhub upgrades the original Gemini profile once and keeps your edited profiles. To use reports, automatic follow-ups and reconnects, check **Settings** > **Agents** > **Providers**. The built-in command is `agy --server` and the resume command is `agy --server --conversation {id}`.

If `agy` updates while its background server runs, a Gemini session cannot start until the server restarts. Choose **Restart server** on the error. If conversations are active, Sessionhub asks again before it interrupts them.

Sessionhub sends automatic messages through a separate terminal so your draft stays in place. If you switch to a fork, return to the original conversation for pending messages. If Overview shows **Gemini delivery unconfirmed**, check the conversation before choosing **Recheck and retry**. Sessionhub checks the transcript again before resending.

If the client disconnects, choose **Reconnect** in the agent terminal to return to the saved conversation. Copy any unsent draft before replacing the shell or archiving the session. Check any jobs in the shell first. Replacing the shell can stop them.

Closing the terminal can leave work running on the shared server. **Stop** targets only your conversation. If Sessionhub cannot confirm that the conversation and its tasks have stopped, **Archive** keeps the worktree.

To restore missing setup files, choose **Repair** or repeat the install command. To disconnect the integration, choose **Remove** or run `sessionhub uninstall --agent gemini`. Sessionhub preserves unrelated settings and reports conflicts with your edits.

### Choose a default model

Open **Settings** > **Agents** > **Providers**. Expand `claude`, `codex` or `gemini` and choose a **Default model** from the list that the installed CLI reports. Each agent has its own setting. If a model is missing or the list fails to load, choose **Custom model…**, enter the model name or ID, and select **Save**.

New sessions use that default unless they request a specific model. Reopened sessions keep their original choice. To clear a default, choose **Use agent default**.

The built-in commands already include **Model arguments**. If you use a custom command, make sure its model arguments include `{model}`, as in `--model {model}`. Use **Custom model…** if the command selects a remote server or profile that Sessionhub cannot query.

### Approve Codex hooks

On Windows, Codex runs the hooks in PowerShell even when the session starts in Git Bash. The installed hooks and MCP server set `ELECTRON_RUN_AS_NODE=1` to run the CLI inside `sessionhub.exe`. Use the native `codex.exe` for queued messages. Windows batch launchers cannot forward messages that span multiple lines.

Sessionhub adds hooks and the MCP server under `CODEX_HOME` (by default `~/.codex`) and installs the two skills in `~/.agents/skills`.

1. In Codex, open `/hooks`, review the SessionHub commands and approve them if you trust them. Restart Codex.
2. Run `sessionhub install --agent codex --status` to check the hooks, skills and MCP configuration. Run `codex mcp get sessionhub` to inspect the stdio server. The `sessionhub_hosted` entry stays disabled until sessionhub launches Codex.
3. Start a Codex session in sessionhub and send a prompt. If the terminal still shows no hook events, check `/hooks` and make sure that **Settings** > **Agents** > **Integrations** shows Codex as **Connected**.

If you remove the integration, sessionhub keeps edited entries and skills that another Codex home still uses.

## Contributing

Contributions are welcome. Open an issue or a pull request.

To run the app from source, you need Node.js and pnpm in the versions that `.tool-versions` gives, and make. Then run:

```sh
git clone https://github.com/konsole-is/sessionhub.git
cd sessionhub
make start
```

`make dev` runs the app with hot reload, and `make check` runs the same checks as CI. `make e2e` runs the end-to-end flows against a real daemon, and `make e2e-app` builds the app and runs its smoke tests. On Ubuntu 24.04 and later, run `make dev-sandbox` once before the first start. [docs/development.md](docs/development.md) tells more.

## License

sessionhub is open source under the [MIT License](LICENSE).

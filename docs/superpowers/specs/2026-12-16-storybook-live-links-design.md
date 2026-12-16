# Storybook with live links in the session

## Intent

The owner wants to iterate on the design of the desktop UI from inside sessionhub. Storybook shows each component on its own, with fixed data. The owner does not want to open a terminal and start Storybook in a worktree. When an agent changes a component, it starts Storybook in its own worktree. Then it gives the owner a link to the changed story. The link shows in the session overview.

## Goals

- Storybook runs the components of `apps/desktop/src/renderer` with the same Vite setup, CSS modules and fonts as the app.
- Stories cover the settings tab completely: `SettingsView` and each of its sections. Stories also cover a few other components: the overview phases, the artifacts list and the sidebar.
- One command, `make storybook`, starts Storybook for the worktree that it runs in and prints the URL. It takes an optional story, such as `make storybook STORY=settings--speech`, and then prints a link that opens that story.
- If Storybook already runs for the worktree, the command does not start a second server. It prints the link of the running server.
- Each worktree gets its own free port, so several sessions can run Storybook at the same time.
- A Claude skill in the repository, `storybook`, tells the agent what to do after a UI change. The agent runs the command and attaches the link of each changed story with `add_artifact`.

## Non-goals

- Screenshots, picture uploads or visual regression tests.
- An in-app image viewer or a Storybook view inside sessionhub. The link opens in the browser.
- Stories for every component of the renderer.
- Skills for Codex or Gemini. The command works for any agent, and `docs/development.md` describes it.
- Stopping the server automatically. It runs until the owner stops it, or until the worktree is removed and the process ends.

## Design

Storybook uses the React and Vite framework package, configured in `apps/desktop/.storybook`. Its Vite setup adds the React plugin, as the renderer in `electron.vite.config.ts` does. A story file sits next to its component: `SpeechSection.stories.tsx` beside `SpeechSection.tsx`.

Components call `bridge()`, which reads `window.sessionhub`. A story decorator installs a fake bridge before the story renders, and gives each story a new React Query client. The fake bridge answers daemon methods from per-story handlers, in the shape of the test bridge in `renderer/test/bridge.ts`, but without Vitest. The story fixtures reuse `renderer/test/fixtures.ts` where they can.

`scripts/storybook.ts` runs with Node, as the other TypeScript scripts do. It keeps the state of the server in `apps/desktop/node_modules/.cache/storybook-server.json`: the process id and the port. On a run it does the following:

1. If the state file names a process that is alive and a port that answers, it prints the link and stops.
2. Else it finds a free port from 6006 up. It starts `storybook dev --ci --port <port>` as a detached process, with its output in a log file next to the state file. It waits until the port answers.
3. It writes the state file and prints the link: `http://127.0.0.1:<port>/` or `http://127.0.0.1:<port>/?path=/story/<story id>`.

The skill lives at `.claude/skills/storybook/SKILL.md`. It says what to do after a change to a component. Add or update its story. Run `make storybook STORY=<id>` for each changed story. Attach each link with `add_artifact`, with kind `other`. The story id comes from the title and the export name, as Storybook builds it.

## Approaches

1. A script with a thin skill. Chosen: any agent can run the script, and the skill only adds the sessionhub step.
2. A Claude skill only. Rejected: only Claude sessions get it, and the port and reuse logic become prose that each agent runs by hand.
3. Screenshots attached as files. Rejected by the owner for now: a live link is enough, and it needs no change to sessionhub.

## Risks

- Storybook must support Vite 8 and React 19.3. If the current Storybook release does not, the version choice blocks the work.
- Some components read context that only `App.tsx` provides. The decorator then provides it as well.

## Implementation breakdown

One pull request.

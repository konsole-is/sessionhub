# Development

## Layout

| Folder              | Content                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/protocol` | Types shared by every program: the data model, the JSON-RPC methods, the configuration schema, and the socket client                    |
| `packages/daemon`   | The daemon: PTYs, the SQLite store, the Claude adapter, the MCP tool logic, git and coverage parsing, GitHub polling, the socket server |
| `packages/cli`      | The `sessionhub` command: hooks, the MCP server, install and daemon control                                                             |
| `apps/desktop`      | The Electron app: `src/main`, `src/preload`, and the React page in `src/renderer`                                                       |
| `docs`              | These documents                                                                                                                         |

Inside the renderer, `components` holds shared UI parts, and `features` holds one folder per area of the app (sidebar, launcher, terminal, overview, changes, restart, panel). Each test sits next to the file it tests: `rows.test.ts` beside `rows.ts`, `Artifacts.test.tsx` beside `Artifacts.tsx`. Logic without React, such as `features/changes/rows.ts`, lives in its own module so that a test needs no rendering.

## Run the checks

The Makefile is the one entry point, and CI runs the same targets. Run `make` to list them.

On Linux, install a C compiler (`cc`) before you run `make deps`. That target also builds the terminal helper that tracks detached processes. The Linux app package includes the compiled helper.

```sh
make deps        # install the dependencies from the lockfile
make check       # lint, typecheck, test and build, as CI does
make e2e         # the end-to-end flows against a real daemon process
make e2e-app     # build the app and run its smoke tests with Playwright
make shellcheck  # check the launcher and the scripts with ShellCheck (CI runs it on Linux)
make dev         # run the desktop app with hot reload (installs the dependencies if needed)
make dev-sandbox # once, on Ubuntu 24.04 and later: let Electron use its sandbox (asks for sudo)
make dev-launcher # show the sessionhub icon for a source run in the dock (make dev and make start keep it current on Linux)
make dist        # package the app for this system into apps/desktop/dist
make electron    # download the Electron binary when it is missing (make dev and make start run it)
make punctuation-model # download the punctuation model that the app ships (make dev, make start and make dist run it)
```

Pull requests that change the packaging, launcher, bundled CLI or workspace packages run `.github/workflows/package.yml`. It tests the packaged app on Linux, Windows, Apple silicon Macs and Intel Macs. The smoke test shares a file through the packaged daemon, checks that it repairs an edited read-only copy and verifies that deleting the project removes its files.

Use the Node.js and pnpm versions in `.tool-versions`. Node.js runs the TypeScript sources of the packages directly, so the daemon and the command line tool have no build step. `tsconfig.base.json` sets erasable syntax only: do not use enums, namespaces or constructor parameter properties. Imports name the `.ts` file.

## Tests

Vitest runs every package as a project. To run one project, pass its name:

```sh
pnpm exec vitest run --project @sessionhub/daemon
```

The project names are `@sessionhub/protocol`, `@sessionhub/daemon` and `@sessionhub/cli`, from their package names, and `desktop`, which `apps/desktop/vitest.config.ts` names.

To measure coverage, run `make coverage`. It runs every test and writes `coverage/lcov.info`, which git ignores, and prints a summary. To measure one project, add `--coverage` to its command:

```sh
pnpm exec vitest run --coverage --project @sessionhub/daemon
```

The Changes tab of sessionhub can show which changed lines the tests run. An agent passes `coverage/lcov.info` to `report_coverage` after a full run, or to `link_tests` as `coverage_file` after a run of only the linked tests.

The tests in `packages/daemon/test` that call `useDaemon()` from `daemon-suite.ts` start a real daemon on a temporary socket, with a fake agent (`test/fixtures/fake-agent.mjs`) in a real PTY, and drive it over the socket. The tests of one file run one after the other, and different files run at the same time. So put a new test in the file of its topic, and start a new file for a new topic. The renderer tests run in jsdom with Testing Library.

The tests take much longer on Windows, so CI divides them over three Windows machines. Each machine runs one part, such as `make test SHARD=1/3`. Vitest divides the tests by file and never splits a file, so one slow file can hold up its whole part.

### End-to-end tests

The end-to-end tests run a whole flow across processes, at two levels. Neither starts a real agent, and neither touches your own daemon, configuration or running app.

`make e2e` runs the flows in `test/e2e` with `vitest.e2e.config.ts`. Each test starts a real daemon process with `startTestDaemon` from `test/e2e/harness.ts`. Its runtime, state and configuration folders and its `HOME` are in one temporary folder. A script plays the agent of a session: `agentScript` calls the sessionhub tools through a real `sessionhub mcp` process, and sends the hook event after a tool call through `sessionhub hook`. The session itself runs the fake agent in a real PTY (`startScriptSession`). The test reads the result over the socket, with the requests that the app sends. When a flow fails, the log of its daemon goes to `test-results/e2e`.

`make e2e-app` builds the app and runs the Playwright specs in `apps/desktop/e2e`. `launchApp` in `apps/desktop/e2e/app.ts` starts the built app with the environment of a test daemon, so the app connects to that daemon, and with a profile folder of its own. On Linux the app needs a display: run `xvfb-run make e2e-app`, as CI does. Without a display, the window draws off screen. When a spec fails, its Playwright trace goes to `test-results/app`. To open a trace, run `pnpm --filter @sessionhub/desktop exec playwright show-trace <trace.zip>`.

CI runs the flows on Ubuntu, macOS and Windows, and the app specs on Ubuntu and Windows. After each app spec it keeps a picture of the window, in the artifact `e2e-app-<system>` of the run.

On Windows, run the `make` targets in Git Bash. A test that needs something that Windows does not have, such as file modes, skips there with `it.skipIf(windowsLacks(...))` from `test/platform.ts`.

## Storybook

Storybook shows the components of the renderer one at a time, with fixed data. A story file sits next to its component, such as `SpeechSection.stories.tsx` beside `SpeechSection.tsx`. Storybook has no daemon and no Electron window, so a story gives the answers of the daemon to a fake `window.sessionhub`, as its `bridge` parameter. `apps/desktop/src/renderer/stories/storyBridge.ts` describes that parameter, and `stories/fixtures.ts` holds sample sessions and artifacts. `stories/stories.test.tsx` renders every story in the test suite.

To start Storybook for the worktree that you work in, run:

```sh
make storybook                       # print the link of the server
make storybook STORY=settings--speech # print a link that opens one story
make storybook-stop                  # stop the server
```

Each worktree gets its own free port from 6006 up. If Storybook already runs for the worktree, the command prints the link of that server and starts no second one. The server keeps running after the command ends. Its output goes to `apps/desktop/node_modules/.cache/storybook.log`.

When you ask the owner to review a preview, register each story URL you want them to open with `add_artifact`. Call `show_artifacts` once with only those URLs and a short note on what to try. This puts the links in Artifacts. The Claude skill `.claude/skills/storybook` describes these steps.

## Tours

A tour shows the real app on demo data, with a card for each stop. Its code is in `apps/desktop/src/renderer/features/tour`. The page of a tour has its own address, such as `#tour=sessions`. Before the app loads, `start-tour.ts` replaces `localStorage` with one in memory, and `show-tour.tsx` replaces the live bridge with a fake one. So a tour cannot reach the daemon or the stored choices of the user. Before that, `start-tour.ts` stores that the user took the tour, which ends the offer of that tour in the sidebar.

- A stop finds the element that it explains by its `data-tour` attribute. If you move or replace such an element, keep the attribute on the element that takes its place.
- The demo data is in the `demo` folder there, and it uses the types of the protocol. If the app sends a new request at a stop, add an answer to the world of that tour, such as `demo/sessions-world.ts`. `tours.test.tsx` goes through every stop of every tour and fails on a request without an answer.
- To add a tour, write its stops and its demo data as a `Tour`, as `sessions-tour.tsx` does, with a test for each action that a stop invites. Add its id to `apps/desktop/src/shared/page-address.ts`. Then add its name, its summary and its loader to `tours.ts`. Settings and the end of setup list every tour of that file.

The stories under `Tour` in Storybook show each stop.

## Run the daemon on its own

To run a second daemon beside the one you use, point it at other folders:

```sh
SESSIONHUB_RUNTIME_DIR=/tmp/sh-run SESSIONHUB_STATE_DIR=/tmp/sh-state SESSIONHUB_CONFIG_DIR=/tmp/sh-config \
  node packages/cli/bin/sessionhub.js daemon run
```

Each variable names the folder itself: the daemon puts its socket at `$SESSIONHUB_RUNTIME_DIR/daemon.sock` (on Windows it uses a named pipe) and reads `$SESSIONHUB_CONFIG_DIR/config.json`. The command line tool and the app read the same variables, so set them for every program that must reach that daemon. Press Ctrl+C to stop it.

## Release

A release packages the app for Linux, macOS and Windows and publishes the packages on GitHub.

1. Set the new version in `apps/desktop/package.json` and in `packages/protocol/src/version.ts`, and merge that change.
2. Tag the merge commit and push the tag:

   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   ```

The tag starts `.github/workflows/release.yml`. It checks that the tag matches both version files and runs `make dist` on Linux, macOS and Windows. Each package runs through `scripts/smoke-test-package.sh`. On Windows, `scripts/test-windows-installer.sh` installs the app first. In both the pull request and release workflows, an Apple silicon Mac builds the two Mac packages and tests the arm64 app. An Intel Mac mounts the x64 disk image and runs the smoke test on the app it contains.

Once all package tests pass, the release workflow publishes the `.deb`, the two `.dmg` files, the `.exe` installer and a `SHA256SUMS` file. To package and test the app on all systems without publishing, run the Release workflow by hand from the Actions tab. To test a package locally, run `make dist` and then the smoke test with the launcher in `apps/desktop/dist`, for example `scripts/smoke-test-package.sh apps/desktop/dist/linux-unpacked/resources/bin/sessionhub`.

The macOS packages have an ad-hoc signature and are not notarized, because the project has no Apple Developer certificate. The Windows installer has no signature. The README tells users how to open them.

## Add an agent

An agent that only needs a terminal needs no code. Add it to `agents` in the configuration with a `command` and a `resume` template. It then starts, resumes and takes comments in its terminal, but sessionhub shows no status for it.

For status and artifacts, an agent needs hooks that run `sessionhub hook <agent> <event>`, and an adapter like `packages/daemon/src/agents/claude-adapter.ts`. The adapter has one method, `handle(event: HookEventParams)`, which turns a hook event into session updates. `HookEventParams` is declared in `packages/protocol/src/methods.ts`, and its `event` field holds the hook name that the agent passed to `sessionhub hook`. `Daemon.handleHook` in `packages/daemon/src/daemon.ts` sends each event to the adapter of its agent, so add the new adapter there. The folder `packages/daemon/src/install` holds the code that installs the Claude hooks. Add the installer of the new agent beside it. The MCP tools work for any agent that can start an MCP server.

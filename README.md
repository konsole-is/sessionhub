# sessionhub

One AI coding agent is easy to follow. Five at once are chaos: a terminal for each, no idea which one is stuck on a question, and a mountain of changes to read at the end. sessionhub is a desktop app that keeps all of those agents in one window and tells you what each one did.

sessionhub is not another code editor. It is mission control for your agents.

- One window for every agent. Stop hunting through terminal tabs.
- Know who needs you. Agents that wait for you stand out, even when the app is minimized.
- Read the story, not the scrollback. Every agent keeps a live summary of what it did and what comes next.
- Review like a pull request, fix like a chat. Comment on a line, and the agent picks it up.
- Ship without leaving the app. Your git changes, pull requests and CI checks sit next to the agent that made them.
- Hand off review feedback. Comments on GitHub go straight to the agent, which answers and resolves them.
- Review the pull requests of others in the app. An agent groups the files, answers your questions and proposes comments. Nothing reaches GitHub until you submit one review.
- Talk instead of type. Hold a key and speak your next instruction.
- Nothing gets lost. Close the window or restart your computer, and your agents pick up where they left off.

## Supported agents

sessionhub supports Claude Code. Support for more agents comes soon.

## Installation

sessionhub runs on Linux (x64) and macOS 12 or later. You must have git and Claude Code (the `claude` command) installed.

Download the package for your system from the [latest release](https://github.com/konsole-is/sessionhub/releases/latest).

On Debian, Ubuntu and other Linux systems that use `.deb` packages, install the package with apt. Then start sessionhub from the application menu.

```sh
sudo apt install ./sessionhub-<version>-linux-amd64.deb
```

On macOS, download the `.dmg` file. Use `mac-arm64` for Apple silicon or `mac-x64` for Intel. Open the file and drag sessionhub to Applications. The app does not have an Apple signature, so macOS refuses to open it. Before you start the app for the first time, run this command:

```sh
xattr -dr com.apple.quarantine /Applications/sessionhub.app
```

When the app starts for the first time, click Install in the sidebar to connect it to Claude Code.

## Contributing

Contributions are welcome. Open an issue or a pull request.

To run the app from source, you need Node.js and pnpm in the versions that `.tool-versions` gives, and make. Then run:

```sh
git clone https://github.com/konsole-is/sessionhub.git
cd sessionhub
make start
```

`make dev` runs the app with hot reload, and `make check` runs the same checks as CI. On Ubuntu 24.04 and later, run `make dev-sandbox` once before the first start. [docs/development.md](docs/development.md) tells more.

## License

sessionhub is open source under the [MIT License](LICENSE).

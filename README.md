# sessionhub

One AI coding agent is easy to follow. Five at once are not: you have a terminal for each, you cannot tell which one is stuck on a question, and at the end you have a pile of changes to read. sessionhub is a desktop app that keeps all of those agents in one window and tells you what each one did.

sessionhub is not a code editor. It sits next to your editor, and it does these things that a terminal or an editor does not:

- Each agent writes a short summary of its work and a list of its steps, and it keeps them current as it works. You read what happened instead of scrolling back through the terminal.
- You review an agent's changes in groups that the agent explains, as in a pull request. If you comment on a line, the comment goes back to the agent, and the agent fixes the code.
- The sidebar and a small floating window show which agents wait for you, so no agent sits idle on a question that you did not see.
- The checks and review comments of a GitHub pull request show next to the session that made it.
- Your agents keep running when you close the window, and they come back after you restart the computer.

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

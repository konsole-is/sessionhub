# sessionhub

One AI coding agent is easy to follow. Five at once are not: you have a terminal for each, you cannot tell which one is stuck on a question, and at the end you have a pile of changes to read. sessionhub is a desktop app that keeps all of those agents in one window and tells you what each one did.

sessionhub is not another code editor. It is mission control for your agents.

- Keeps your focus in one place: every agent and its work in one window.
- See at a glance which agents need you and which are still working.
- Review and iterate on code changes right in the app.
- Manage your git changes and pull requests in one place.
- Review threads on GitHub get answered and resolved for you.
- Steer your agents with your voice.
- Close the window or restart your computer, and your agents pick up where they left off.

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

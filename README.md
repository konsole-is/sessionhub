# sessionhub

sessionhub is a desktop app for people who run many AI coding agents at the same time. It puts all of your agent sessions in one window, so you can see what each agent does and what it changed.

Each session gets its own tab. The tab shows the agent's terminal, a summary of its work, and the code that it changed. You can comment on the changed code, and the agent gets your comments. The sidebar shows which sessions wait for you. When you close the window, your sessions keep running.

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

// The sessionhub CLI, bundled into the packaged app. The launcher in
// build/bin/sessionhub runs this file with the Node.js inside Electron.
import { main } from '@sessionhub/cli';

// The launcher sets it to run this file. Every program that the CLI and the daemon
// start, such as an editor that is an Electron app, would run as plain Node.js with it.
delete process.env.ELECTRON_RUN_AS_NODE;

process.exitCode = await main(process.argv.slice(2));

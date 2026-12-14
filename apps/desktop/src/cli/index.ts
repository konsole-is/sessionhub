// The sessionhub CLI, bundled into the packaged app. The launcher in
// build/bin/sessionhub runs this file with the Node.js inside Electron.
import { main } from '@sessionhub/cli';

process.exitCode = await main(process.argv.slice(2));

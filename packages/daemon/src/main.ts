import { cliCommandFromEnv, resolvePaths } from '@sessionhub/protocol/node';
import { Daemon } from './daemon.ts';
import { returnFreedMemory } from './processes/free-memory.ts';
import { isSocketAlive } from './server/socket-server.ts';

// One failed request must not end every session of the owner.
process.on('uncaughtException', (error) => {
  process.stderr.write(`sessionhubd: uncaught exception: ${error.stack ?? String(error)}\n`);
});
process.on('unhandledRejection', (reason) => {
  const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  process.stderr.write(`sessionhubd: unhandled rejection: ${text}\n`);
});

const paths = resolvePaths();

// The running daemon owns the database: do not open it.
if (await isSocketAlive(paths.socket)) {
  process.stderr.write(
    `sessionhubd could not start: another daemon already listens on ${paths.socket}\n`,
  );
  process.exit(1);
}

let daemon: Daemon;
try {
  const cliCommand = cliCommandFromEnv();
  // Every terminal of the daemon inherits its environment.
  delete process.env.SESSIONHUB_CLI_COMMAND;
  delete process.env.SESSIONHUB_CLI;
  daemon = new Daemon({ paths, ...(cliCommand ? { cliCommand } : {}) });
} catch (error) {
  process.stderr.write(`sessionhubd could not start: ${(error as Error).message}\n`);
  process.exit(1);
}

void daemon.stopped.then(() => {
  // On Windows, process.exit can wait forever for a thread that node-pty reads a terminal with.
  if (process.platform === 'win32') process.kill(process.pid, 'SIGKILL');
  else process.exit(0);
});
const shutdown = () => void daemon.stop();
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGHUP', shutdown);

try {
  await daemon.start();
  returnFreedMemory();
  process.stderr.write(`sessionhubd listening on ${paths.socket}\n`);
} catch (error) {
  process.stderr.write(`sessionhubd could not start: ${(error as Error).message}\n`);
  process.exit(1);
}

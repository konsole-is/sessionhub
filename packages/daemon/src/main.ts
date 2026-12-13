import { resolvePaths } from '@sessionhub/protocol/node';
import { Daemon } from './daemon.ts';

const paths = resolvePaths();
const daemon = new Daemon({
  paths,
  ...(process.env.SESSIONHUB_CLI ? { cliCommand: process.env.SESSIONHUB_CLI } : {}),
});

const shutdown = () => {
  void daemon.stop().then(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGHUP', shutdown);

try {
  await daemon.start();
  process.stderr.write(`sessionhubd listening on ${paths.socket}\n`);
} catch (error) {
  process.stderr.write(`sessionhubd could not start: ${(error as Error).message}\n`);
  process.exit(1);
}

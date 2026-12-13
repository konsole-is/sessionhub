// Stands in for an agent in tests: it announces itself and echoes each line it reads.
import { createInterface } from 'node:readline';

process.stdout.write('fake agent ready\n');
createInterface({ input: process.stdin }).on('line', (line) =>
  process.stdout.write(`got: ${line}\n`),
);

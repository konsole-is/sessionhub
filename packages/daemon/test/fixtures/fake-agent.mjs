// Stands in for an agent in tests: it announces itself with its arguments, echoes
// each line it reads, and exits on the line "quit".
import { createInterface } from 'node:readline';

const lines = createInterface({
  input: process.stdin,
  terminal: process.argv.includes('--edit-input'),
});
process.stdout.write('fake agent ready\n');
process.stdout.write(`args: ${JSON.stringify(process.argv.slice(2))}\n`);
lines.on('line', (line) => {
  if (line === 'quit') process.exit(0);
  process.stdout.write(`got: ${line}\n`);
});

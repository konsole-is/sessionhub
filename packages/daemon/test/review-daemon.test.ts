import { expect, it } from 'vitest';
import { waitForAgentArgs } from './review-daemon.ts';

it('waits for the rest of a prompt when the terminal splits the argument list at a bracket', async () => {
  const first = 'fake agent ready\r\nargs: ["--","Review [draft]';
  let output = first;
  const args = waitForAgentArgs(() => output);
  output += '\r\n today"]\r\n';
  expect(await args).toEqual(['--', 'Review [draft] today']);
});

import { expect, it } from 'vitest';
import { waitFor, waitForAgentArgs, waitForAgentOutput } from './review-daemon.ts';

it('recognizes the agent reply across terminal reads, colors and wrapped rows', async () => {
  let output = 'draft order and ship it\r\ngot: \x1b[32mdraft\r\n order';
  const reply = waitForAgentOutput(() => output, 'got: draft order and ship it');
  output += ' and ship it\x1b[0m\r\n';
  await reply;
});

it('names the missing agent output and shows what arrived when the wait expires', async () => {
  await expect(waitForAgentOutput(() => 'draft order', 'got: draft order', 0)).rejects.toThrow(
    /got: draft order[\s\S]*draft order/,
  );
});

it('reports a failed check even when it throws on a later read', async () => {
  let ready = false;
  const result = waitFor(() => {
    if (ready) throw new Error('terminal closed');
    return false;
  });
  ready = true;
  await expect(result).rejects.toThrow('terminal closed');
});

it('waits for the rest of a prompt when the terminal splits the argument list at a bracket', async () => {
  const first = 'fake agent ready\r\nargs: ["--","Review [draft]';
  let output = first;
  const args = waitForAgentArgs(() => output);
  output += '\r\n today"]\r\n';
  expect(await args).toEqual(['--', 'Review [draft] today']);
});

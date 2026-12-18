import { describe, expect, it } from 'vitest';
import { jumpToMessage, looksSame } from './history-jump.ts';

const history = { toEnd: 'end', pageUp: 'page', up: 'up', down: 'down', messageMark: '❯ ' };
const ROWS = 20;
const COLS = 40;

/** A message as the agent shows it: wrapped, with the mark on its first row. */
function wrapped(text: string): string[] {
  const rows: string[] = [];
  for (let at = 0; at < text.length; at += COLS - 2)
    rows.push(`${at === 0 ? '❯ ' : '  '}${text.slice(at, at + COLS - 2)}`);
  return rows;
}

/**
 * An agent with a conversation of these messages, each with an answer. It keeps a copy of the
 * message above the screen on the top row, and an input box with a draft at the bottom.
 */
function agentWith(messages: string[], { lines = 7, onSend = (_: string) => {} } = {}) {
  const text: string[] = ['Welcome'];
  const starts: number[] = [];
  messages.forEach((message, index) => {
    starts.push(text.length);
    text.push(...wrapped(message), '');
    for (let line = 0; line < lines; line++) text.push(`  answer ${index} line ${line}`);
    text.push('');
  });
  const height = ROWS - 4;
  const bottom = Math.max(0, text.length - height);
  let top = bottom;
  const screen = () => {
    const rows = text.slice(top, top + height);
    const above = starts.findLastIndex((start) => start < top);
    if (above !== -1 && top !== bottom) {
      const message = messages[above]!;
      rows[0] = `❯ ${message.length > COLS - 3 ? `${message.slice(0, COLS - 3)}…` : message}`;
    }
    while (rows.length < height) rows.push('');
    return [...rows, '────', '❯ my draft', '────', '  status'];
  };
  return {
    /** The index of the message that starts on each row of the screen. */
    shown: () => screen().map((_, y) => starts.indexOf(top + y)),
    atBottom: () => top === bottom,
    send: (keys: string) => {
      onSend(keys);
      if (keys === 'end') top = bottom;
      if (keys === 'page') top -= height / 2;
      if (keys === 'up') top -= 3;
      if (keys === 'down') top += 3;
      top = Math.min(bottom, Math.max(0, top));
      return Promise.resolve(screen());
    },
  };
}
type Agent = ReturnType<typeof agentWith>;

const jump = (agent: Agent, text: string, newer = 0, signal = new AbortController().signal) =>
  jumpToMessage(agent, history, text, newer, signal);
const nearTop = (agent: Agent) => agent.shown().findIndex((message) => message !== -1);

const many = Array.from(
  { length: 40 },
  (_, i) => `Question ${i}: how does part ${i} of the restore queue work when the disk is full?`,
);

describe('jumpToMessage', () => {
  it('puts each message of a long conversation near the top, under its copy on the top row', async () => {
    for (const index of [0, 1, 17, 30]) {
      const agent = agentWith(many);
      expect(await jump(agent, many[index]!)).toBe('found');
      const row = agent.shown().indexOf(index);
      expect(row, `message ${index}`).toBeGreaterThanOrEqual(1);
      expect(row, `message ${index}`).toBeLessThanOrEqual(3);
    }
  });

  it('finds the last message, which cannot move to the top', async () => {
    const agent = agentWith(many);
    expect(await jump(agent, many.at(-1)!)).toBe('found');
    expect(agent.shown()).toContain(39);
  });

  it('finds a long message by the start that sessionhub keeps of it', async () => {
    const long = `Explain this: ${'word '.repeat(60)}`;
    const agent = agentWith([...many.slice(0, 5), long, ...many.slice(5)]);
    expect(await jump(agent, `${long.slice(0, 159)}…`)).toBe('found');
    expect(nearTop(agent)).toBeLessThanOrEqual(3);
    expect(agent.shown()).toContain(5);
  });

  it('counts the messages with the same text from the bottom, also two on one screen', async () => {
    for (const lines of [1, 7, 30]) {
      const messages = [...many.slice(0, 4), 'ok', 'ok', 'ok', many[5]!, 'ok', many[6]!];
      for (const [newer, index] of [8, 6, 5, 4].entries()) {
        const agent = agentWith(messages, { lines });
        expect(await jump(agent, 'ok', newer)).toBe('found');
        const first = agent.shown().find((message) => messages[message] === 'ok');
        expect(agent.shown(), `${lines} lines, ${newer} newer`).toContain(index);
        if (lines > 1 && index < 8) expect(first).toBe(index);
      }
    }
  });

  it('does not take a longer message for a short one', async () => {
    const agent = agentWith(['ok', ...many.slice(0, 9), 'ok, do it', 'done']);
    expect(await jump(agent, 'ok')).toBe('found');
    expect(agent.shown()).toContain(0);
  });

  it('goes back to the bottom when the message is gone', async () => {
    const agent = agentWith(many);
    expect(await jump(agent, 'A message from before /clear')).toBe('missing');
    expect(agent.atBottom()).toBe(true);
    expect(await jump(agent, many[3]!, 1)).toBe('missing');
  });

  it('sends nothing more after a stop', async () => {
    const stop = new AbortController();
    const sent: string[] = [];
    const agent = agentWith(many, {
      onSend: (keys) => {
        sent.push(keys);
        if (sent.length === 5) stop.abort();
      },
    });
    expect(await jump(agent, many[0]!, 0, stop.signal)).toBe('stopped');
    expect(sent).toHaveLength(5);
  });
});

describe('looksSame', () => {
  it('compares the start of long messages and the whole of short ones', () => {
    expect(looksSame('ok', 'ok ')).toBe(true);
    expect(looksSame('ok', 'ok, do it')).toBe(false);
    expect(looksSame('a'.repeat(70), `${'a'.repeat(60)}b`)).toBe(true);
  });
});

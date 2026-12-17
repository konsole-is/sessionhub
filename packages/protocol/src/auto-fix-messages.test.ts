import { describe, expect, it } from 'vitest';
import { autoFixMessages } from './auto-fix-messages.ts';

const block = (id: number, size = 10) => `[sessionhub comment ${id}]${'x'.repeat(size)}`;

describe('autoFixMessages', () => {
  it('sends every entry in one message that names them and ends with the instructions once', () => {
    const [message, ...rest] = autoFixMessages(
      [
        { label: 'acme/widgets #5', blocks: [block(1), block(2)] },
        { label: 'acme/widgets #7', blocks: [block(3)] },
      ],
      'Fix what is clear.',
    );
    expect(rest).toEqual([]);
    expect(message!.split('\n')[0]).toBe(
      'Auto-fix: 3 new entries of review feedback on acme/widgets #5, acme/widgets #7.',
    );
    expect(message).toContain(`${block(1)}\n\n${block(2)}\n\n${block(3)}`);
    expect(message!.endsWith("The owner's instructions:\nFix what is clear.")).toBe(true);
    expect(message!.match(/The owner's instructions/g)).toHaveLength(1);
  });

  it('counts the comment references, so that a heading block is no entry', () => {
    const [message] = autoFixMessages(
      [
        {
          label: 'acme/widgets #5',
          blocks: ['Review by octocat with 2 threads:', block(1), block(2)],
        },
      ],
      'Go.',
    );
    expect(message!.split('\n')[0]).toBe(
      'Auto-fix: 2 new entries of review feedback on acme/widgets #5.',
    );
  });

  it('says entry for one entry', () => {
    expect(autoFixMessages([{ label: 'acme/widgets #5', blocks: [block(1)] }], 'Go.')[0]).toMatch(
      /^Auto-fix: 1 new entry of review feedback on acme\/widgets #5\./,
    );
  });

  it('keeps the entries of one item together and splits between items when too long', () => {
    const messages = autoFixMessages(
      [
        { label: 'a #1', blocks: [block(1, 40), block(2, 40)] },
        { label: 'b #2', blocks: [block(3, 40)] },
      ],
      'Go.',
      150,
    );
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain(block(1, 40));
    expect(messages[0]).toContain(block(2, 40));
    expect(messages[1]).toMatch(/^Auto-fix: 1 new entry of review feedback on b #2\./);
    for (const message of messages) expect(message).toMatch(/The owner's instructions:\nGo\.$/);
  });

  it('splits one item that does not fit between its entries, never inside one', () => {
    const blocks = [block(1, 60), block(2, 60), block(3, 60)];
    const messages = autoFixMessages([{ label: 'a #1', blocks }], 'Go.', 100);
    expect(messages).toHaveLength(3);
    blocks.forEach((text, index) => expect(messages[index]).toContain(text));
  });

  it('sends nothing for no entries', () => {
    expect(autoFixMessages([], 'Go.')).toEqual([]);
  });
});
